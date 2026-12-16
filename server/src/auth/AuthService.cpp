#include "AuthService.h"
#include "../util/Constants.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"
#include "../util/UserJson.h"

#include <algorithm>
#include <chrono>
#include <regex>

namespace forge {

namespace {

LoginLockout::Config lockoutConfigFrom(const Config& config) {
    LoginLockout::Config c;
    c.threshold = config.getInt("login_lockout_threshold", c.threshold);
    c.baseSeconds = config.getInt("login_lockout_base_seconds", c.baseSeconds);
    c.maxSeconds = config.getInt("login_lockout_max_seconds", c.maxSeconds);
    c.resetSeconds = config.getInt("login_lockout_reset_seconds", c.resetSeconds);
    return c;
}

AccountCeiling::Config ceilingConfigFrom(const Config& config) {
    AccountCeiling::Config c;
    c.threshold = config.getInt("login_ceiling_failures", c.threshold);
    c.windowSeconds = config.getInt("login_ceiling_window_seconds", c.windowSeconds);
    c.delaySeconds = config.getInt("login_ceiling_delay_seconds", c.delaySeconds);
    return c;
}

// Hash checked against a password when the account doesn't exist, so an unknown
// name costs the same Argon2 work as a wrong password (N5). Built once per process;
// the constructor warms it so the first unknown-name login isn't the slow one.
const std::string& dummyPasswordHash() {
    static const std::string hash = Crypto::hashPassword("dummy_timing_pad");
    return hash;
}

} // namespace

AuthService::AuthService(Database& db, const Config& config)
    : db_(db)
    , lockout_(lockoutConfigFrom(config))
    , ceiling_(ceilingConfigFrom(config))
    , passwordChecksPerSecond_(config.getInt("password_checks_per_second", 20))
    , passwordBudget_(passwordChecksPerSecond_)
    , jwtSecret_(config.get("jwt_secret", ""))
    , twoStep_(db, jwtSecret_, StringUtil::trim(config.get("totp_key", "")))
    , accessTtlSeconds_(config.getInt("jwt_access_ttl_seconds", 900))
    , refreshTtlSeconds_(config.getInt("jwt_refresh_ttl_seconds", 604800))
    , allowQueryAccessToken_(config.getBool("query_access_token", true))
    // A user-wide sign-out must outlive the 12-hour games pass it also ends (S-09);
    // a login's sign-out only needs the access token life.
    , revocations_(db, std::max(accessTtlSeconds_, kGamePassTtlSeconds), accessTtlSeconds_) {
    if (jwtSecret_.empty()) {
        throw std::runtime_error("jwt_secret must be configured");
    }
    revocations_.load();
    (void)dummyPasswordHash();
}

// ─── JWT ─────────────────────────────────────────────────────

namespace {

int64_t nowSeconds() {
    return std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

int64_t nowMillis() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

std::string signJwt(const JsonValue& payload, const std::string& key) {
    std::string header = R"({"alg":"HS256","typ":"JWT"})";
    std::string signingInput =
        Crypto::base64urlEncode(header) + "." + Crypto::base64urlEncode(payload.dump());
    return signingInput + "." + Crypto::base64urlEncode(Crypto::hmacSha256(signingInput, key));
}

// Signature, shape and expiry checked; the caller checks the claims it needs.
std::optional<JsonValue> verifyJwt(const std::string& token, const std::string& key) {
    size_t dot1 = token.find('.');
    if (dot1 == std::string::npos) return std::nullopt;
    size_t dot2 = token.find('.', dot1 + 1);
    if (dot2 == std::string::npos) return std::nullopt;
    if (token.find('.', dot2 + 1) != std::string::npos) return std::nullopt;

    std::string signingInput = token.substr(0, dot2);
    std::string expectedSig = Crypto::base64urlEncode(Crypto::hmacSha256(signingInput, key));
    if (!Crypto::constantTimeEqual(token.substr(dot2 + 1), expectedSig)) {
        Logger::debug("auth", "Token validation failed: bad signature", {});
        return std::nullopt;
    }

    JsonValue payload;
    try {
        payload = Json::parse(Crypto::base64urlDecode(token.substr(dot1 + 1, dot2 - dot1 - 1)));
    } catch (...) {
        Logger::debug("auth", "Token validation failed: bad payload", {});
        return std::nullopt;
    }
    if (!payload.is_object() || !payload.contains("sub") || !payload.contains("exp") ||
        !payload["sub"].is_number_integer() || !payload["exp"].is_number_integer()) {
        return std::nullopt;
    }
    if (payload["exp"].get<int64_t>() < nowSeconds()) {
        Logger::debug("auth", "Token validation failed: expired", {});
        return std::nullopt;
    }
    return payload;
}

JwtClaims claimsOf(const JsonValue& payload) {
    JwtClaims claims;
    claims.userId = payload["sub"].get<int>();
    claims.role = payload.value("role", "member");
    claims.expiresAt = payload["exp"].get<int64_t>();
    return claims;
}

} // namespace

std::string AuthService::createAccessToken(int userId, const std::string& role,
                                           const std::string& familyId) {
    auto now = nowSeconds();
    JsonValue payload;
    payload["sub"] = userId;
    payload["role"] = role;
    if (!familyId.empty()) payload["fid"] = familyId;
    payload["iat"] = now;
    // Milliseconds too, so "sign out everywhere" can refuse tokens made before it
    // and still accept the ones made right after it in the same second.
    payload["iat_ms"] = issueMillis(userId);
    payload["exp"] = now + accessTtlSeconds_;
    return signJwt(payload, jwtSecret_);
}

std::optional<JwtClaims> AuthService::validateAccessToken(const std::string& token) {
    auto payload = verifyJwt(token, jwtSecret_);
    if (!payload) return std::nullopt;
    // Access tokens carry no audience. Anything that names one (a games pass)
    // is for something else and never logs anyone in to the API.
    if (payload->contains("aud")) return std::nullopt;
    auto claims = claimsOf(*payload);
    if (signedOutSince(claims.userId, *payload)) return std::nullopt;
    // E5: the login this token came from signed out. Tokens without the claim
    // (issued before it existed) are left to expire as before.
    auto fid = payload->find("fid");
    if (fid != payload->end() && fid->is_string() &&
        revocations_.familyRevoked(fid->get<std::string>())) {
        Logger::debug("auth", "Token validation failed: signed out", {{"user_id", claims.userId}});
        return std::nullopt;
    }
    return claims;
}

bool AuthService::signedOutSince(int userId, const JsonValue& payload) const {
    const int64_t issuedMs = payload.contains("iat_ms") && payload["iat_ms"].is_number_integer()
        ? payload["iat_ms"].get<int64_t>()
        : payload.value("iat", int64_t{0}) * 1000;
    if (!revocations_.userSignedOut(userId, issuedMs)) return false;
    Logger::debug("auth", "Token validation failed: signed out everywhere", {{"user_id", userId}});
    return true;
}

int AuthService::revokeAllSessions(int userId) {
    revocations_.signOutUser(userId, nowMillis());
    int n = userId == 0
        ? db_.execute("DELETE FROM sessions", {})
        : db_.execute("DELETE FROM sessions WHERE user_id = $1", {std::to_string(userId)});
    Logger::warn("auth", "Signed out every session",
                 {{"user_id", userId == 0 ? JsonValue("all") : JsonValue(userId)},
                  {"sessions", n}});
    // T1: open WebSockets were opened with a token that no longer works; end them now.
    if (signedOutHook_) signedOutHook_(userId);
    return n;
}

int64_t AuthService::issueMillis(int userId) const {
    // A token made in the same millisecond as a sign-out-everywhere must still count
    // as newer than it, so step past the revoke time when needed.
    return revocations_.issueMillis(userId, nowMillis());
}

std::optional<ServiceError> AuthService::takePasswordCheck() {
    if (passwordBudget_.take()) return std::nullopt;
    // At most one log line every 10 s, so a flood can't also flood the log.
    const auto now = PasswordBudget::Clock::now();
    if (now - lastBusyLog_ >= std::chrono::seconds(10)) {
        lastBusyLog_ = now;
        Logger::warn("auth", "Password checks refused: server-wide cap reached",
                     {{"cap_per_second", passwordChecksPerSecond_}});
    }
    return ServiceError::tooManyRequests("The server is busy signing people in. Try again in a moment.")
        .withRetryAfter(1);
}

std::pair<std::string, std::string> AuthService::issueTokens(int userId, const std::string& role) {
    std::string familyId;
    std::string refresh = createRefreshToken(userId, &familyId);
    return {createAccessToken(userId, role, familyId), std::move(refresh)};
}

// ─── Two-step login (public-Forge L3) ───────────────────────

std::string AuthService::twoStepKey() const {
    return Crypto::hmacSha256("forge-two-step-v1", jwtSecret_);
}

// ─── Games pass (fix list 80) ────────────────────────────────

// Signed with a key derived from jwt_secret, so a pass can never verify as an
// access token even if the audience check were lost, and vice versa.
std::string AuthService::gamePassKey() const {
    return Crypto::hmacSha256("forge-games-pass-v1", jwtSecret_);
}

std::string AuthService::createGamePass(int userId, const std::string& role) {
    auto now = nowSeconds();
    JsonValue payload;
    payload["sub"] = userId;
    payload["role"] = role;
    payload["aud"] = kGamePassAudience;
    payload["iat"] = now;
    payload["iat_ms"] = issueMillis(userId);
    payload["exp"] = now + kGamePassTtlSeconds;
    return signJwt(payload, gamePassKey());
}

std::optional<JwtClaims> AuthService::validateGamePass(const std::string& token) {
    auto payload = verifyJwt(token, gamePassKey());
    if (!payload) return std::nullopt;
    auto aud = payload->find("aud");
    if (aud == payload->end() || !aud->is_string() || aud->get<std::string>() != kGamePassAudience) {
        return std::nullopt;
    }
    auto claims = claimsOf(*payload);
    // Audit S-09: sign out everywhere / a new password ends the 12-hour game pass too.
    if (signedOutSince(claims.userId, *payload)) return std::nullopt;
    return claims;
}

// ─── Media token (public-Forge L2) ───────────────────────────

std::string AuthService::mediaKey() const {
    return Crypto::hmacSha256("forge-media-token-v1", jwtSecret_);
}

std::string AuthService::createMediaToken(int userId, const std::string& role) {
    auto now = nowSeconds();
    JsonValue payload;
    payload["sub"] = userId;
    payload["role"] = role;
    payload["aud"] = kMediaAudience;
    payload["iat"] = now;
    payload["iat_ms"] = issueMillis(userId);
    payload["exp"] = now + accessTtlSeconds_;
    return signJwt(payload, mediaKey());
}

std::optional<JwtClaims> AuthService::validateMediaToken(const std::string& token) {
    auto payload = verifyJwt(token, mediaKey());
    if (!payload) return std::nullopt;
    auto aud = payload->find("aud");
    if (aud == payload->end() || !aud->is_string() || aud->get<std::string>() != kMediaAudience) {
        return std::nullopt;
    }
    auto claims = claimsOf(*payload);
    // Sign out everywhere / a new password ends media links too.
    if (signedOutSince(claims.userId, *payload)) return std::nullopt;
    return claims;
}

// ─── Signup ──────────────────────────────────────────────────

std::optional<std::string> AuthService::passwordProblem(const std::string& password,
                                                        const std::string& label) {
    // Characters, not bytes: count every byte that starts a UTF-8 character.
    size_t chars = 0;
    for (char c : password) {
        if ((static_cast<unsigned char>(c) & 0xC0) != 0x80) ++chars;
    }
    if (chars < constants::MIN_PASSWORD_LENGTH) {
        return label + " must be at least " + std::to_string(constants::MIN_PASSWORD_LENGTH) +
               " characters";
    }
    if (chars > constants::MAX_PASSWORD_LENGTH) {
        return label + " must be at most " + std::to_string(constants::MAX_PASSWORD_LENGTH) +
               " characters";
    }
    if (password.back() == '\n' || password.back() == '\r') {
        return label + " must not end with a line break";
    }
    return std::nullopt;
}

std::string AuthService::normalizeIdentifier(const std::string& typed) {
    return StringUtil::trim(typed);
}

bool AuthService::emailTaken(const std::string& email, int exceptUserId) {
    return db_.queryOne("SELECT id FROM users WHERE lower(email) = lower($1) AND id != $2",
                        {normalizeIdentifier(email), std::to_string(exceptUserId)})
        .has_value();
}

SvcResult<AuthResult> AuthService::signup(const std::string& usernameIn,
                                        const std::string& emailIn,
                                        const std::string& password,
                                        const std::string& inviteCode,
                                        const std::string& passwordHashIn) {
    const std::string username = normalizeIdentifier(usernameIn);
    const std::string email = normalizeIdentifier(emailIn);
    Logger::debug("auth", "Signup attempt", {{"username", username}});

    // Validate username: 3-32 chars, alphanumeric + underscore
    static const std::regex usernameRegex(constants::USERNAME_PATTERN);
    if (!std::regex_match(username, usernameRegex)) {
        return SvcResult<AuthResult>::err(ServiceError::badRequest("Username must be 3-32 characters (letters, numbers, underscore)"));
    }

    // Validate email
    if (!StringUtil::isValidEmail(email)) {
        return SvcResult<AuthResult>::err(ServiceError::badRequest("Invalid email address"));
    }

    if (auto problem = passwordProblem(password)) {
        return SvcResult<AuthResult>::err(ServiceError::badRequest(*problem));
    }

    // Use a transaction to prevent race conditions on concurrent signups
    auto txResult = db_.beginTransaction();
    if (!txResult) {
        return SvcResult<AuthResult>::err(ServiceError::internal("Database error"));
    }
    auto tx = txResult.takeValue();

    // Check invite code exists, not used, not expired
    auto inviteRows = tx.query(
        "SELECT id, created_by FROM invite_codes "
        "WHERE code = $1 AND used_by IS NULL AND (expires_at IS NULL OR expires_at > NOW())",
        {inviteCode});
    if (inviteRows.empty()) {
        Logger::debug("auth", "Signup rejected: invalid invite code", {{"username", username}});
        return SvcResult<AuthResult>::err(ServiceError::badRequest("Invalid or expired invite code"));
    }
    const auto& invite = inviteRows[0];

    // Check username uniqueness, ignoring case (E2; unique index, migration 040)
    auto existingRows = tx.query("SELECT id FROM users WHERE lower(username) = lower($1)",
                                 {username});
    if (!existingRows.empty()) {
        Logger::debug("auth", "Signup rejected: username taken", {{"username", username}});
        return SvcResult<AuthResult>::err(ServiceError::conflict("Username already taken"));
    }

    // Check email uniqueness
    existingRows = tx.query("SELECT id FROM users WHERE lower(email) = lower($1)", {email});
    if (!existingRows.empty()) {
        Logger::debug("auth", "Signup rejected: email taken", {{"username", username}});
        return SvcResult<AuthResult>::err(ServiceError::conflict("Email already registered"));
    }

    // Hash password
    std::string passwordHash = passwordHashIn;
    if (passwordHash.empty()) {
        if (auto busy = takePasswordCheck()) return SvcResult<AuthResult>::err(*busy);
        passwordHash = Crypto::hashPassword(password);
    }

    // Insert user
    int invitedBy = invite.getInt("created_by");
    auto userRows = tx.query(
        "INSERT INTO users (username, email, password_hash, invited_by, role) "
        "VALUES ($1, $2, $3, $4, 'member') RETURNING *",
        {username, email, passwordHash, std::to_string(invitedBy)});
    if (userRows.empty()) {
        return SvcResult<AuthResult>::err(ServiceError::internal("Failed to create user"));
    }
    const auto& userRow = userRows[0];

    // Mark invite as used
    int userId = userRow.getInt("id");
    tx.execute("UPDATE invite_codes SET used_by = $1 WHERE code = $2",
               {std::to_string(userId), inviteCode});

    auto commitResult = tx.commit();
    if (!commitResult) {
        return SvcResult<AuthResult>::err(ServiceError::internal("Failed to commit signup"));
    }

    Logger::info("auth", "Signup success", {{"user_id", userId}, {"username", username}});

    // Create tokens (outside transaction — these use separate connections)
    std::string role = userRow.get("role");
    AuthResult result;
    std::string familyId;
    result.refreshToken = createRefreshToken(userId, &familyId);
    result.accessToken = createAccessToken(userId, role, familyId);
    result.user = fullUserToJson(userRow);
    return SvcResult<AuthResult>::ok(std::move(result));
}

// ─── Login ───────────────────────────────────────────────────

void AuthService::logLoginFailure(const LoginAttempt& a, const char* reason, int lockSeconds) {
    // The failure line is the one fail2ban/CrowdSec read (N4): stable message,
    // client_ip always present, never the typed name or password.
    JsonValue fields = {{"client_ip", a.clientIp.empty() ? "unknown" : a.clientIp},
                        {"reason", reason}};
    if (a.user) fields["user_id"] = a.user->getInt("id");
    if (lockSeconds > 0) fields["locked_seconds"] = lockSeconds;
    Logger::info("auth", "Login failed", fields);
}

SvcResult<LoginAttempt> AuthService::loginBegin(const std::string& typedName,
                                               const std::string& clientIp) {
    // E2: phone keyboards add a capital and a trailing space; neither matters.
    const std::string usernameOrEmail = normalizeIdentifier(typedName);
    Logger::debug("auth", "Login attempt", {{"identifier", usernameOrEmail}});

    LoginAttempt a;
    a.clientIp = clientIp;
    a.user = db_.queryOne(
        "SELECT * FROM users WHERE lower(username) = lower($1) OR lower(email) = lower($1)",
        {usernameOrEmail});

    // Account key: the account when it exists (so username and email share one
    // count), else the lowercased name, so a locked unknown name answers exactly
    // like a locked real account and the lock can't be used to probe for users.
    // S-05: the lock itself is per account AND client IP, so wrong passwords from
    // one address never lock the owner out from another.
    a.accountKey = a.user ? "id:" + std::to_string(a.user->getInt("id"))
                          : "name:" + StringUtil::toLower(usernameOrEmail);
    a.lockKey = a.accountKey + "@" + clientIp;

    if (int left = lockout_.lockedFor(a.lockKey); left > 0) {
        logLoginFailure(a, "locked", left);
        return SvcResult<LoginAttempt>::err(
            ServiceError::tooManyRequests("Too many failed sign-in attempts. Try again later.")
                .withRetryAfter(left));
    }

    // S-05 backstop: over the per-account ceiling (every IP together), an account
    // with two-step goes on (it needs the password AND a code anyway); any other
    // account gets one try per login_ceiling_delay_seconds instead of a lock.
    const bool twoStepOn = a.user && !a.user->isNull("totp_enabled_at");
    if (!twoStepOn && ceiling_.over(a.accountKey)) {
        if (int wait = ceiling_.waitFor(a.accountKey); wait > 0) {
            logLoginFailure(a, "slowed", wait);
            return SvcResult<LoginAttempt>::err(
                ServiceError::tooManyRequests("Too many failed sign-in attempts. Try again later.")
                    .withRetryAfter(wait));
        }
        ceiling_.recordTry(a.accountKey);
    }

    // Not logged as "Login failed": a busy server isn't this client's fault, and
    // fail2ban/CrowdSec rules read that line.
    if (auto busy = takePasswordCheck()) return SvcResult<LoginAttempt>::err(*busy);

    // Exactly one password check on every path, against the dummy hash when the
    // user doesn't exist, so both failures take the same time (N5).
    a.passwordHash = a.user ? a.user->get("password_hash") : dummyPasswordHash();
    return SvcResult<LoginAttempt>::ok(std::move(a));
}

SvcResult<AuthResult> AuthService::loginFinish(const LoginAttempt& a, bool passwordOk,
                                               const std::string& password) {
    if (!a.user || !passwordOk) {
        int lock = lockout_.recordFailure(a.lockKey, a.user.has_value());
        ceiling_.recordFailure(a.accountKey);
        logLoginFailure(a, a.user ? "bad_password" : "unknown_user", lock);
        return SvcResult<AuthResult>::err(ServiceError::unauthorized("Invalid credentials"));
    }
    const Row& userRow = *a.user;

    // Two-step on: the password alone signs nobody in. The failure count is NOT
    // cleared here, so wrong codes keep counting toward the same lock.
    if (!userRow.isNull("totp_enabled_at")) {
        auto now = nowSeconds();
        JsonValue payload;
        payload["sub"] = userRow.getInt("id");
        payload["aud"] = kTwoStepAudience;
        payload["iat"] = now;
        payload["exp"] = now + kTwoStepTtlSeconds;
        AuthResult pending;
        pending.twoStepToken = signJwt(payload, twoStepKey());
        Logger::info("auth", "Login password ok, two-step code needed",
                     {{"user_id", userRow.getInt("id")}});
        return SvcResult<AuthResult>::ok(std::move(pending));
    }

    lockout_.recordSuccess(a.lockKey);
    return SvcResult<AuthResult>::ok(issueLogin(userRow, password));
}

SvcResult<AuthResult> AuthService::login(const std::string& usernameOrEmail,
                                       const std::string& password,
                                       const std::string& clientIp) {
    auto begun = loginBegin(usernameOrEmail, clientIp);
    if (begun.isErr()) return SvcResult<AuthResult>::err(begun.error());
    const auto& a = begun.value();
    return loginFinish(a, Crypto::verifyPassword(password, a.passwordHash), password);
}

SvcResult<AuthResult> AuthService::completeTwoStep(const std::string& twoStepToken,
                                                   const std::string& code,
                                                   const std::string& clientIp) {
    auto payload = verifyJwt(twoStepToken, twoStepKey());
    const bool valid = payload && payload->value("aud", std::string()) == kTwoStepAudience &&
                       payload->contains("sub") && (*payload)["sub"].is_number_integer();
    if (!valid) {
        Logger::info("auth", "Login failed",
                     {{"client_ip", clientIp.empty() ? "unknown" : clientIp},
                      {"reason", "two_step_expired"}});
        return SvcResult<AuthResult>::err(
            ServiceError::unauthorized("Sign-in timed out. Enter your password again."));
    }
    const int userId = (*payload)["sub"].get<int>();
    // Wrong codes count per account, from every IP: only someone who already has the
    // password gets this far, and a 6-digit code must not be guessable in parallel.
    const std::string lockKey = "code:" + std::to_string(userId);
    auto logFailure = [&](const char* reason, int lockSeconds) {
        JsonValue fields = {{"client_ip", clientIp.empty() ? "unknown" : clientIp},
                            {"reason", reason}, {"user_id", userId}};
        if (lockSeconds > 0) fields["locked_seconds"] = lockSeconds;
        Logger::info("auth", "Login failed", fields);
    };

    if (int left = lockout_.lockedFor(lockKey); left > 0) {
        logFailure("locked", left);
        return SvcResult<AuthResult>::err(
            ServiceError::tooManyRequests("Too many failed sign-in attempts. Try again later.")
                .withRetryAfter(left));
    }

    auto ok = twoStep_.verify(userId, code);
    if (!ok) return SvcResult<AuthResult>::err(ok.error());
    if (!ok.value()) {
        int lock = lockout_.recordFailure(lockKey, true);
        logFailure("bad_two_step_code", lock);
        return SvcResult<AuthResult>::err(ServiceError::unauthorized("Invalid code"));
    }

    auto userRow = db_.queryOne("SELECT * FROM users WHERE id = $1", {std::to_string(userId)});
    if (!userRow) {
        return SvcResult<AuthResult>::err(
            ServiceError::unauthorized("Sign-in timed out. Enter your password again."));
    }
    lockout_.recordSuccess(lockKey);
    return SvcResult<AuthResult>::ok(issueLogin(*userRow, ""));
}

SvcResult<std::string> AuthService::confirmBegin(int userId, int checks) {
    const std::string lockKey = "confirm:" + std::to_string(userId);
    if (int left = lockout_.lockedFor(lockKey); left > 0) {
        return SvcResult<std::string>::err(
            ServiceError::tooManyRequests("Too many failed attempts. Try again later.")
                .withRetryAfter(left));
    }
    auto row = db_.queryOne("SELECT password_hash FROM users WHERE id = $1",
                            {std::to_string(userId)});
    if (!row) return SvcResult<std::string>::err(ServiceError::notFound("User not found"));
    for (int i = 0; i < checks; ++i) {
        if (auto busy = takePasswordCheck()) return SvcResult<std::string>::err(*busy);
    }
    return SvcResult<std::string>::ok(row->get("password_hash"));
}

SvcResult<void> AuthService::confirmFinish(int userId, bool passwordOk) {
    if (!passwordOk) {
        lockout_.recordFailure("confirm:" + std::to_string(userId), true);
        Logger::info("auth", "Password re-check failed", {{"user_id", userId}});
        return SvcResult<void>::err(ServiceError::badRequest("Current password is incorrect"));
    }
    return SvcResult<void>::ok();
}

SvcResult<void> AuthService::confirmPassword(int userId, const std::string& password) {
    auto hash = confirmBegin(userId);
    if (hash.isErr()) return SvcResult<void>::err(hash.error());
    return confirmFinish(userId, Crypto::verifyPassword(password, hash.value()));
}

AuthResult AuthService::issueLogin(const Row& userRow, const std::string& password) {
    std::string storedHash = userRow.get("password_hash");
    int userId = userRow.getInt("id");

    // Update last_active; move a hash made with older (heavier) settings to the current ones
    // (only when the password is at hand: step 2 of a two-step login doesn't have it).
    if (!password.empty() && Crypto::passwordNeedsRehash(storedHash)) {
        db_.execute("UPDATE users SET last_active = NOW(), password_hash = $2 WHERE id = $1",
                    {std::to_string(userId), Crypto::hashPassword(password)});
        Logger::info("auth", "Password hash upgraded to current settings", {{"user_id", userId}});
    } else {
        db_.execute("UPDATE users SET last_active = NOW() WHERE id = $1",
                    {std::to_string(userId)});
    }

    Logger::info("auth", "Login success", {{"user_id", userId}});

    std::string role = userRow.get("role");
    AuthResult result;
    std::string familyId;
    result.refreshToken = createRefreshToken(userId, &familyId);
    result.accessToken = createAccessToken(userId, role, familyId);
    result.user = fullUserToJson(userRow);
    return result;
}

// ─── Refresh / Logout ────────────────────────────────────────

SvcResult<AuthService::RefreshResult> AuthService::refreshSession(
        const std::string& refreshToken) {
    std::string tokenHash = Crypto::sha256Hex(refreshToken);

    // Find the session row for this token (index idx_sessions_refresh_hash, migration 028).
    // A rotated-out row is kept until it expires so a replayed token can be recognised.
    auto session = db_.queryOne(
        "SELECT s.id, s.user_id, s.family_id, u.role, "
        "       (s.rotated_at IS NOT NULL) AS rotated, "
        "       (s.rotated_at > NOW() - ($2::int * INTERVAL '1 second')) AS in_grace "
        "FROM sessions s "
        "JOIN users u ON u.id = s.user_id "
        "WHERE s.refresh_token_hash = $1 AND s.expires_at > NOW()",
        {tokenHash, std::to_string(kReuseGraceSeconds)});

    if (!session) {
        Logger::debug("auth", "Refresh failed: invalid token", {});
        return SvcResult<RefreshResult>::err(ServiceError::unauthorized("Invalid or expired refresh token"));
    }

    int userId = session->getInt("user_id");
    std::string role = session->get("role");
    std::string sessionId = session->get("id");
    std::string familyId = session->get("family_id");

    if (session->getBool("rotated")) {
        // A token that was already swapped for a new one came back. Within the grace window
        // that is two tabs refreshing at once: refuse this one quietly (the other tab's
        // cookie already holds the new token). Later than that the token was copied, so the
        // whole login is revoked (RFC 9700 section 4.14).
        if (!session->getBool("in_grace")) {
            int revoked = db_.execute("DELETE FROM sessions WHERE family_id = $1", {familyId});
            Logger::warn("auth", "Refresh token reuse: session family revoked",
                         {{"user_id", userId}, {"sessions", revoked}});
        }
        return SvcResult<RefreshResult>::err(ServiceError::unauthorized("Invalid or expired refresh token"));
    }

    // Retire the old row and add the new one atomically
    auto txResult = db_.beginTransaction();
    if (txResult.isErr()) {
        return SvcResult<RefreshResult>::err(ServiceError::unauthorized("Failed to begin transaction"));
    }
    auto tx = txResult.takeValue();

    int retired = tx.execute(
        "UPDATE sessions SET rotated_at = NOW() WHERE id = $1 AND rotated_at IS NULL",
        {sessionId});
    if (retired != 1) {
        // Another refresh with the same token won the race.
        return SvcResult<RefreshResult>::err(ServiceError::unauthorized("Invalid or expired refresh token"));
    }

    // Inline refresh token creation within the transaction, same family
    std::string newRawToken = Crypto::randomHex(64);
    std::string newHash = Crypto::sha256Hex(newRawToken);
    tx.execute(
        "INSERT INTO sessions (user_id, refresh_token_hash, expires_at, family_id) "
        "VALUES ($1, $2, NOW() + ($3::int * INTERVAL '1 second'), $4::uuid)",
        {std::to_string(userId), newHash, std::to_string(refreshTtlSeconds_), familyId});

    auto commitResult = tx.commit();
    if (commitResult.isErr()) {
        return SvcResult<RefreshResult>::err(ServiceError::unauthorized("Failed to commit transaction"));
    }

    Logger::debug("auth", "Session refreshed", {{"user_id", userId}});

    RefreshResult result;
    result.newRefreshToken = newRawToken;
    result.userId = userId;
    result.role = role;
    result.familyId = familyId;
    return SvcResult<RefreshResult>::ok(std::move(result));
}

void AuthService::revokeSession(const std::string& refreshToken) {
    std::string tokenHash = Crypto::sha256Hex(refreshToken);
    // Logout ends the whole login: the current row and its rotated-out predecessors,
    // and (E5) the access tokens issued to it, which carry its family id.
    auto rows = db_.query(
        "DELETE FROM sessions WHERE family_id IN "
        "(SELECT family_id FROM sessions WHERE refresh_token_hash = $1) "
        "RETURNING family_id::text AS family_id, user_id",
        {tokenHash});
    if (rows.empty()) return;
    revocations_.revokeFamily(rows[0].get("family_id"), nowMillis());
    Logger::debug("auth", "Session revoked", {{"user_id", rows[0].getInt("user_id")}});
}

int AuthService::deleteExpiredSessions() {
    return db_.execute("DELETE FROM sessions WHERE expires_at <= NOW()", {});
}

void AuthService::schedule(SchedulerService& scheduler) {
    scheduler.registerHandler(
        kCleanupJobType, [this, &scheduler](const JsonValue&) -> Result<void> {
            // Queue the next run first so the daily chain survives a failed run.
            auto next = scheduler.enqueueIn(kCleanupJobType, JsonValue::object(),
                                            kCleanupIntervalSeconds, 1, kCleanupJobType);
            if (!next.isOk()) {
                Logger::warn("auth", "Session cleanup not re-queued", {{"error", next.error()}});
            }
            try {
                int removed = deleteExpiredSessions();
                int signOuts = revocations_.pruneStored();
                Logger::info("auth", "Expired sessions deleted",
                             {{"count", removed}, {"sign_out_records", signOuts}});
            } catch (const std::exception& e) {
                Logger::warn("auth", "Session cleanup failed", {{"error", std::string(e.what())}});
            }
            // Always done: a retry would clash with the next run's dedupe key.
            return Result<void>::ok();
        });
    auto first = scheduler.enqueueIn(kCleanupJobType, JsonValue::object(), 120, 1,
                                     kCleanupJobType);
    if (!first.isOk()) {
        Logger::warn("auth", "Session cleanup not scheduled", {{"error", first.error()}});
    }
}

// ─── Private helpers ─────────────────────────────────────────

std::string AuthService::createRefreshToken(int userId, std::string* familyId) {
    // Generate 64 random bytes as hex
    std::string rawToken = Crypto::randomHex(64);

    // Store SHA-256 hash in DB (not the raw token)
    std::string tokenHash = Crypto::sha256Hex(rawToken);

    auto rows = db_.query(
        "INSERT INTO sessions (user_id, refresh_token_hash, expires_at) "
        "VALUES ($1, $2, NOW() + ($3::int * INTERVAL '1 second')) "
        "RETURNING family_id::text AS family_id",
        {std::to_string(userId), tokenHash, std::to_string(refreshTtlSeconds_)});
    if (familyId && !rows.empty()) *familyId = rows[0].get("family_id");

    return rawToken;
}

} // namespace forge
