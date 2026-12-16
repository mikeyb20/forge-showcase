#include "SecurityAlertService.h"

#include "NotificationService.h"
#include "SchedulerService.h"
#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Logger.h"

#include <algorithm>
#include <ctime>
#include <map>

namespace forge {

namespace {

std::string utcText(int64_t epoch) {
    std::time_t t = static_cast<std::time_t>(epoch);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M UTC", &tm);
    return buf;
}

void dropOlderThan(std::deque<LoginEvent>& q, int64_t cutoff) {
    while (!q.empty() && q.front().at < cutoff) q.pop_front();
}

}  // namespace

LoginBurst decideLoginBurst(int64_t now, const std::deque<LoginEvent>& failures,
                            int64_t lastBurstAlertAt) {
    LoginBurst b;
    std::map<std::string, int> perIp;
    for (const auto& e : failures) {
        if (e.at <= now - SecurityAlertService::kBurstWindowSeconds || e.at > now) continue;
        ++b.failures;
        ++perIp[e.ip];
    }
    b.addresses = static_cast<int>(perIp.size());
    for (const auto& [ip, n] : perIp) {
        if (n > b.topCount) {
            b.topCount = n;
            b.topIp = ip;
        }
    }
    const bool cooled = lastBurstAlertAt == 0 ||
                        now - lastBurstAlertAt >= SecurityAlertService::kBurstCooldownSeconds;
    b.alert = b.failures >= SecurityAlertService::kBurstThreshold && cooled;
    return b;
}

bool shouldAlertSignIn(SecurityAlertState& state, int userId, const std::string& ip, int64_t at) {
    if (ip.empty()) return true;
    auto& ips = state.knownIps[userId];
    auto it = ips.find(ip);
    const bool familiar =
        it != ips.end() && at - it->second < SecurityAlertService::kKnownIpSeconds;
    if (it == ips.end() || at > it->second) ips[ip] = at;
    return !familiar;
}

void pruneKnownIps(SecurityAlertState& state, int64_t now) {
    for (auto user = state.knownIps.begin(); user != state.knownIps.end();) {
        auto& ips = user->second;
        for (auto it = ips.begin(); it != ips.end();) {
            if (now - it->second >= SecurityAlertService::kKnownIpSeconds) it = ips.erase(it);
            else ++it;
        }
        if (ips.empty()) user = state.knownIps.erase(user);
        else ++user;
    }
}

NewSignIns diffAdminFamilies(const std::vector<AdminFamily>& current,
                             const SecurityAlertState& state) {
    NewSignIns out;
    out.next.since = state.since;
    out.next.lastBurstAlertAt = state.lastBurstAlertAt;
    out.next.knownIps = state.knownIps;
    for (const auto& f : current) {
        out.next.seenFamilies.insert(f.familyId);
        if (state.seenFamilies.count(f.familyId)) continue;
        if (f.startedAt >= state.since) out.report.push_back(f);
    }
    std::sort(out.report.begin(), out.report.end(),
              [](const AdminFamily& a, const AdminFamily& b) { return a.startedAt < b.startedAt; });
    return out;
}

SecurityAlertService::SecurityAlertService(Database& db, NotificationService& notifications,
                                           std::string timeZone)
    : db_(db), notifications_(notifications), timeZone_(std::move(timeZone)) {}

std::string SecurityAlertService::localTimeText(int64_t epoch) {
    // Postgres knows the zone rules (as EventService and the briefs import use it); the
    // exact match on pg_timezone_names keeps a typo from failing the query.
    try {
        auto row = db_.queryOne(
            "SELECT to_char(to_timestamp($1::bigint) AT TIME ZONE n.name, 'YYYY-MM-DD HH24:MI') "
            "AS t, "
            "n.abbrev AS abbrev FROM pg_timezone_names n WHERE n.name = $2",
            {std::to_string(epoch), timeZone_});
        if (row) return row->get("t") + " " + row->get("abbrev");
    } catch (const std::exception& e) {
        Logger::warn("auth", "Security alert: local time lookup failed",
                     {{"error", std::string(e.what())}});
    }
    return utcText(epoch);
}

void SecurityAlertService::recordLoginFailure(const std::string& ip, int64_t now) {
    std::lock_guard<std::mutex> lock(mu_);
    failures_.push_back({now, ip});
    if (failures_.size() > kMaxEvents) failures_.pop_front();
}

void SecurityAlertService::recordLoginSuccess(const std::string& ip, int64_t now) {
    std::lock_guard<std::mutex> lock(mu_);
    successes_.push_back({now, ip});
    if (successes_.size() > kMaxEvents) successes_.pop_front();
}

std::string SecurityAlertService::ipNear(int64_t at) {
    // Caller holds mu_.
    std::string best;
    int64_t bestGap = kSuccessMatchSeconds + 1;
    for (const auto& e : successes_) {
        int64_t gap = e.at > at ? e.at - at : at - e.at;
        if (gap < bestGap) {
            bestGap = gap;
            best = e.ip;
        }
    }
    return best;
}

SecurityAlertState SecurityAlertService::loadState() {
    auto row = db_.queryOne("SELECT value FROM runtime_config WHERE key = $1", {kStateKey});
    if (!row) return {};
    try {
        auto j = Json::parse(row->get("value"));
        SecurityAlertState st;
        st.since = j.value("since", static_cast<int64_t>(0));
        st.lastBurstAlertAt = j.value("last_burst_alert_at", static_cast<int64_t>(0));
        if (auto it = j.find("seen_families"); it != j.end() && it->is_array()) {
            for (const auto& v : *it) {
                if (v.is_string()) st.seenFamilies.insert(v.get<std::string>());
            }
        }
        // T7: {"<user id>": {"<ip>": last_seen_epoch}}; anything malformed is skipped.
        if (auto it = j.find("known_ips"); it != j.end() && it->is_object()) {
            for (auto user = it->begin(); user != it->end(); ++user) {
                if (!user.value().is_object()) continue;
                int userId = 0;
                try {
                    userId = std::stoi(user.key());
                } catch (...) {
                    continue;
                }
                for (auto ip = user.value().begin(); ip != user.value().end(); ++ip) {
                    if (ip.value().is_number_integer()) {
                        st.knownIps[userId][ip.key()] = ip.value().get<int64_t>();
                    }
                }
            }
        }
        return st;
    } catch (const std::exception&) {
        Logger::warn("auth", "Security alert state unreadable; starting fresh", {});
        return {};
    }
}

void SecurityAlertService::saveState(const SecurityAlertState& state) {
    JsonValue j = JsonValue::object();
    j["since"] = state.since;
    j["last_burst_alert_at"] = state.lastBurstAlertAt;
    JsonValue seen = JsonValue::array();
    for (const auto& id : state.seenFamilies) seen.push_back(id);
    j["seen_families"] = seen;
    JsonValue known = JsonValue::object();
    for (const auto& [userId, ips] : state.knownIps) {
        JsonValue m = JsonValue::object();
        for (const auto& [ip, at] : ips) m[ip] = at;
        known[std::to_string(userId)] = m;
    }
    j["known_ips"] = known;
    db_.execute(
        "INSERT INTO runtime_config (key, value, updated_at) VALUES ($1, $2, NOW()) "
        "ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), updated_by = NULL",
        {kStateKey, Json::serialize(j)});
}

void SecurityAlertService::notifyAdmins(const std::string& title, const std::string& body) {
    auto admins = db_.query("SELECT id FROM users WHERE role = 'admin' ORDER BY id", {});
    for (const auto& row : admins) {
        notifications_.createScheduled(row.getInt("id"), kNotificationType, title, body,
                                       kTargetUrl);
    }
    Logger::warn("auth", "Security alert sent",
                 {{"title", title}, {"admins", static_cast<int>(admins.size())}});
}

void SecurityAlertService::runCheck(int64_t now) {
    SecurityAlertState state = loadState();
    const SecurityAlertState before = state;
    if (state.since == 0) state.since = now;  // first run: existing sessions are not news

    // 1. Failed-login burst (memory only).
    LoginBurst burst;
    {
        std::lock_guard<std::mutex> lock(mu_);
        dropOlderThan(failures_, now - kBurstWindowSeconds);
        burst = decideLoginBurst(now, failures_, state.lastBurstAlertAt);
    }
    if (burst.alert) {
        notifyAdmins("Forge: many failed logins",
                     std::to_string(burst.failures) + " failed logins in the last " +
                         std::to_string(kBurstWindowSeconds / 60) + " min from " +
                         std::to_string(burst.addresses) + " address(es); most from " +
                         burst.topIp + " (" + std::to_string(burst.topCount) + ").");
        state.lastBurstAlertAt = now;
    }

    // 2. New sign-ins to admin accounts. Parameterless: no user input reaches it.
    auto rows = db_.query(
        "SELECT s.family_id::text AS family_id, u.username AS username, u.id AS user_id, "
        "FLOOR(EXTRACT(EPOCH FROM MIN(s.created_at)))::bigint AS started_at "
        "FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE u.role = 'admin' AND s.expires_at > NOW() "
        "GROUP BY s.family_id, u.username, u.id",
        {});
    std::vector<AdminFamily> current;
    current.reserve(rows.size());
    for (const auto& r : rows) {
        current.push_back({r.get("family_id"), r.get("username"), r.getInt64("started_at"),
                           r.getInt("user_id")});
    }
    NewSignIns diff = diffAdminFamilies(current, state);
    diff.next.lastBurstAlertAt = state.lastBurstAlertAt;
    pruneKnownIps(diff.next, now);
    for (const auto& f : diff.report) {
        std::string ip;
        {
            std::lock_guard<std::mutex> lock(mu_);
            dropOlderThan(successes_, now - kBurstWindowSeconds);
            ip = ipNear(f.startedAt);
        }
        // T7: a sign-in from an address this admin used in the last 30 days is not news.
        if (!shouldAlertSignIn(diff.next, f.userId, ip, f.startedAt)) continue;
        notifyAdmins("Forge: new admin sign-in",
                     f.username + " signed in at " + localTimeText(f.startedAt) +
                         (ip.empty() ? "" : " from " + ip) +
                         ". Not you? Turn public Forge off with the kill switch (docs/incident.md).");
    }
    if (!(diff.next == before)) saveState(diff.next);
}

void SecurityAlertService::schedule(SchedulerService& scheduler) {
    scheduler.registerHandler(
        kJobType, [this, &scheduler](const JsonValue&) -> Result<void> {
            auto next = scheduler.enqueueIn(kJobType, JsonValue::object(),
                                            kCheckIntervalSeconds, 1, kJobType);
            if (!next.isOk()) {
                Logger::warn("auth", "Security alert check not re-queued",
                             {{"error", next.error()}});
            }
            try {
                runCheck(static_cast<int64_t>(std::time(nullptr)));
            } catch (const std::exception& e) {
                Logger::warn("auth", "Security alert check failed",
                             {{"error", std::string(e.what())}});
            }
            // Always done, same reason as BackupAlertService::schedule.
            return Result<void>::ok();
        });
    auto first = scheduler.enqueueIn(kJobType, JsonValue::object(), 60, 1, kJobType);
    if (!first.isOk()) {
        Logger::warn("auth", "Security alert check not scheduled", {{"error", first.error()}});
    }
}

} // namespace forge
