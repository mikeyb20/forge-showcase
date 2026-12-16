#include "EventService.h"

#include "../db/SqlTime.h"
#include "../util/Logger.h"
#include "../util/Recurrence.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>
#include <exception>

namespace forge {

namespace {

// All selectable columns, in a stable order shared by every query.
const char* const COLS =
    "id, owner_id, title, description, start_local, end_local, timezone, all_day, rrule, "
    "start_utc, created_at, updated_at";

// Read `n` decimal digits from `s` at `pos` into `out`. false if out of bounds or non-digit.
bool readDigits(const std::string& s, std::size_t pos, std::size_t n, int& out) {
    if (pos + n > s.size()) return false;
    int v = 0;
    for (std::size_t i = 0; i < n; ++i) {
        char ch = s[pos + i];
        if (ch < '0' || ch > '9') return false;
        v = v * 10 + (ch - '0');
    }
    out = v;
    return true;
}

// Fixed separators for "YYYY-MM-DD<sep>HH:MM" (date/time sep is space, 'T', or 't').
bool civilSeparatorsOk(const std::string& s) {
    if (s[4] != '-' || s[7] != '-') return false;
    if (s[10] != ' ' && s[10] != 'T' && s[10] != 't') return false;
    return s[13] == ':';
}

// Positional parse of the numeric fields + separators (optional trailing ":SS").
bool parseCivilLayout(const std::string& s, CivilDateTime& c) {
    struct Field { std::size_t pos, width; int* out; };
    const Field fields[] = {
        {0, 4, &c.year}, {5, 2, &c.month}, {8, 2, &c.day},
        {11, 2, &c.hour}, {14, 2, &c.minute},
    };
    for (const auto& f : fields) {
        if (!readDigits(s, f.pos, f.width, *f.out)) return false;
    }
    if (!civilSeparatorsOk(s)) return false;
    if (s.size() >= 19 && s[16] == ':') {
        return readDigits(s, 17, 2, c.second);
    }
    c.second = 0;
    return true;
}

// Field-range validity (month/day-of-month/time-of-day).
bool civilFieldsInRange(const CivilDateTime& c) {
    if (c.month < 1 || c.month > 12) return false;
    if (c.day < 1 || c.day > daysInMonth(c.year, c.month)) return false;
    if (c.hour > 23 || c.minute > 59 || c.second > 59) return false;
    return true;
}

// Parse a naive civil datetime accepting "YYYY-MM-DD[ T]HH:MM[:SS]" with an optional
// fractional-seconds suffix. Validates field ranges. nullopt on any malformation.
std::optional<CivilDateTime> parseCivil(const std::string& sIn) {
    std::string s = sIn;
    // Trim a fractional-seconds / trailing zone suffix if present.
    auto dot = s.find('.');
    if (dot != std::string::npos) s = s.substr(0, dot);
    if (s.size() < 16) return std::nullopt; // minimum "YYYY-MM-DDTHH:MM"

    CivilDateTime c;
    if (!parseCivilLayout(s, c)) return std::nullopt;
    if (!civilFieldsInRange(c)) return std::nullopt;
    return c;
}

std::string civilToSqlText(const CivilDateTime& c) {
    char buf[24];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02d %02d:%02d:%02d",
                  c.year, c.month, c.day, c.hour, c.minute, c.second);
    return std::string(buf);
}

// Naive wall-clock seconds between two civil datetimes (b - a). Both assumed valid.
long civilDiffSeconds(const CivilDateTime& a, const CivilDateTime& b) {
    long dayDiff = static_cast<long>(daysFromCivil(b.year, b.month, b.day) -
                                     daysFromCivil(a.year, a.month, a.day));
    long aSec = a.hour * 3600L + a.minute * 60L + a.second;
    long bSec = b.hour * 3600L + b.minute * 60L + b.second;
    return dayDiff * 86400L + (bSec - aSec);
}

// Convert a Postgres naive-timestamp text ("YYYY-MM-DD HH:MM:SS[.ffffff]") to ISO naive
// ("YYYY-MM-DDTHH:MM:SS") for JSON, trimming fractional seconds.
std::string localToIso(const std::string& pg) {
    std::string s = pg;
    auto dot = s.find('.');
    if (dot != std::string::npos) s = s.substr(0, dot);
    if (s.size() > 10 && s[10] == ' ') s[10] = 'T';
    return s;
}

// Build a Postgres timestamp[] array literal from civil-text values. The values contain
// no quotes/backslashes, so plain double-quoting is safe.
std::string pgTimestampArray(const std::vector<std::string>& values) {
    std::string out = "{";
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i) out += ',';
        out += '"';
        out += values[i];
        out += '"';
    }
    out += '}';
    return out;
}

} // namespace

