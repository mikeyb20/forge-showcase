#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"

#include <cstddef>
#include <string>
#include <vector>

namespace forge {

class SchedulerService;
class NotificationService;
class EventService;

// Manages per-event reminders: persists offsets, (re)schedules the next reminder job via the
// scheduler, and is the registered "event_reminder" job handler. Owner-scoped via the parent event.
class ReminderService {
public:
    ReminderService(Database& db, SchedulerService& scheduler,
                    NotificationService& notifications, EventService& events);

    SvcResult<JsonValue> getReminders(int userId, int eventId);                        // {offsets:[...]}
    SvcResult<JsonValue> setReminders(int userId, int eventId, const JsonValue& body); // replace-set

    // Re-arm all of an event's reminders to its current next occurrence. Idempotent. Called by
    // setReminders and by the EventService update hook. Best-effort (logs, never throws).
    void rescheduleForEvent(int eventId);

    // The scheduler JobHandler body (runs on the WORKER thread). Defensive: event/reminder gone =>
    // Result::ok() (no-op). Delivers via NotificationService::createScheduled (WS-free) and, for
    // recurring events, enqueues the next occurrence.
    Result<void> handleReminderJob(const JsonValue& payload);

    // Pure: validate/normalize the request offsets (dedupe, range, cap). Unit-testable.
    static SvcResult<std::vector<int>> normalizeOffsets(const JsonValue& body);

    static constexpr std::size_t MAX_REMINDERS = 5;
    static constexpr int MAX_OFFSET_MINUTES = 40320; // 28 days

private:
    // Returns owner_id on success, or notFound/forbidden.
    SvcResult<int> verifyEventOwner(int userId, int eventId);
    // (Re)schedule one reminder's next pending job. Best-effort.
    void scheduleReminder(int eventId, int reminderId, int ownerId, int offsetMinutes);

    Database& db_;
    SchedulerService& scheduler_;
    NotificationService& notifications_;
    EventService& events_;
};

} // namespace forge
