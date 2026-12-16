#include "AssistantUsage.h"

#include "../../db/Database.h"
#include "../../util/Logger.h"
#include "../SchedulerService.h"

#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <regex>

namespace forge {

namespace {

double toDouble(const std::string& s) {
    try {
        return s.empty() ? 0.0 : std::stod(s);
    } catch (const std::exception&) {
        return 0.0;
    }
}

long long toLong(const std::string& s) {
    try {
        return s.empty() ? 0 : std::stoll(s);
    } catch (const std::exception&) {
        return 0;
    }
}

std::string fixed9(double v) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.9f", v > 0 ? v : 0.0);
    return buf;
}

// "America/Toronto" from ".../zoneinfo/America/Toronto"; empty if there is no zoneinfo part.
std::string zoneFromPath(const std::string& path) {
    auto pos = path.find("zoneinfo/");
    return pos == std::string::npos ? "" : path.substr(pos + 9);
}

bool plausibleZone(const std::string& s) {
    static const std::regex re(R"(^[A-Za-z][A-Za-z0-9_/+\-]{0,63}$)");
    return std::regex_match(s, re);
}

// Range -> how far back: {days, months}; exactly one is non-zero.
bool parseRange(const std::string& range, int& days, int& months) {
    days = months = 0;
    if (range == "7d") days = 7;
    else if (range == "30d") days = 30;
    else if (range == "3m") months = 3;
    else if (range == "12m") months = 12;
    else return false;
    return true;
}

} // namespace

AssistantUsageService::AssistantUsageService(Database& db, std::string timezone)
    : db_(db), timezone_(std::move(timezone)) {
    if (!plausibleZone(timezone_)) timezone_ = "UTC";
    // Postgres must know the name too; fall back to UTC rather than fail every query.
    try {
        db_.queryOne("SELECT NOW() AT TIME ZONE $1 AS t", {timezone_});
    } catch (const std::exception&) {
        Logger::warn("assistant", "Unknown server time zone for usage days, using UTC",
                     {{"timezone", timezone_}});
        timezone_ = "UTC";
    }
}

std::string AssistantUsageService::serverTimezone() {
    if (const char* tz = std::getenv("TZ"); tz && *tz) {
        std::string s = tz[0] == ':' ? tz + 1 : tz;
        if (auto z = zoneFromPath(s); !z.empty()) return z;
        if (plausibleZone(s)) return s;
    }
    std::error_code ec;
    auto target = std::filesystem::read_symlink("/etc/localtime", ec);
    if (!ec) {
        if (auto z = zoneFromPath(target.string()); !z.empty()) return z;
    }
    std::ifstream f("/etc/timezone");
    std::string line;
    if (f && std::getline(f, line) && plausibleZone(line)) return line;
    return "UTC";
}

SvcResult<void> AssistantUsageService::record(const AssistantUsageRow& row) {
    try {
        // The user may have been deleted while the model was thinking: store NULL then.
        db_.execute(
            "INSERT INTO assistant_usage (created_at, user_id, provider, model, skill, "
            "  input_tokens, output_tokens, cost_usd, duration_ms, ok, skill_group, request_id, "
            "  stage) "
            "VALUES (to_timestamp($1::double precision / 1000.0), "
            "  (SELECT id FROM users WHERE id = $2::int), $3, $4, $5, $6::bigint, $7::bigint, "
            "  $8::numeric, $9::bigint, $10::boolean, $11, NULLIF($12, ''), $13)",
            {std::to_string(row.atEpochMs), std::to_string(row.userId), row.provider,
             row.model.substr(0, 100), row.skill.substr(0, 64),
             std::to_string(row.inputTokens < 0 ? 0 : row.inputTokens),
             std::to_string(row.outputTokens < 0 ? 0 : row.outputTokens), fixed9(row.costUsd),
             std::to_string(row.durationMs < 0 ? 0 : row.durationMs), row.ok ? "true" : "false",
             row.skillGroup.substr(0, 32), row.requestId.substr(0, 40),
             row.stage == "router" ? "router" : "pick"});
        return SvcResult<void>::ok();
    } catch (const std::exception& e) {
        Logger::error("assistant", "Assistant usage row not written", {{"error", std::string(e.what())}});
        return SvcResult<void>::err(ServiceError::internal("Could not record assistant usage"));
    }
}