EventService::EventService(Database& db) : db_(db) {}

// ─── Helpers ─────────────────────────────────────────────────

SvcResult<void> EventService::verifyOwnership(int userId, int eventId) {
    auto row = db_.queryOne("SELECT owner_id FROM events WHERE id = $1", {std::to_string(eventId)});
    if (!row) {
        return SvcResult<void>::err(ServiceError::notFound("Event not found"));
    }
    if (row->getInt("owner_id") != userId) {
        return SvcResult<void>::err(ServiceError::forbidden("Not authorized"));
    }
    return SvcResult<void>::ok();
}

JsonValue EventService::eventToJson(const Row& row) {
    JsonValue j;
    j["id"] = row.getInt("id");
    j["owner_id"] = row.getInt("owner_id");
    j["title"] = row.get("title");
    j["description"] = row.get("description");
    j["start_local"] = localToIso(row.get("start_local"));
    j["end_local"] = localToIso(row.get("end_local"));
    j["timezone"] = row.get("timezone");
    j["all_day"] = row.getBool("all_day");
    j["rrule"] = row.isNull("rrule") ? JsonValue(nullptr) : JsonValue(row.get("rrule"));
    j["start_utc"] = pgToIso(row.get("start_utc"));
    j["created_at"] = pgToIso(row.get("created_at"));
    j["updated_at"] = pgToIso(row.get("updated_at"));
    return j;
}

std::optional<ServiceError> EventService::validateTimezone(const std::string& tz) {
    if (tz.empty() || tz.size() > MAX_TZ) {
        return ServiceError::badRequest("Invalid timezone");
    }
    // Parameterized exact match — the tz name is never concatenated into AT TIME ZONE.
    auto row = db_.queryOne("SELECT 1 AS ok FROM pg_timezone_names WHERE name = $1", {tz});
    if (!row) {
        return ServiceError::badRequest("Unknown timezone");
    }
    return std::nullopt;
}

std::optional<ServiceError> EventService::readTitleField(const JsonValue& body,
                                                         const EventFields* merge, EventFields& f) {
    if (body.contains("title") && body["title"].is_string()) {
        f.title = body["title"].get<std::string>();
    } else if (merge) {
        f.title = merge->title;
    } else {
        return ServiceError::badRequest("Missing 'title' field");
    }
    if (f.title.empty() || f.title.size() > MAX_TITLE) {
        return ServiceError::badRequest("Title must be 1-255 characters");
    }
    return std::nullopt;
}

std::optional<ServiceError> EventService::readDescriptionField(const JsonValue& body,
                                                               const EventFields* merge,
                                                               EventFields& f) {
    if (body.contains("description") && body["description"].is_string()) {
        f.description = body["description"].get<std::string>();
    } else if (merge) {
        f.description = merge->description;
    }
    if (f.description.size() > MAX_DESC) {
        return ServiceError::badRequest("Description too large");
    }
    return std::nullopt;
}

std::optional<ServiceError> EventService::readTimeFields(const JsonValue& body,
                                                         const EventFields* merge, EventFields& f) {
    std::string startRaw;
    if (body.contains("start_local") && body["start_local"].is_string()) {
        startRaw = body["start_local"].get<std::string>();
    } else if (merge) {
        startRaw = merge->startLocal;
    } else {
        return ServiceError::badRequest("Missing 'start_local' field");
    }
    std::string endRaw;
    if (body.contains("end_local") && body["end_local"].is_string()) {
        endRaw = body["end_local"].get<std::string>();
    } else if (merge) {
        endRaw = merge->endLocal;
    } else {
        return ServiceError::badRequest("Missing 'end_local' field");
    }
    auto startC = parseCivil(startRaw);
    if (!startC) return ServiceError::badRequest("Invalid 'start_local' (expected YYYY-MM-DDTHH:MM:SS)");
    auto endC = parseCivil(endRaw);
    if (!endC) return ServiceError::badRequest("Invalid 'end_local' (expected YYYY-MM-DDTHH:MM:SS)");
    if (*endC < *startC) {
        return ServiceError::badRequest("end_local must be >= start_local");
    }
    f.startLocal = civilToSqlText(*startC);
    f.endLocal = civilToSqlText(*endC);
    return std::nullopt;
}

