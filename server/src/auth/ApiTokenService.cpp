#include "ApiTokenService.h"
#include "../db/SqlTime.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"

#include <algorithm>
#include <cctype>

namespace forge {

namespace {

const char* const kTokenColumns =
    "id, name, token_prefix, array_to_json(scopes)::text AS scopes_json, "
    "created_at, last_used_at, revoked_at, expires_at";

std::string trimSpace(const std::string& s) {
    auto isSpace = [](unsigned char c) { return std::isspace(c) != 0; };
    std::size_t b = 0, e = s.size();
    while (b < e && isSpace(static_cast<unsigned char>(s[b]))) b++;
    while (e > b && isSpace(static_cast<unsigned char>(s[e - 1]))) e--;
    return s.substr(b, e - b);
}

// Characters, not bytes, as Postgres VARCHAR counts them (UTF-8 input).
std::size_t utf8Length(const std::string& s) {
    return static_cast<std::size_t>(std::count_if(s.begin(), s.end(), [](char c) {
        return (static_cast<unsigned char>(c) & 0xC0) != 0x80;
    }));
}

std::vector<std::string> parseScopes(const std::string& json) {
    std::vector<std::string> out;
    try {
        auto arr = Json::parse(json);
        if (!arr.is_array()) return out;
        for (const auto& s : arr) {
            if (s.is_string()) out.push_back(s.get<std::string>());
        }
    } catch (const std::exception&) {
    }
    return out;
}

bool isDigits(const std::string& s, std::size_t maxLen) {
    return !s.empty() && s.size() <= maxLen &&
           s.find_first_not_of("0123456789") == std::string::npos;
}

} // namespace

ApiTokenService::ApiTokenService(Database& db) : db_(db) {}

const std::vector<std::string>& ApiTokenService::knownScopes() {
    static const std::vector<std::string> scopes = {SCOPE_NOTES_READ, SCOPE_INBOX_WRITE};
    return scopes;
}

bool ApiTokenService::looksLikeApiToken(const std::string& bearer) {
    return bearer.rfind(SECRET_PREFIX, 0) == 0;
}

std::string ApiTokenService::prefixOf(const std::string& secret) {
    return secret.substr(0, std::min(secret.size(), PREFIX_LENGTH));
}

JsonValue ApiTokenService::rowToJson(const Row& row) {
    JsonValue j;
    j["id"] = row.getInt("id");
    j["name"] = row.get("name");
    j["token_prefix"] = row.get("token_prefix");
    j["scopes"] = parseScopes(row.get("scopes_json"));
    j["created_at"] = pgToIso(row.get("created_at"));
    j["last_used_at"] = pgToIsoJson(row, "last_used_at");
    j["revoked_at"] = pgToIsoJson(row, "revoked_at");
    j["expires_at"] = pgToIsoJson(row, "expires_at");
    return j;
}

SvcResult<JsonValue> ApiTokenService::create(int userId, const JsonValue& body) {
    using R = SvcResult<JsonValue>;
    if (!body.is_object() || !body.contains("name") || !body["name"].is_string()) {
        return R::err(ServiceError::badRequest("Missing 'name' field"));
    }
    const std::string name = trimSpace(body["name"].get<std::string>());
    if (name.empty() || utf8Length(name) > MAX_NAME) {
        return R::err(ServiceError::badRequest("Name must be 1-58 characters"));
    }
    if (!body.contains("scopes") || !body["scopes"].is_array() || body["scopes"].empty()) {
        return R::err(ServiceError::badRequest("scopes must be a non-empty list"));
    }
    std::vector<std::string> scopes;
    for (const auto& s : body["scopes"]) {
        const auto& known = knownScopes();
        if (!s.is_string() ||
            std::find(known.begin(), known.end(), s.get<std::string>()) == known.end()) {
            return R::err(ServiceError::badRequest("Unknown scope; allowed: notes:read, inbox:write"));
        }
        std::string scope = s.get<std::string>();
        if (std::find(scopes.begin(), scopes.end(), scope) == scopes.end()) {
            scopes.push_back(std::move(scope));
        }
    }
    int expiresInDays = DEFAULT_EXPIRY_DAYS;
    if (body.contains("expires_in_days")) {
        const auto& e = body["expires_in_days"];
        if (!e.is_number_integer() || e.get<int64_t>() < 1 || e.get<int64_t>() > MAX_EXPIRY_DAYS) {
            return R::err(ServiceError::badRequest("expires_in_days must be a whole number from 1 to 365"));
        }
        expiresInDays = static_cast<int>(e.get<int64_t>());
    }
    std::string scopeList;
    for (const auto& s : scopes) {
        if (!scopeList.empty()) scopeList += ',';
        scopeList += s;
    }

    const std::string secret =
        std::string(SECRET_PREFIX) + Crypto::base64urlEncode(Crypto::randomBytes(SECRET_RANDOM_BYTES));
    const std::string prefix = prefixOf(secret);

    auto row = db_.queryOne(
        "INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes, expires_at) "
        "VALUES ($1, $2, $3, $4, string_to_array($5, ','), NOW() + make_interval(days => $6::int)) "
        "ON CONFLICT (user_id, name) DO NOTHING "
        "RETURNING " + std::string(kTokenColumns),
        {std::to_string(userId), name, Crypto::sha256Hex(secret), prefix, scopeList,
         std::to_string(expiresInDays)});
    if (!row) {
        return R::err(ServiceError::conflict("You already have a token with that name"));
    }

    Logger::info("tokens", "API token created",
                 {{"user_id", userId}, {"token_id", row->getInt("id")}, {"prefix", prefix}});
    JsonValue result;
    result["token"] = rowToJson(*row);
    result["secret"] = secret;
    return R::ok(std::move(result));
}

SvcResult<JsonValue> ApiTokenService::list(int userId, const std::string& cursor, int limit) {
    std::string sql = "SELECT " + std::string(kTokenColumns) + " FROM api_tokens WHERE user_id = $1";
    std::vector<std::string> params = {std::to_string(userId)};
    if (!cursor.empty()) {
        if (!isDigits(cursor, 9)) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
        }
        sql += " AND id < $2";
        params.push_back(cursor);
    }
    sql += " ORDER BY id DESC LIMIT $" + std::to_string(params.size() + 1);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);
    const bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue tokens = JsonValue::array();
    for (const auto& row : rows) tokens.push_back(rowToJson(row));
    JsonValue result;
    result["tokens"] = std::move(tokens);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) result["next_cursor"] = std::to_string(rows.back().getInt("id"));
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<void> ApiTokenService::revoke(int userId, int tokenId) {
    // Revoking twice is fine; the first revoked_at is kept.
    auto row = db_.queryOne(
        "UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, NOW()) "
        "WHERE id = $1 AND user_id = $2 RETURNING token_prefix",
        {std::to_string(tokenId), std::to_string(userId)});
    if (!row) return SvcResult<void>::err(ServiceError::notFound("Token not found"));
    Logger::info("tokens", "API token revoked",
                 {{"user_id", userId}, {"token_id", tokenId}, {"prefix", row->get("token_prefix")}});
    return SvcResult<void>::ok();
}

