#pragma once

#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>

namespace forge {

class Database;

// What makes an access token stop working before it expires (audit S-10, fix round 4).
//
// Two kinds, both kept in memory for the hot path and written to the
// session_revocations table (migration 039) so a restart doesn't forget them:
//  - user:   "sign out everywhere" (or a new password) for one user, 0 = every user.
//            Tokens issued at or before that time are refused.
//  - family: one login (a refresh-token family) signed out (E5). Access tokens that
//            carry that family id ("fid") are refused.
// Each entry lives as long as the longest token it can still refuse, then is pruned
// (memory on every write, the table at start and by the daily session cleanup).
// Safe from any thread.
class SessionRevocations {
public:
    // userKeepSeconds: longest life of a token checked against user entries (the
    // 12-hour games pass); familyKeepSeconds: the access token life.
    SessionRevocations(Database& db, int userKeepSeconds, int familyKeepSeconds);

    // Read unexpired rows into memory and delete expired ones. Returns rows loaded.
    // A missing table or a database error is logged and leaves memory empty.
    int load();

    void signOutUser(int userId, int64_t atMs);
    void revokeFamily(const std::string& familyId, int64_t atMs);

    // True when a token for userId issued at issuedAtMs is refused (own or "every user").
    bool userSignedOut(int userId, int64_t issuedAtMs) const;
    bool familyRevoked(const std::string& familyId) const;

    // nowMs, stepped past any sign-out time of userId (or every user) it equals or
    // precedes, so a token made in the same millisecond as a sign-out still counts as newer.
    int64_t issueMillis(int userId, int64_t nowMs) const;

    // Delete expired rows from the table. Returns rows deleted.
    int pruneStored();

private:
    struct Entry {
        int64_t atMs = 0;       // revoke time
        int64_t untilMs = 0;    // forget after
    };
    void persist(const char* kind, const std::string& subject, int64_t atMs, int keepSeconds);
    void pruneMemory(int64_t nowMs);  // mutex_ held

    Database& db_;
    int userKeepSeconds_;
    int familyKeepSeconds_;
    mutable std::mutex mutex_;
    std::unordered_map<int, Entry> users_;
    std::unordered_map<std::string, Entry> families_;
};

} // namespace forge