std::optional<ServiceError> EventService::readTimezoneField(const JsonValue& body,
                                                            const EventFields* merge,
                                                            EventFields& f) {
    std::string tz = "UTC";
    if (body.contains("timezone") && body["timezone"].is_string()) {
        tz = body["timezone"].get<std::string>();
    } else if (merge) {
        tz = merge->timezone;
    }
    if (auto tzErr = validateTimezone(tz)) return *tzErr;
    f.timezone = tz;
    return std::nullopt;
}

std::optional<ServiceError> EventService::readAllDayField(const JsonValue& body,
                                                          const EventFields* merge, EventFields& f) {
    if (body.contains("all_day") && body["all_day"].is_boolean()) {
        f.allDay = body["all_day"].get<bool>();
    } else if (merge) {
        f.allDay = merge->allDay;
    }
    return std::nullopt;
}

std::optional<ServiceError> EventService::readRruleField(const JsonValue& body,
                                                         const EventFields* merge, EventFields& f) {
    // rrule (optional; null/absent => single event).
    if (!body.contains("rrule")) {
        if (merge) f.rrule = merge->rrule;
        return std::nullopt;
    }
    if (body["rrule"].is_null()) {
        f.rrule = "";
        return std::nullopt;
    }
    if (!body["rrule"].is_string()) {
        return ServiceError::badRequest("rrule must be a string or null");
    }
    std::string r = body["rrule"].get<std::string>();
    if (!r.empty()) {
        if (r.size() > MAX_RRULE) return ServiceError::badRequest("rrule too large");
        auto parsed = parseRRule(r);
        if (parsed.isErr()) return ServiceError::badRequest("Invalid rrule: " + parsed.error());
    }
    f.rrule = r;
    return std::nullopt;
}

SvcResult<EventService::EventFields> EventService::readEventFields(const JsonValue& body,
                                                                  const EventFields* merge) {
    using R = SvcResult<EventFields>;
    EventFields f;
    if (auto e = readTitleField(body, merge, f)) return R::err(*e);
    if (auto e = readDescriptionField(body, merge, f)) return R::err(*e);
    if (auto e = readTimeFields(body, merge, f)) return R::err(*e);
    if (auto e = readTimezoneField(body, merge, f)) return R::err(*e);
    if (auto e = readAllDayField(body, merge, f)) return R::err(*e);
    if (auto e = readRruleField(body, merge, f)) return R::err(*e);
    return R::ok(std::move(f));
}

// ─── CRUD ────────────────────────────────────────────────────

SvcResult<JsonValue> EventService::createEvent(int userId, const JsonValue& body) {
    auto fields = readEventFields(body, nullptr);
    if (fields.isErr()) return SvcResult<JsonValue>::err(fields.error());
    const EventFields& f = fields.value();

    try {
        auto row = db_.queryOne(
            std::string("INSERT INTO events "
                        "(owner_id, title, description, start_local, end_local, timezone, all_day, "
                        " rrule, start_utc) "
                        "VALUES ($1, $2, $3, $4::timestamp, $5::timestamp, $6, $7, NULLIF($8, ''), "
                        "        ($4::timestamp AT TIME ZONE $6)) "
                        "RETURNING ") + COLS,
            {std::to_string(userId), f.title, f.description, f.startLocal, f.endLocal, f.timezone,
             f.allDay ? "true" : "false", f.rrule});
        if (!row) {
            return SvcResult<JsonValue>::err(ServiceError::internal("Failed to create event"));
        }
        return SvcResult<JsonValue>::ok(eventToJson(*row));
    } catch (const std::exception& e) {
        Logger::warn("general", "createEvent failed", {{"error", e.what()}});
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to create event"));
    }
}

SvcResult<JsonValue> EventService::getEvent(int userId, int eventId) {
    auto row = db_.queryOne(std::string("SELECT ") + COLS + " FROM events WHERE id = $1",
                            {std::to_string(eventId)});
    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Event not found"));
    }
    if (row->getInt("owner_id") != userId) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not authorized"));
    }
    return SvcResult<JsonValue>::ok(eventToJson(*row));
}

