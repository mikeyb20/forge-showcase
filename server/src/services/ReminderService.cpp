#include "ReminderService.h"

#include "EventService.h"
#include "NotificationService.h"
#include "SchedulerService.h"
#include "../util/Logger.h"

#include <algorithm>
#include <exception>
#include <set>

namespace forge {

namespace {
const char* const JOB_TYPE = "event_reminder";
} // namespace

ReminderService::ReminderService(Database& db, SchedulerService& scheduler,
                                 NotificationService& notifications, EventService& events)
    : db_(db), scheduler_(scheduler), notifications_(notifications), events_(events) {}

// ─── Validation ──────────────────────────────────────────────

SvcResult<std::vector<int>> ReminderService::normalizeOffsets(const JsonValue& body) {
    using R = SvcResult<std::vector<int>>;
    if (!body.contains("offsets") || !body["offsets"].is_array()) {
        return R::err(ServiceError::badRequest("offsets[] required"));
    }
    std::set<int> seen;
    std::vector<int> out;
    for (const auto& v : body["offsets"]) {
        if (!v.is_number_integer()) {
            return R::err(ServiceError::badRequest("offset must be integer minutes"));
        }
        int n = v.get<int>();
        if (n < 0 || n > MAX_OFFSET_MINUTES) {
            return R::err(ServiceError::badRequest("offset out of range (0..40320)"));
        }
        if (seen.insert(n).second) out.push_back(n);
    }
    if (out.size() > MAX_REMINDERS) {
        return R::err(ServiceError::badRequest("too many reminders (max 5)"));
    }
    std::sort(out.begin(), out.end());
    return R::ok(std::move(out));
}

SvcResult<int> ReminderService::verifyEventOwner(int userId, int eventId) {
    auto row = db_.queryOne("SELECT owner_id FROM events WHERE id = $1", {std::to_string(eventId)});
    if (!row) return SvcResult<int>::err(ServiceError::notFound("Event not found"));
    if (row->getInt("owner_id") != userId) {
        return SvcResult<int>::err(ServiceError::forbidden("Not authorized"));
    }
    return SvcResult<int>::ok(row->getInt("owner_id"));
}

// ─── Read / Write ────────────────────────────────────────────

SvcResult<JsonValue> ReminderService::getReminders(int userId, int eventId) {
    auto own = verifyEventOwner(userId, eventId);
    if (own.isErr()) return SvcResult<JsonValue>::err(own.error());

    auto rows = db_.query("SELECT offset_minutes FROM event_reminders WHERE event_id = $1 "
                          "ORDER BY offset_minutes ASC",
                          {std::to_string(eventId)});
    JsonValue offsets = JsonValue::array();
    for (const auto& row : rows) offsets.push_back(row.getInt("offset_minutes"));

    JsonValue result;
    result["offsets"] = std::move(offsets);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> ReminderService::setReminders(int userId, int eventId,
                                                   const JsonValue& body) {
    auto own = verifyEventOwner(userId, eventId);
    if (own.isErr()) return SvcResult<JsonValue>::err(own.error());

    auto norm = normalizeOffsets(body);
    if (norm.isErr()) return SvcResult<JsonValue>::err(norm.error());

    // Replace the set transactionally. Transaction::execute throws on SQL error; the tx dtor
    // rolls back if commit() was never reached.
    auto txR = db_.beginTransaction();
    if (txR.isErr()) return SvcResult<JsonValue>::err(ServiceError::internal("Failed to save reminders"));
    try {
        Transaction tx = txR.takeValue();
        tx.execute("DELETE FROM event_reminders WHERE event_id = $1", {std::to_string(eventId)});
        for (int n : norm.value()) {
            tx.execute("INSERT INTO event_reminders (event_id, offset_minutes) VALUES ($1, $2)",
                       {std::to_string(eventId), std::to_string(n)});
        }
        if (tx.commit().isErr()) {
            return SvcResult<JsonValue>::err(ServiceError::internal("Failed to save reminders"));
        }
    } catch (const std::exception& e) {
        Logger::warn("general", "setReminders tx failed", {{"error", e.what()}});
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to save reminders"));
    }

    rescheduleForEvent(eventId); // (re)arm jobs from the new set
    return getReminders(userId, eventId);
}

// ─── Scheduling ──────────────────────────────────────────────

void ReminderService::scheduleReminder(int eventId, int reminderId, int ownerId,
                                       int offsetMinutes) {
    // Compute NOW() in the DB, then ask for the next occurrence strictly after it.
    std::string nowIso;
    try {
        auto nowRow = db_.queryOne("SELECT NOW()::text AS now", {});
        if (!nowRow) return;
        nowIso = nowRow->get("now");
    } catch (const std::exception&) {
        return;
    }

    auto nextOcc = events_.nextOccurrenceStartUtc(eventId, nowIso);
    if (nextOcc.isErr() || !nextOcc.value().has_value()) return; // nothing upcoming → no job

    const std::string& occUtc = *nextOcc.value();
    std::string runAt;
    try {
        // run_at = occurrence − offset minutes (computed in PG to avoid C++ time math).
        auto runRow = db_.queryOne(
            "SELECT ($1::timestamptz - make_interval(mins => $2))::text AS t",
            {occUtc, std::to_string(offsetMinutes)});
        if (!runRow) return;
        runAt = runRow->get("t");
    } catch (const std::exception&) {
        return;
    }

    JsonValue payload;
    payload["event_id"] = eventId;
    payload["reminder_id"] = reminderId;
    payload["user_id"] = ownerId;
    payload["occurrence_utc"] = occUtc;

    // One pending job per reminder: the chunk-67 unique index is WHERE status='pending', so
    // ON CONFLICT DO UPDATE replaces run_at when we reschedule.
    std::string dedupeKey = "rem:" + std::to_string(reminderId);
    auto enq = scheduler_.enqueue(JOB_TYPE, payload, runAt, /*maxAttempts=*/3, dedupeKey);
    if (enq.isErr()) {
        Logger::warn("scheduler", "failed to enqueue reminder job",
                     {{"reminder_id", reminderId}, {"error", enq.error()}});
    }
}

void ReminderService::rescheduleForEvent(int eventId) {
    auto ownerRow = db_.queryOne("SELECT owner_id FROM events WHERE id = $1",
                                 {std::to_string(eventId)});
    if (!ownerRow) return; // event gone
    int ownerId = ownerRow->getInt("owner_id");

    auto reminders = db_.query("SELECT id, offset_minutes FROM event_reminders WHERE event_id = $1",
                               {std::to_string(eventId)});
    for (const auto& r : reminders) {
        scheduleReminder(eventId, r.getInt("id"), ownerId, r.getInt("offset_minutes"));
    }
}

// ─── Worker handler ──────────────────────────────────────────

Result<void> ReminderService::handleReminderJob(const JsonValue& payload) {
    int eventId = payload.value("event_id", 0);
    int reminderId = payload.value("reminder_id", 0);
    int userId = payload.value("user_id", 0);
    if (eventId <= 0 || reminderId <= 0 || userId <= 0) {
        return Result<void>::ok(); // malformed → no-op (don't retry)
    }

    // Defensive existence checks (event or reminder may have been deleted/edited).
    auto ev = db_.queryOne("SELECT title, rrule FROM events WHERE id = $1",
                           {std::to_string(eventId)});
    if (!ev) return Result<void>::ok(); // event gone → no-op

    auto rem = db_.queryOne("SELECT offset_minutes FROM event_reminders WHERE id = $1 AND event_id = $2",
                            {std::to_string(reminderId), std::to_string(eventId)});
    if (!rem) return Result<void>::ok(); // reminder removed → no-op

    // Deliver (WS-free, worker-safe).
    std::string title = ev->get("title");
    std::string body = "Reminder: " + title;
    notifications_.createScheduled(userId, JOB_TYPE, title, body,
                                   "/events/" + std::to_string(eventId));

    // Re-arm the next occurrence for recurring events (single events do not re-arm).
    if (!ev->isNull("rrule")) {
        scheduleReminder(eventId, reminderId, userId, rem->getInt("offset_minutes"));
    }
    return Result<void>::ok();
}

} // namespace forge