SvcResult<ApiTokenIdentity> ApiTokenService::authenticate(const std::string& secret) {
    using R = SvcResult<ApiTokenIdentity>;
    if (!looksLikeApiToken(secret)) return R::err(ServiceError::unauthorized("Invalid API token"));

    const std::string hash = Crypto::sha256Hex(secret);
    auto row = db_.queryOne(
        "SELECT t.id, t.user_id, t.name, t.token_hash, array_to_json(t.scopes)::text AS scopes_json, "
        "  t.revoked_at IS NOT NULL AS revoked, u.role, "
        "  (t.expires_at IS NOT NULL AND t.expires_at <= NOW()) AS expired, "
        "  (t.last_used_at IS NULL OR t.last_used_at < NOW() - INTERVAL '1 minute') AS stale "
        "FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1",
        {hash});
    // The index lookup already matched; the constant-time compare guards the
    // CHAR(64) value against any padding or collation surprise.
    if (!row || !Crypto::constantTimeEqual(row->get("token_hash"), hash)) {
        return R::err(ServiceError::unauthorized("Invalid API token"));
    }
    if (row->getBool("revoked")) {
        return R::err(ServiceError::unauthorized("API token revoked"));
    }
    if (row->getBool("expired")) {
        return R::err(ServiceError::unauthorized("API token expired"));
    }

    ApiTokenIdentity id;
    id.tokenId = row->getInt("id");
    id.userId = row->getInt("user_id");
    id.userRole = row->get("role");
    id.name = row->get("name");
    id.scopes = parseScopes(row->get("scopes_json"));

    if (row->getBool("stale")) {
        db_.execute(
            "UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1 "
            "AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '1 minute')",
            {std::to_string(id.tokenId)});
    }
    return R::ok(std::move(id));
}

} // namespace forge