SvcResult<JsonValue> EventService::listEvents(int userId, const std::string& cursor, int limit) {
    std::string sql = std::string("SELECT ") + COLS + " FROM events WHERE owner_id = $1";
    std::vector<std::string> params = {std::to_string(userId)};
    int paramIdx = 2;

    // Cursor-based pagination (ASCENDING): cursor format is "start_utc,id".
    if (!cursor.empty()) {
        auto commaPos = cursor.rfind(',');
        if (commaPos == std::string::npos) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
        }
        std::string cursorTs = cursor.substr(0, commaPos);
        std::string cursorId = cursor.substr(commaPos + 1);
        sql += " AND (start_utc > $" + std::to_string(paramIdx)
             + " OR (start_utc = $" + std::to_string(paramIdx)
             + " AND id > $" + std::to_string(paramIdx + 1) + "))";
        params.push_back(cursorTs);
        params.push_back(cursorId);
        paramIdx += 2;
    }

    sql += " ORDER BY start_utc ASC, id ASC LIMIT $" + std::to_string(paramIdx);
    params.push_back(std::to_string(limit + 1));

    std::vector<Row> rows;
    try {
        rows = db_.query(sql, params);
    } catch (const std::exception&) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
    }

    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue events = JsonValue::array();
    for (const auto& row : rows) {
        events.push_back(eventToJson(row));
    }

    JsonValue result;
    result["events"] = std::move(events);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        const auto& last = rows.back();
        // RAW start_utc (NOT pgToIso — ms truncation would move the keyset boundary).
        std::string ts = last.get("start_utc");
        for (auto& c : ts) {
            if (c == ' ') c = 'T';
        }
        result["next_cursor"] = ts + "," + std::to_string(last.getInt("id"));
    }
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> EventService::updateEvent(int userId, int eventId, const JsonValue& body) {
    auto ownership = verifyOwnership(userId, eventId);
    if (ownership.isErr()) return SvcResult<JsonValue>::err(ownership.error());

    auto existing = db_.queryOne(std::string("SELECT ") + COLS + " FROM events WHERE id = $1",
                                 {std::to_string(eventId)});
    if (!existing) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Event not found"));
    }

    EventFields cur;
    cur.title = existing->get("title");
    cur.description = existing->get("description");
    cur.startLocal = existing->get("start_local");
    cur.endLocal = existing->get("end_local");
    cur.timezone = existing->get("timezone");
    cur.allDay = existing->getBool("all_day");
    cur.rrule = existing->isNull("rrule") ? "" : existing->get("rrule");

    auto fields = readEventFields(body, &cur);
    if (fields.isErr()) return SvcResult<JsonValue>::err(fields.error());
    const EventFields& f = fields.value();

    try {
        auto row = db_.queryOne(
            std::string("UPDATE events SET title = $2, description = $3, "
                        "start_local = $4::timestamp, end_local = $5::timestamp, timezone = $6, "
                        "all_day = $7, rrule = NULLIF($8, ''), "
                        "start_utc = ($4::timestamp AT TIME ZONE $6), updated_at = NOW() "
                        "WHERE id = $1 RETURNING ") + COLS,
            {std::to_string(eventId), f.title, f.description, f.startLocal, f.endLocal, f.timezone,
             f.allDay ? "true" : "false", f.rrule});
        if (!row) {
            return SvcResult<JsonValue>::err(ServiceError::internal("Failed to update event"));
        }
        // Re-arm reminders against the new time/rrule (ch69). Best-effort; hook never throws.
        if (reminderHook_) reminderHook_(eventId);
        return SvcResult<JsonValue>::ok(eventToJson(*row));
    } catch (const std::exception& e) {
        Logger::warn("general", "updateEvent failed", {{"error", e.what()}});
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to update event"));
    }
}

void EventService::setReminderHook(std::function<void(int)> hook) {
    reminderHook_ = std::move(hook);
}