SvcResult<AssistantUsageService::MonthTotals> AssistantUsageService::monthTotals(
    const std::string& month) {
    using R = SvcResult<MonthTotals>;
    static const std::regex re(R"(^\d{4}-\d{2}$)");
    if (!std::regex_match(month, re)) return R::err(ServiceError::badRequest("month must be YYYY-MM"));
    try {
        auto rows = db_.query(
            "SELECT COALESCE(user_id, 0) AS uid, SUM(cost_usd)::text AS cost "
            "FROM assistant_usage "
            "WHERE created_at >= ((($1 || '-01')::date)::timestamp AT TIME ZONE $2) "
            "  AND created_at < ((($1 || '-01')::date + INTERVAL '1 month') AT TIME ZONE $2) "
            "GROUP BY 1",
            {month, timezone_});
        MonthTotals out;
        for (const auto& r : rows) {
            double c = toDouble(r.get("cost"));
            out.totalUsd += c;
            if (int uid = r.getInt("uid"); uid != 0) out.users[uid] = c;
        }
        return R::ok(std::move(out));
    } catch (const std::exception& e) {
        Logger::error("assistant", "Assistant usage month totals failed", {{"error", std::string(e.what())}});
        return R::err(ServiceError::internal("Could not read assistant usage"));
    }
}

SvcResult<AssistantUsageService::RequestCounts> AssistantUsageService::requestCounts() {
    using R = SvcResult<RequestCounts>;
    try {
        auto row = db_.queryOne(
            "SELECT COALESCE(SUM(requests) FILTER (WHERE created_at >= "
            "         (date_trunc('day', NOW() AT TIME ZONE $1) AT TIME ZONE $1)), 0)::bigint AS today, "
            "       COALESCE(SUM(requests), 0)::bigint AS month "
            "FROM assistant_usage "
            "WHERE stage = 'pick' "
            "  AND created_at >= (date_trunc('month', NOW() AT TIME ZONE $1) AT TIME ZONE $1)",
            {timezone_});
        RequestCounts out;
        if (row) {
            out.today = toLong(row->get("today"));
            out.month = toLong(row->get("month"));
        }
        return R::ok(out);
    } catch (const std::exception& e) {
        Logger::error("assistant", "Assistant usage request counts failed", {{"error", std::string(e.what())}});
        return R::err(ServiceError::internal("Could not read assistant usage"));
    }
}

