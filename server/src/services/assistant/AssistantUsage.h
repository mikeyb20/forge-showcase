#pragma once

#include "../../util/Json.h"
#include "../../util/ServiceError.h"

#include <cstdint>
#include <map>
#include <string>

namespace forge {

class Database;
class SchedulerService;

// One assistant request as stored in assistant_usage (F-32 AC-134). No question or answer
// text: only who, which model and skill, tokens, cost, time taken and whether it worked.
struct AssistantUsageRow {
    std::int64_t atEpochMs = 0;  // when the model call finished
    int userId = 0;              // 0 = nobody (stored as NULL)
    std::string provider;        // "claude" | "local"
    std::string model;           // label, as replies show it
    std::string skill;           // the skill the model picked; empty when it picked none
    long long inputTokens = 0;
    long long outputTokens = 0;
    double costUsd = 0.0;        // what the SpendLedger was charged (0 for local)
    long long durationMs = 0;
    bool ok = false;             // the model answered with a known skill and valid args
    std::string skillGroup;      // routed group (migration 026); empty = unknown
    std::string requestId;       // the reply's request_id; empty = none (stored as NULL)
    // Which model call of the turn (migration 029): "router" (picks the group; skill empty)
    // or "pick" (picks the skill). Request counts, failures and thumbs use "pick" rows only.
    std::string stage = "pick";
};

// assistant_usage reads and writes (migration 025). Days and months are the Forge server's
// local ones (the time zone libc uses for localtime_r, as SpendLedger's month), passed to
// Postgres by name.
class AssistantUsageService {
public:
    explicit AssistantUsageService(Database& db, std::string timezone = serverTimezone());

    // Insert one row. Event loop (or scheduler) only, never an assistant worker.
    SvcResult<void> record(const AssistantUsageRow& row);

    // Sum of cost_usd for a "YYYY-MM" month, per user id and overall (AC-138).
    struct MonthTotals {
        double totalUsd = 0.0;
        std::map<int, double> users;
    };
    SvcResult<MonthTotals> monthTotals(const std::string& month);

    // Requests today and this month (server-local day and month), all users together:
    // what GET /assistant/usage adds for admins (AC-135). Rolled-up rows count their requests.
    struct RequestCounts {
        long long today = 0;
        long long month = 0;
    };
    SvcResult<RequestCounts> requestCounts();

    // GET /assistant/usage/summary: range is 7d | 30d | 3m | 12m (badRequest otherwise).
    // {"range", "from", "to", "timezone",
    //  "days": [{"day", "requests", "cost_usd", "failures"}] (every day in the range),
    //  "totals": {"requests", "cost_usd", "failures", "avg_duration_ms", "input_tokens",
    //             "output_tokens"},
    //  "by_model": [{"provider", "model", "requests", "cost_usd"}],
    //  "by_skill": [{"skill", "requests", "cost_usd"}],
    //  "by_user": [{"user_id", "username", "requests", "cost_usd"}],
    //  "by_group": [{"group", "stage", "provider", "model", "requests", "failures",
    //                "avg_duration_ms", "cost_usd", "good", "bad"}]}
    // Requests and failures count turns ("pick" rows); costs and tokens add every model call,
    // router calls included. by_model counts calls per model (router calls under the router's
    // model). by_group has one "router" line per router model (group ""); its requests are
    // router calls and its failures are router answers that named no known group.
    // A bounded aggregate (≤ 366 days; one entry per model, skill or user), so no cursor.
    SvcResult<JsonValue> summary(const std::string& range);

    // POST /assistant/feedback: the caller's thumbs on one of their own replies. rating is 1,
    // -1, or 0 to clear it. Another user's request id looks exactly like a missing one.
    SvcResult<void> rate(int userId, const std::string& requestId, int rating);

    // NF-15: rows older than olderThanDays become one row per day, provider, model, skill
    // and outcome (user_id NULL). Returns how many roll-up rows were written.
    SvcResult<int> rollUp(int olderThanDays = kRollUpAfterDays);

    // Daily "assistant_usage_rollup" job on the shared scheduler (queues the next run first).
    void schedule(SchedulerService& scheduler);

    const std::string& timezone() const { return timezone_; }

    // TZ (minus a leading ':' or zoneinfo path), else /etc/localtime's link target, else
    // /etc/timezone, else "UTC".
    static std::string serverTimezone();

    static constexpr int kRollUpAfterDays = 400;
    static constexpr const char* kJobType = "assistant_usage_rollup";
    static constexpr int kRollUpIntervalSeconds = 86400;

private:
    Database& db_;
    std::string timezone_;
};

} // namespace forge