SvcResult<std::optional<std::string>> EventService::singleEventNext(const std::string& startUtc,
                                                                    const std::string& afterUtc) {
    using R = SvcResult<std::optional<std::string>>;
    try {
        auto chk = db_.queryOne("SELECT ($1::timestamptz > $2::timestamptz) AS after",
                                {startUtc, afterUtc});
        if (chk && chk->getBool("after")) return R::ok(pgToIso(startUtc));
        return R::ok(std::nullopt);
    } catch (const std::exception&) {
        return R::err(ServiceError::badRequest("Invalid timestamp"));
    }
}

SvcResult<std::pair<std::string, std::string>> EventService::occurrenceSearchWindow(
    const std::string& afterUtc) {
    using R = SvcResult<std::pair<std::string, std::string>>;
    // (afterUtc + 1s, afterUtc + horizon]: the +1s lower bound excludes an occurrence exactly at
    // afterUtc (strictly-after); the upper bound caps an otherwise unbounded recurrence search.
    try {
        auto bounds = db_.queryOne(
            "SELECT ($1::timestamptz + interval '1 second')::text AS f, "
            "       ($1::timestamptz + make_interval(days => $2))::text AS t",
            {afterUtc, std::to_string(MAX_OCCURRENCE_HORIZON_DAYS)});
        if (!bounds) return R::err(ServiceError::internal("Window computation failed"));
        return R::ok(std::make_pair(bounds->get("f"), bounds->get("t")));
    } catch (const std::exception&) {
        return R::err(ServiceError::badRequest("Invalid afterUtc timestamp"));
    }
}

SvcResult<std::optional<std::string>> EventService::firstLocalOccurrence(
    const std::string& startLocal, const std::string& rruleStr,
    const std::string& winStartLocal, const std::string& winEndLocal) {
    using R = SvcResult<std::optional<std::string>>;
    auto parsed = parseRRule(rruleStr);
    if (parsed.isErr()) return R::err(ServiceError::badRequest("Invalid rrule: " + parsed.error()));
    auto startC = parseCivil(startLocal);
    auto winStartC = parseCivil(winStartLocal);
    auto winEndC = parseCivil(winEndLocal);
    if (!startC || !winStartC || !winEndC) {
        return R::err(ServiceError::internal("Occurrence parse failed"));
    }
    auto occ = expandRRule(*startC, parsed.value(), *winStartC, *winEndC, /*maxInstances=*/1);
    if (occ.empty()) return R::ok(std::nullopt);
    return R::ok(civilToSqlText(occ[0]));
}

SvcResult<std::optional<std::string>> EventService::recurringNext(const Row& row,
                                                                 const std::string& afterUtc,
                                                                 const std::string& tz) {
    using R = SvcResult<std::optional<std::string>>;
    auto window = occurrenceSearchWindow(afterUtc);
    if (window.isErr()) return R::err(window.error());
    auto win = utcWindowToLocal(window.value().first, window.value().second, tz);
    if (win.isErr()) return R::err(win.error());

    auto local = firstLocalOccurrence(row.get("start_local"), row.get("rrule"),
                                      win.value().first, win.value().second);
    if (local.isErr()) return R::err(local.error());
    if (!local.value().has_value()) return R::ok(std::nullopt);

    auto conv = localOccurrencesToUtc({*local.value()}, /*durationSeconds=*/0, tz);
    if (conv.isErr()) return R::err(conv.error());
    if (conv.value().empty()) return R::ok(std::nullopt);
    return R::ok(pgToIso(conv.value()[0].first));
}

SvcResult<std::optional<std::string>> EventService::nextOccurrenceStartUtc(
    int eventId, const std::string& afterUtc) {
    using R = SvcResult<std::optional<std::string>>;
    auto row = db_.queryOne(
        "SELECT start_local, end_local, timezone, rrule, start_utc::text AS start_utc "
        "FROM events WHERE id = $1",
        {std::to_string(eventId)});
    if (!row) return R::err(ServiceError::notFound("Event not found"));

    // Single (non-recurring) event: its start is the only occurrence.
    if (row->isNull("rrule")) return singleEventNext(row->get("start_utc"), afterUtc);
    return recurringNext(*row, afterUtc, row->get("timezone"));
}

SvcResult<void> EventService::deleteEvent(int userId, int eventId) {
    auto ownership = verifyOwnership(userId, eventId);
    if (ownership.isErr()) return ownership;
    db_.execute("DELETE FROM events WHERE id = $1", {std::to_string(eventId)});
    return SvcResult<void>::ok();
}