SvcResult<JsonValue> AssistantUsageService::summary(const std::string& range) {
    using R = SvcResult<JsonValue>;
    int days = 0, months = 0;
    if (!parseRange(range, days, months)) {
        return R::err(ServiceError::badRequest("range must be 7d, 30d, 3m or 12m"));
    }
    try {
        // First day of the range (inclusive) and today, in the server's local days.
        auto bounds = db_.queryOne(
            "SELECT to_char(d0, 'YYYY-MM-DD') AS d0, to_char(d1, 'YYYY-MM-DD') AS d1 FROM ("
            "  SELECT (NOW() AT TIME ZONE $1)::date AS d1,"
            "         CASE WHEN $2::int > 0"
            "              THEN (NOW() AT TIME ZONE $1)::date - ($2::int - 1)"
            "              ELSE ((NOW() AT TIME ZONE $1)::date"
            "                    - make_interval(months => $3::int))::date + 1 END AS d0"
            ") b",
            {timezone_, std::to_string(days), std::to_string(months)});
        if (!bounds) return R::err(ServiceError::internal("Could not read assistant usage"));
        const std::string from = bounds->get("d0");
        const std::string to = bounds->get("d1");
        // Rows from local midnight of the first day on.
        const std::string since = "(($2::date)::timestamp AT TIME ZONE $1)";

        JsonValue dayRows = JsonValue::array();
        for (const auto& r : db_.query(
                 "WITH u AS (SELECT (created_at AT TIME ZONE $1)::date AS day, requests, "
                 "                  cost_usd, ok, stage = 'pick' AS turn "
                 "           FROM assistant_usage WHERE created_at >= " + since +
                 ") "
                 "SELECT to_char(g.day, 'YYYY-MM-DD') AS day, "
                 "       COALESCE(SUM(u.requests) FILTER (WHERE u.turn), 0)::bigint AS requests, "
                 "       COALESCE(SUM(u.cost_usd), 0)::text AS cost, "
                 "       COALESCE(SUM(u.requests) FILTER (WHERE u.turn AND NOT u.ok), 0)::bigint "
                 "         AS failures "
                 "FROM generate_series($2::date, $3::date, INTERVAL '1 day') AS g(day) "
                 "LEFT JOIN u ON u.day = g.day::date "
                 "GROUP BY g.day ORDER BY g.day",
                 {timezone_, from, to})) {
            dayRows.push_back({{"day", r.get("day")},
                               {"requests", toLong(r.get("requests"))},
                               {"cost_usd", toDouble(r.get("cost"))},
                               {"failures", toLong(r.get("failures"))}});
        }

        JsonValue totals = {{"requests", 0}, {"cost_usd", 0.0}, {"failures", 0},
                            {"avg_duration_ms", 0}, {"input_tokens", 0}, {"output_tokens", 0}};
        if (auto t = db_.queryOne(
                "SELECT COALESCE(SUM(requests) FILTER (WHERE stage = 'pick'), 0)::bigint AS requests, "
                "       COALESCE(SUM(cost_usd), 0)::text AS cost, "
                "       COALESCE(SUM(requests) FILTER (WHERE stage = 'pick' AND NOT ok), 0)::bigint "
                "         AS failures, "
                "       COALESCE(SUM(duration_ms), 0)::bigint AS duration, "
                "       COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens, "
                "       COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens "
                "FROM assistant_usage WHERE created_at >= " + since,
                {timezone_, from})) {
            const long long requests = toLong(t->get("requests"));
            totals = {{"requests", requests},
                      {"cost_usd", toDouble(t->get("cost"))},
                      {"failures", toLong(t->get("failures"))},
                      {"avg_duration_ms", requests > 0 ? toLong(t->get("duration")) / requests : 0},
                      {"input_tokens", toLong(t->get("input_tokens"))},
                      {"output_tokens", toLong(t->get("output_tokens"))}};
        }

        JsonValue byModel = JsonValue::array();
        for (const auto& r : db_.query(
                 "SELECT provider, model, SUM(requests)::bigint AS requests, "
                 "       SUM(cost_usd)::text AS cost "
                 "FROM assistant_usage WHERE created_at >= " + since +
                 " GROUP BY provider, model ORDER BY SUM(cost_usd) DESC, SUM(requests) DESC, model",
                 {timezone_, from})) {
            byModel.push_back({{"provider", r.get("provider")}, {"model", r.get("model")},
                               {"requests", toLong(r.get("requests"))},
                               {"cost_usd", toDouble(r.get("cost"))}});
        }

        JsonValue bySkill = JsonValue::array();
        for (const auto& r : db_.query(
                 "SELECT skill, SUM(requests)::bigint AS requests, SUM(cost_usd)::text AS cost "
                 "FROM assistant_usage WHERE stage = 'pick' AND created_at >= " + since +
                 " GROUP BY skill ORDER BY SUM(requests) DESC, SUM(cost_usd) DESC, skill",
                 {timezone_, from})) {
            bySkill.push_back({{"skill", r.get("skill")},
                               {"requests", toLong(r.get("requests"))},
                               {"cost_usd", toDouble(r.get("cost"))}});
        }

        JsonValue byUser = JsonValue::array();
        for (const auto& r : db_.query(
                 "SELECT a.user_id, u.username, "
                 "       COALESCE(SUM(a.requests) FILTER (WHERE a.stage = 'pick'), 0)::bigint "
                 "         AS requests, "
                 "       SUM(a.cost_usd)::text AS cost "
                 "FROM assistant_usage a LEFT JOIN users u ON u.id = a.user_id "
                 "WHERE a.created_at >= " + since +
                 " GROUP BY a.user_id, u.username "
                 "ORDER BY SUM(a.cost_usd) DESC, 3 DESC, a.user_id",
                 {timezone_, from})) {
            JsonValue entry = {{"user_id", nullptr}, {"username", nullptr},
                               {"requests", toLong(r.get("requests"))},
                               {"cost_usd", toDouble(r.get("cost"))}};
            if (!r.isNull("user_id")) entry["user_id"] = r.getInt("user_id");
            if (!r.isNull("username")) entry["username"] = r.get("username");
            byUser.push_back(std::move(entry));
        }

        // Per task group and model: which model size each kind of task needs (thumbs and
        // failures next to time and cost).
        JsonValue byGroup = JsonValue::array();
        for (const auto& r : db_.query(
                 "SELECT CASE WHEN stage = 'router' THEN '' ELSE skill_group END AS grp, stage, "
                 "       provider, model, SUM(requests)::bigint AS requests, "
                 "       COALESCE(SUM(requests) FILTER (WHERE NOT ok), 0)::bigint AS failures, "
                 "       SUM(duration_ms)::bigint AS duration, SUM(cost_usd)::text AS cost, "
                 "       COALESCE(SUM(requests) FILTER (WHERE rating = 1), 0)::bigint AS good, "
                 "       COALESCE(SUM(requests) FILTER (WHERE rating = -1), 0)::bigint AS bad "
                 "FROM assistant_usage WHERE created_at >= " + since +
                 " GROUP BY 1, stage, provider, model "
                 "ORDER BY stage = 'router' DESC, 1, SUM(requests) DESC, model",
                 {timezone_, from})) {
            const long long requests = toLong(r.get("requests"));
            byGroup.push_back({{"group", r.get("grp")},
                               {"stage", r.get("stage")},
                               {"provider", r.get("provider")},
                               {"model", r.get("model")},
                               {"requests", requests},
                               {"failures", toLong(r.get("failures"))},
                               {"avg_duration_ms",
                                requests > 0 ? toLong(r.get("duration")) / requests : 0},
                               {"cost_usd", toDouble(r.get("cost"))},
                               {"good", toLong(r.get("good"))},
                               {"bad", toLong(r.get("bad"))}});
        }

        return R::ok(JsonValue{{"range", range}, {"from", from}, {"to", to},
                               {"timezone", timezone_}, {"days", std::move(dayRows)},
                               {"totals", std::move(totals)}, {"by_model", std::move(byModel)},
                               {"by_skill", std::move(bySkill)}, {"by_user", std::move(byUser)},
                               {"by_group", std::move(byGroup)}});
    } catch (const std::exception& e) {
        Logger::error("assistant", "Assistant usage summary failed", {{"error", std::string(e.what())}});
        return R::err(ServiceError::internal("Could not read assistant usage"));
    }
}

