#include "SessionRevocations.h"
#include "../db/Database.h"
#include "../util/Logger.h"

#include <algorithm>
#include <chrono>

namespace forge {

namespace {

int64_t nowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

constexpr const char* kUser = "user";
constexpr const char* kFamily = "family";

} // namespace

SessionRevocations::SessionRevocations(Database& db, int userKeepSeconds, int familyKeepSeconds)
    : db_(db), userKeepSeconds_(userKeepSeconds), familyKeepSeconds_(familyKeepSeconds) {}

int SessionRevocations::load() {
    try {
        pruneStored();
        auto rows = db_.query(
            "SELECT kind, subject, revoked_at_ms, "
            "       (EXTRACT(EPOCH FROM expires_at) * 1000)::bigint AS until_ms "
            "FROM session_revocations WHERE expires_at > NOW()",
            {});
        std::lock_guard<std::mutex> lock(mutex_);
        int loaded = 0;
        for (const auto& row : rows) {
            Entry e{row.getInt64("revoked_at_ms"), row.getInt64("until_ms")};
            const std::string kind = row.get("kind");
            const std::string subject = row.get("subject");
            if (kind == kUser) {
                try {
                    users_[std::stoi(subject)] = e;
                } catch (...) {
                    continue;
                }
            } else if (kind == kFamily) {
                families_[subject] = e;
            } else {
                continue;
            }
            ++loaded;
        }
        if (loaded > 0) {
            Logger::info("auth", "Sign-out records loaded", {{"count", loaded}});
        }
        return loaded;
    } catch (const std::exception& e) {
        Logger::warn("auth", "Sign-out records not loaded", {{"error", std::string(e.what())}});
        return 0;
    }
}

void SessionRevocations::signOutUser(int userId, int64_t atMs) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto& e = users_[userId];
        e.atMs = std::max(e.atMs, atMs);
        e.untilMs = std::max(e.untilMs, atMs + int64_t{userKeepSeconds_} * 1000);
        pruneMemory(atMs);
    }
    persist(kUser, std::to_string(userId), atMs, userKeepSeconds_);
}

void SessionRevocations::revokeFamily(const std::string& familyId, int64_t atMs) {
    if (familyId.empty()) return;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto& e = families_[familyId];
        e.atMs = std::max(e.atMs, atMs);
        e.untilMs = std::max(e.untilMs, atMs + int64_t{familyKeepSeconds_} * 1000);
        pruneMemory(atMs);
    }
    persist(kFamily, familyId, atMs, familyKeepSeconds_);
}

bool SessionRevocations::userSignedOut(int userId, int64_t issuedAtMs) const {
    std::lock_guard<std::mutex> lock(mutex_);
    if (users_.empty()) return false;
    for (int key : {0, userId}) {
        auto it = users_.find(key);
        if (it != users_.end() && issuedAtMs <= it->second.atMs) return true;
    }
    return false;
}

bool SessionRevocations::familyRevoked(const std::string& familyId) const {
    if (familyId.empty()) return false;
    std::lock_guard<std::mutex> lock(mutex_);
    auto it = families_.find(familyId);
    return it != families_.end() && it->second.untilMs > nowMs();
}

int64_t SessionRevocations::issueMillis(int userId, int64_t ms) const {
    std::lock_guard<std::mutex> lock(mutex_);
    for (int key : {userId, 0}) {
        auto it = users_.find(key);
        if (it != users_.end() && ms <= it->second.atMs) ms = it->second.atMs + 1;
    }
    return ms;
}

int SessionRevocations::pruneStored() {
    try {
        return db_.execute("DELETE FROM session_revocations WHERE expires_at <= NOW()", {});
    } catch (const std::exception& e) {
        Logger::warn("auth", "Sign-out records not pruned", {{"error", std::string(e.what())}});
        return 0;
    }
}

void SessionRevocations::persist(const char* kind, const std::string& subject, int64_t atMs,
                                 int keepSeconds) {
    // Memory already refuses the tokens; a failed write only means a restart forgets it.
    try {
        db_.execute(
            "INSERT INTO session_revocations (kind, subject, revoked_at_ms, expires_at) "
            "VALUES ($1, $2, $3::bigint, "
            "        to_timestamp($3::bigint / 1000.0) + ($4::int * INTERVAL '1 second')) "
            "ON CONFLICT (kind, subject) DO UPDATE SET "
            "  revoked_at_ms = GREATEST(session_revocations.revoked_at_ms, EXCLUDED.revoked_at_ms), "
            "  expires_at = GREATEST(session_revocations.expires_at, EXCLUDED.expires_at)",
            {kind, subject, std::to_string(atMs), std::to_string(keepSeconds)});
    } catch (const std::exception& e) {
        Logger::warn("auth", "Sign-out record not saved; a restart would forget it",
                     {{"kind", kind}, {"error", std::string(e.what())}});
    }
}

void SessionRevocations::pruneMemory(int64_t now) {
    for (auto it = users_.begin(); it != users_.end();) {
        it = it->second.untilMs <= now ? users_.erase(it) : std::next(it);
    }
    for (auto it = families_.begin(); it != families_.end();) {
        it = it->second.untilMs <= now ? families_.erase(it) : std::next(it);
    }
}

} // namespace forge