// ─── Recurrence expansion ────────────────────────────────────

SvcResult<std::pair<std::string, std::string>> EventService::utcWindowToLocal(
    const std::string& fromUtc, const std::string& toUtc, const std::string& tz) {
    try {
        auto row = db_.queryOne(
            "SELECT ($1::timestamptz AT TIME ZONE $3)::text AS a, "
            "       ($2::timestamptz AT TIME ZONE $3)::text AS b",
            {fromUtc, toUtc, tz});
        if (!row) {
            return SvcResult<std::pair<std::string, std::string>>::err(
                ServiceError::internal("Window conversion failed"));
        }
        return SvcResult<std::pair<std::string, std::string>>::ok(
            std::make_pair(row->get("a"), row->get("b")));
    } catch (const std::exception&) {
        return SvcResult<std::pair<std::string, std::string>>::err(
            ServiceError::badRequest("Invalid from/to timestamp"));
    }
}

SvcResult<std::vector<std::pair<std::string, std::string>>> EventService::localOccurrencesToUtc(
    const std::vector<std::string>& localCivilList, long durationSeconds, const std::string& tz) {
    using R = SvcResult<std::vector<std::pair<std::string, std::string>>>;
    std::vector<std::pair<std::string, std::string>> out;
    if (localCivilList.empty()) return R::ok(std::move(out));
    try {
        auto rows = db_.query(
            "SELECT (t AT TIME ZONE $2)::text AS s, "
            "       ((t + ($3 || ' seconds')::interval) AT TIME ZONE $2)::text AS e "
            "FROM unnest($1::timestamp[]) WITH ORDINALITY AS u(t, ord) ORDER BY ord",
            {pgTimestampArray(localCivilList), tz, std::to_string(durationSeconds)});
        for (const auto& row : rows) {
            out.emplace_back(row.get("s"), row.get("e"));
        }
        return R::ok(std::move(out));
    } catch (const std::exception&) {
        return R::err(ServiceError::internal("Occurrence conversion failed"));
    }
}

namespace {

// Append one instance object to `instances`. `recurring` selects the rrule field source.
void pushInstanceJson(JsonValue& instances, int eventId, const std::string& startUtc,
                      const std::string& endUtc, const Row& row, bool recurring) {
    JsonValue inst;
    inst["event_id"] = eventId;
    inst["start_utc"] = pgToIso(startUtc);
    inst["end_utc"] = pgToIso(endUtc);
    inst["title"] = row.get("title");
    inst["description"] = row.get("description");
    inst["all_day"] = row.getBool("all_day");
    inst["rrule"] = recurring ? JsonValue(row.get("rrule")) : JsonValue(nullptr);
    instances.push_back(std::move(inst));
}

} // namespace

SvcResult<void> EventService::validateInstanceWindow(const std::string& fromUtc,
                                                     const std::string& toUtc) {
    if (fromUtc.empty() || toUtc.empty()) {
        return SvcResult<void>::err(ServiceError::badRequest("from and to are required"));
    }
    // Validate ordering + window span in SQL (also rejects unparseable timestamps).
    try {
        auto chk = db_.queryOne(
            "SELECT ($2::timestamptz > $1::timestamptz) AS ordered, "
            "       (($2::timestamptz - $1::timestamptz) > interval '366 days') AS too_big",
            {fromUtc, toUtc});
        if (!chk) return SvcResult<void>::err(ServiceError::internal("Window validation failed"));
        if (!chk->getBool("ordered")) {
            return SvcResult<void>::err(ServiceError::badRequest("from must precede to"));
        }
        if (chk->getBool("too_big")) {
            return SvcResult<void>::err(ServiceError::badRequest("Window too large (max 366 days)"));
        }
    } catch (const std::exception&) {
        return SvcResult<void>::err(ServiceError::badRequest("Invalid from/to timestamp"));
    }
    return SvcResult<void>::ok();
}

std::optional<std::pair<std::string, std::string>> EventService::resolveLocalWindow(
    const std::string& fromUtc, const std::string& toUtc, const std::string& tz,
    std::unordered_map<std::string, std::pair<std::string, std::string>>& cache) {
    auto cached = cache.find(tz);
    if (cached != cache.end()) return cached->second;
    auto w = utcWindowToLocal(fromUtc, toUtc, tz);
    if (w.isErr()) return std::nullopt;
    cache.emplace(tz, w.value());
    return w.value();
}

