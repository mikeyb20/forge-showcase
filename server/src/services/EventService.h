#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <cstddef>
#include <functional>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace forge {

class Row;

// Calendar events. Owner-scoped (all reads/writes require ownership). Returns
// SvcResult<JsonValue>; never throws on user input. Recurrence expanded on read.
class EventService {
public:
    explicit EventService(Database& db);

    SvcResult<JsonValue> listEvents(int userId, const std::string& cursor, int limit);
    SvcResult<JsonValue> getEvent(int userId, int eventId);
    SvcResult<JsonValue> createEvent(int userId, const JsonValue& body);
    SvcResult<JsonValue> updateEvent(int userId, int eventId, const JsonValue& body);
    SvcResult<void>      deleteEvent(int userId, int eventId);

    // Expand all of the user's events into concrete instances within [fromUtc, toUtc).
    // fromUtc/toUtc are ISO-8601 (UTC). Caps window span and total instances.
    SvcResult<JsonValue> listInstances(int userId, const std::string& fromUtc,
                                       const std::string& toUtc, int maxInstances);

    // Next occurrence start (UTC ISO-8601-Z) strictly after `afterUtc`, or nullopt if none
    // (single event already past, or recurrence exhausted within the search horizon). NOT
    // owner-scoped — an internal helper; callers verify ownership separately. Used by ch69
    // reminders to compute reminder fire times.
    SvcResult<std::optional<std::string>> nextOccurrenceStartUtc(int eventId,
                                                                 const std::string& afterUtc);

    // Called after an event's time/rrule changes so reminders can be re-armed (wired in ch69).
    void setReminderHook(std::function<void(int eventId)> hook);

private:
    SvcResult<void> verifyOwnership(int userId, int eventId);
    JsonValue eventToJson(const Row& row);

    // Normalized, validated field set extracted from a create/update body.
    struct EventFields {
        std::string title;
        std::string description;
        std::string startLocal; // "YYYY-MM-DD HH:MM:SS"
        std::string endLocal;
        std::string timezone;
        bool allDay = false;
        std::string rrule;      // empty => single event (stored NULL via NULLIF)
    };

    // Validate body fields into a normalized set. `merge` (when set) supplies existing values
    // for keys the body omits, so updates re-validate the full record.
    SvcResult<EventFields> readEventFields(const JsonValue& body, const EventFields* merge);

    // Per-field validators used by readEventFields. Each writes into `f` and returns an error
    // (nullopt = ok). `merge` supplies the existing value when the body omits the field.
    std::optional<ServiceError> readTitleField(const JsonValue& body, const EventFields* merge,
                                               EventFields& f);
    std::optional<ServiceError> readDescriptionField(const JsonValue& body,
                                                     const EventFields* merge, EventFields& f);
    std::optional<ServiceError> readTimeFields(const JsonValue& body, const EventFields* merge,
                                               EventFields& f);
    std::optional<ServiceError> readTimezoneField(const JsonValue& body, const EventFields* merge,
                                                  EventFields& f);
    std::optional<ServiceError> readAllDayField(const JsonValue& body, const EventFields* merge,
                                                EventFields& f);
    std::optional<ServiceError> readRruleField(const JsonValue& body, const EventFields* merge,
                                               EventFields& f);

    std::optional<ServiceError> validateTimezone(const std::string& tz); // pg_timezone_names

    // Validate the instances [from,to) window (non-empty, ordered, span <= MAX_WINDOW_DAYS).
    SvcResult<void> validateInstanceWindow(const std::string& fromUtc, const std::string& toUtc);
    // Expand one recurring event's occurrences into `instances` (caps at `cap`). tz->local-window
    // bounds are memoized in `tzWindowCache`.
    void appendEventInstances(
        const Row& row, const std::string& fromUtc, const std::string& toUtc, int cap,
        std::unordered_map<std::string, std::pair<std::string, std::string>>& tzWindowCache,
        JsonValue& instances);
    // Memoized tz -> (local-window-start, local-window-end) civil bounds for [fromUtc,toUtc).
    std::optional<std::pair<std::string, std::string>> resolveLocalWindow(
        const std::string& fromUtc, const std::string& toUtc, const std::string& tz,
        std::unordered_map<std::string, std::pair<std::string, std::string>>& cache);
    // Convert local civil occurrence strings to UTC and append instance JSON (caps at `cap`).
    void emitInstances(const Row& row, const std::vector<std::string>& occLocal,
                       long durationSeconds, const std::string& tz, int cap, JsonValue& instances);

    // local civil <-> UTC via Postgres AT TIME ZONE (GCC has no chrono tzdb).
    SvcResult<std::pair<std::string, std::string>> utcWindowToLocal(
        const std::string& fromUtc, const std::string& toUtc, const std::string& tz);
    SvcResult<std::vector<std::pair<std::string, std::string>>> localOccurrencesToUtc(
        const std::vector<std::string>& localCivilList, long durationSeconds,
        const std::string& tz);

    // nextOccurrenceStartUtc helpers — split out to keep each branch simple.
    // Single (non-recurring) event: returns its start_utc if strictly after `afterUtc`, else nullopt.
    SvcResult<std::optional<std::string>> singleEventNext(const std::string& startUtc,
                                                          const std::string& afterUtc);
    // (afterUtc + 1s, afterUtc + horizon] as UTC text bounds — strictly-after, horizon-capped.
    SvcResult<std::pair<std::string, std::string>> occurrenceSearchWindow(
        const std::string& afterUtc);
    // Recurring event: first UTC occurrence within the local window, or nullopt if none.
    SvcResult<std::optional<std::string>> recurringNext(const Row& row, const std::string& afterUtc,
                                                        const std::string& tz);
    // First local-civil occurrence of `rruleStr` (event start `startLocal`) within the local
    // window, or nullopt if none. Keeps the RRULE type out of this header.
    SvcResult<std::optional<std::string>> firstLocalOccurrence(
        const std::string& startLocal, const std::string& rruleStr,
        const std::string& winStartLocal, const std::string& winEndLocal);

    Database& db_;
    std::function<void(int)> reminderHook_; // re-arm reminders on event time/rrule change (ch69)

    static constexpr int MAX_WINDOW_DAYS = 366;
    static constexpr int MAX_OCCURRENCE_HORIZON_DAYS = 730; // cap unbounded recurrence search
    static constexpr int MAX_INSTANCES   = 1000;
    static constexpr std::size_t MAX_TITLE = 255;
    static constexpr std::size_t MAX_DESC  = 20000;
    static constexpr std::size_t MAX_TZ    = 64;
    static constexpr std::size_t MAX_RRULE = 512;
};

} // namespace forge