SvcResult<void> AssistantUsageService::rate(int userId, const std::string& requestId, int rating) {
    if (requestId.empty() || requestId.size() > 40) {
        return SvcResult<void>::err(ServiceError::badRequest("request_id is invalid"));
    }
    if (rating != 1 && rating != -1 && rating != 0) {
        return SvcResult<void>::err(ServiceError::badRequest("rating must be 1, -1 or 0"));
    }
    try {
        auto rows = db_.query(
            "UPDATE assistant_usage SET rating = NULLIF($3::smallint, 0) "
            "WHERE request_id = $1 AND user_id = $2::int AND stage = 'pick' RETURNING id",
            {requestId, std::to_string(userId), std::to_string(rating)});
        if (rows.empty()) {
            return SvcResult<void>::err(ServiceError::notFound("No such assistant reply"));
        }
        return SvcResult<void>::ok();
    } catch (const std::exception& e) {
        Logger::error("assistant", "Assistant feedback not saved", {{"error", std::string(e.what())}});
        return SvcResult<void>::err(ServiceError::internal("Could not save the feedback"));
    }
}

SvcResult<int> AssistantUsageService::rollUp(int olderThanDays) {
    try {
        // One statement, so a failure leaves every row as it was.
        auto rows = db_.query(
            "WITH old AS ("
            "  DELETE FROM assistant_usage"
            "  WHERE NOT rolled_up AND created_at < NOW() - make_interval(days => $2::int)"
            "  RETURNING created_at, provider, model, skill, input_tokens, output_tokens,"
            "            cost_usd, duration_ms, ok, requests, skill_group, rating, stage"
            "), ins AS ("
            "  INSERT INTO assistant_usage (created_at, user_id, provider, model, skill,"
            "    input_tokens, output_tokens, cost_usd, duration_ms, ok, requests, rolled_up,"
            "    skill_group, rating, stage)"
            "  SELECT (date_trunc('day', created_at AT TIME ZONE $1)) AT TIME ZONE $1, NULL,"
            "         provider, model, skill, SUM(input_tokens), SUM(output_tokens),"
            "         SUM(cost_usd), SUM(duration_ms), ok, SUM(requests), TRUE,"
            "         skill_group, rating, stage"
            "  FROM old"
            "  GROUP BY date_trunc('day', created_at AT TIME ZONE $1), provider, model, skill, ok,"
            "           skill_group, rating, stage"
            "  RETURNING 1"
            ") SELECT count(*)::int AS n FROM ins",
            {timezone_, std::to_string(olderThanDays)});
        int n = rows.empty() ? 0 : rows[0].getInt("n");
        if (n > 0) Logger::info("assistant", "Assistant usage rolled up", {{"rows", n}});
        return SvcResult<int>::ok(n);
    } catch (const std::exception& e) {
        Logger::error("assistant", "Assistant usage roll-up failed", {{"error", std::string(e.what())}});
        return SvcResult<int>::err(ServiceError::internal("Could not roll up assistant usage"));
    }
}

void AssistantUsageService::schedule(SchedulerService& scheduler) {
    scheduler.registerHandler(kJobType, [this, &scheduler](const JsonValue&) -> Result<void> {
        // Queue the next run first so the daily chain survives a failed roll-up.
        auto next = scheduler.enqueueIn(kJobType, JsonValue::object(), kRollUpIntervalSeconds,
                                        1, kJobType);
        if (!next.isOk()) {
            Logger::warn("assistant", "Assistant usage roll-up not re-queued", {{"error", next.error()}});
        }
        (void)rollUp();
        // Always done: a retry would clash with the next run's dedupe key; tomorrow retries.
        return Result<void>::ok();
    });
    auto first = scheduler.enqueueIn(kJobType, JsonValue::object(), 300, 1, kJobType);
    if (!first.isOk()) {
        Logger::warn("assistant", "Assistant usage roll-up not scheduled", {{"error", first.error()}});
    }
}

} // namespace forge