void EventService::emitInstances(const Row& row, const std::vector<std::string>& occLocal,
                                 long durationSeconds, const std::string& tz, int cap,
                                 JsonValue& instances) {
    auto conv = localOccurrencesToUtc(occLocal, durationSeconds, tz);
    if (conv.isErr()) return;
    int eventId = row.getInt("id");
    for (const auto& [startUtc, endUtc] : conv.value()) {
        if (static_cast<int>(instances.size()) >= cap) break;
        pushInstanceJson(instances, eventId, startUtc, endUtc, row, true);
    }
}

void EventService::appendEventInstances(
    const Row& row, const std::string& fromUtc, const std::string& toUtc, int cap,
    std::unordered_map<std::string, std::pair<std::string, std::string>>& tzWindowCache,
    JsonValue& instances) {
    int eventId = row.getInt("id");
    auto parsed = parseRRule(row.get("rrule"));
    if (parsed.isErr()) {
        Logger::warn("general", "skipping event with bad rrule",
                     {{"event_id", eventId}, {"error", parsed.error()}});
        return;
    }
    auto startC = parseCivil(row.get("start_local"));
    auto endC = parseCivil(row.get("end_local"));
    if (!startC || !endC) return;

    std::string tz = row.get("timezone");
    auto win = resolveLocalWindow(fromUtc, toUtc, tz, tzWindowCache);
    if (!win) return;
    auto winStartC = parseCivil(win->first);
    auto winEndC = parseCivil(win->second);
    if (!winStartC || !winEndC) return;

    auto occ = expandRRule(*startC, parsed.value(), *winStartC, *winEndC, cap);
    if (occ.empty()) return;

    std::vector<std::string> occLocal;
    occLocal.reserve(occ.size());
    for (const auto& o : occ) occLocal.push_back(civilToSqlText(o));

    emitInstances(row, occLocal, civilDiffSeconds(*startC, *endC), tz, cap, instances);
}

SvcResult<JsonValue> EventService::listInstances(int userId, const std::string& fromUtc,
                                                 const std::string& toUtc, int maxInstances) {
    if (auto w = validateInstanceWindow(fromUtc, toUtc); w.isErr()) {
        return SvcResult<JsonValue>::err(w.error());
    }

    int cap = maxInstances < MAX_INSTANCES ? maxInstances : MAX_INSTANCES;
    if (cap < 1) cap = 1;

    std::vector<Row> rows;
    try {
        rows = db_.query(
            std::string("SELECT ") + COLS + ", (end_local AT TIME ZONE timezone)::text AS end_utc "
            "FROM events WHERE owner_id = $1 AND start_utc < $3::timestamptz "
            "  AND (rrule IS NOT NULL OR (end_local AT TIME ZONE timezone) > $2::timestamptz) "
            "ORDER BY start_utc ASC",
            {std::to_string(userId), fromUtc, toUtc});
    } catch (const std::exception&) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid from/to timestamp"));
    }

    JsonValue instances = JsonValue::array();
    // Cache the local-window bounds per timezone (one PG round-trip per distinct tz).
    std::unordered_map<std::string, std::pair<std::string, std::string>> tzWindowCache;

    for (const auto& row : rows) {
        if (static_cast<int>(instances.size()) >= cap) break;
        if (row.isNull("rrule")) {
            // Single event — already overlap-filtered by the query; emit one instance.
            pushInstanceJson(instances, row.getInt("id"), row.get("start_utc"), row.get("end_utc"),
                             row, false);
        } else {
            appendEventInstances(row, fromUtc, toUtc, cap, tzWindowCache, instances);
        }
    }

    // Sort by start_utc ascending (ISO-8601-Z strings sort chronologically).
    std::sort(instances.begin(), instances.end(), [](const JsonValue& a, const JsonValue& b) {
        return a["start_utc"].get<std::string>() < b["start_utc"].get<std::string>();
    });

    bool truncated = static_cast<int>(instances.size()) >= cap;
    JsonValue result;
    result["instances"] = std::move(instances);
    result["truncated"] = truncated;
    return SvcResult<JsonValue>::ok(std::move(result));
}

} // namespace forge
