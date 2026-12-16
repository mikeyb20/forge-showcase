#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"

#include <cstddef>
#include <string>
#include <vector>

namespace forge {

// The caller behind a valid, unrevoked API token (filled into RequestContext
// by the auth middleware).
struct ApiTokenIdentity {
    int tokenId = 0;
    int userId = 0;
    std::string userRole;
    std::string name;
    std::vector<std::string> scopes;
};

// API tokens with scopes (Forge Hub F-08, D-04, D-17, D-20, migration 023).
// Secrets are "forge_pat_" + 32 random bytes in URL-safe base64. Only the
// SHA-256 hex of a secret is stored; create() returns the secret once.
// Secrets are never logged: logs carry the token id and prefix only (NF-02).
class ApiTokenService {
public:
    explicit ApiTokenService(Database& db);

    static constexpr const char* SECRET_PREFIX = "forge_pat_";
    static constexpr std::size_t SECRET_RANDOM_BYTES = 32;
    static constexpr std::size_t PREFIX_LENGTH = 16;  // shown in the list and logs
    // A token's name becomes a note source "token:{name}" (notes.source is
    // VARCHAR(64)), so names are held to 64 - 6 characters.
    static constexpr std::size_t MAX_NAME = 58;
    // Audit A-22: every new token expires; the creator picks 1-365 days.
    static constexpr int DEFAULT_EXPIRY_DAYS = 90;
    static constexpr int MAX_EXPIRY_DAYS = 365;

    // Phase 1 scopes (03-technical.md, Interfaces).
    static constexpr const char* SCOPE_NOTES_READ = "notes:read";
    static constexpr const char* SCOPE_INBOX_WRITE = "inbox:write";
    static const std::vector<std::string>& knownScopes();

    // True when the bearer value is an API token, not a JWT.
    static bool looksLikeApiToken(const std::string& bearer);
    // "forge_pat_" + the first characters of the random part; safe to log.
    static std::string prefixOf(const std::string& secret);

    // POST /api/v1/tokens {name, scopes}: 201 {token: {...}, secret}. The
    // only place the secret ever appears.
    SvcResult<JsonValue> create(int userId, const JsonValue& body);
    // GET /api/v1/tokens: own tokens, newest first, no secrets; cursor = last id.
    SvcResult<JsonValue> list(int userId, const std::string& cursor, int limit);
    // DELETE /api/v1/tokens/:id: sets revoked_at. Another user's token: not found.
    SvcResult<void> revoke(int userId, int tokenId);

    // Lookup by hash: unknown or revoked = unauthorized. One indexed query;
    // last_used_at is written only when it is over a minute old.
    SvcResult<ApiTokenIdentity> authenticate(const std::string& secret);

private:
    static JsonValue rowToJson(const Row& row);

    Database& db_;
};

} // namespace forge
