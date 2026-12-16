#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <string>
#include <thread>

#include "auth/AuthService.h"
#include "core/Middleware.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/CookieUtil.h"
#include "util/Crypto.h"
#include "util/Logger.h"

#include <sodium.h>

#include "test_helpers.h"

using namespace forge::test;

// ─── Auth-specific test data setup ──────────────────────────

static void setupAuthTestData(forge::Database& db) {
    db.executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_authtest_%')");
    db.executeRaw("DELETE FROM invite_codes WHERE code LIKE '_AUTHTEST_%' OR created_by IN (SELECT id FROM users WHERE username LIKE '_authtest_%')");
    db.executeRaw("DELETE FROM users WHERE username LIKE '_authtest_%'");

    std::string adminHash = forge::Crypto::hashPassword("AdminPass123!");
    db.execute(
        "INSERT INTO users (username, email, password_hash, role) "
        "VALUES ('_authtest_admin', '_authtest_admin@test.com', $1, 'admin') "
        "ON CONFLICT (username) DO NOTHING",
        {adminHash});

    auto admin = db.queryOne("SELECT id FROM users WHERE username = '_authtest_admin'");
    if (!admin) return;
    int adminId = admin->getInt("id");

    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at) "
        "VALUES ('_AUTHTEST_VALID', $1, NOW() + INTERVAL '1 day')",
        {std::to_string(adminId)});
    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at) "
        "VALUES ('_AUTHTEST_SIGNUP', $1, NOW() + INTERVAL '1 day')",
        {std::to_string(adminId)});
    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at) "
        "VALUES ('_AUTHTEST_DUP', $1, NOW() + INTERVAL '1 day')",
        {std::to_string(adminId)});
    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at) "
        "VALUES ('_AUTHTEST_DUPEMAIL', $1, NOW() + INTERVAL '1 day')",
        {std::to_string(adminId)});
    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at, used_by) "
        "VALUES ('_AUTHTEST_USED', $1, NOW() + INTERVAL '1 day', $1)",
        {std::to_string(adminId)});
    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at) "
        "VALUES ('_AUTHTEST_EXPIRED', $1, NOW() - INTERVAL '1 day')",
        {std::to_string(adminId)});
}

static void cleanupAuthTestData(forge::Database& db) {
    db.executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_authtest_%')");
    db.executeRaw("DELETE FROM invite_codes WHERE code LIKE '_AUTHTEST_%' OR created_by IN (SELECT id FROM users WHERE username LIKE '_authtest_%')");
    db.executeRaw("DELETE FROM users WHERE username LIKE '_authtest_%'");
}

// ─── JWT Tests (DB required) ────────────────────────────────

TEST_CASE("JWT: validate roundtrip with DB", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_roundtrip");
    forge::Database db(config);

    forge::AuthService auth(db, config);
    std::string token = auth.createAccessToken(42, "admin");
    auto claims = auth.validateAccessToken(token);
    REQUIRE(claims.has_value());
    REQUIRE(claims->userId == 42);
    REQUIRE(claims->role == "admin");
}

TEST_CASE("JWT: expired token returns nullopt", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_expired", 0);
    forge::Database db(config);

    forge::AuthService auth(db, config);
    std::string token = auth.createAccessToken(1, "member");

    std::this_thread::sleep_for(std::chrono::milliseconds(1100));

    auto claims = auth.validateAccessToken(token);
    REQUIRE_FALSE(claims.has_value());
}

TEST_CASE("JWT: tampered signature returns nullopt", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_tamper");
    forge::Database db(config);

    forge::AuthService auth(db, config);
    std::string token = auth.createAccessToken(1, "member");

    token.back() = (token.back() == 'A') ? 'B' : 'A';

    auto claims = auth.validateAccessToken(token);
    REQUIRE_FALSE(claims.has_value());
}

TEST_CASE("JWT: malformed tokens return nullopt", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_malformed");
    forge::Database db(config);

    forge::AuthService auth(db, config);

    REQUIRE_FALSE(auth.validateAccessToken("").has_value());
    REQUIRE_FALSE(auth.validateAccessToken("not.a.jwt").has_value());
    REQUIRE_FALSE(auth.validateAccessToken("only_one_part").has_value());
    REQUIRE_FALSE(auth.validateAccessToken("two.parts").has_value());
    REQUIRE_FALSE(auth.validateAccessToken("a.b.c.d").has_value());
}

// ─── Signup Tests ───────────────────────────────────────────

TEST_CASE("Auth: signup success with valid invite", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_signup");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.signup("_authtest_user1", "_authtest_user1@test.com",
                              "SecurePass123!", "_AUTHTEST_VALID");
    REQUIRE(result.isOk());
    REQUIRE_FALSE(result.value().accessToken.empty());
    REQUIRE_FALSE(result.value().refreshToken.empty());
    REQUIRE(result.value().user["username"] == "_authtest_user1");
    REQUIRE(result.value().user["email"] == "_authtest_user1@test.com");
    REQUIRE(result.value().user.contains("id"));
    REQUIRE_FALSE(result.value().user.contains("password_hash"));

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: signup fails with invalid invite", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_signup");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.signup("_authtest_bad1", "_authtest_bad1@test.com",
                              "SecurePass123!", "NONEXISTENT_CODE");
    REQUIRE(result.isErr());
    REQUIRE(result.error().code == forge::ErrorCode::BadRequest);
    REQUIRE((result.error().message.find("invite") != std::string::npos || result.error().message.find("Invite") != std::string::npos));

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: signup fails with used invite", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_signup");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.signup("_authtest_bad2", "_authtest_bad2@test.com",
                              "SecurePass123!", "_AUTHTEST_USED");
    REQUIRE(result.isErr());
    REQUIRE((result.error().message.find("invite") != std::string::npos || result.error().message.find("Invite") != std::string::npos));

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: signup fails with duplicate username", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_signup");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto r1 = auth.signup("_authtest_dup", "_authtest_dup@test.com",
                           "SecurePass123!", "_AUTHTEST_SIGNUP");
    REQUIRE(r1.isOk());

    auto r2 = auth.signup("_authtest_dup", "_authtest_dup2@test.com",
                           "SecurePass123!", "_AUTHTEST_DUP");
    REQUIRE(r2.isErr());
    REQUIRE((r2.error().message.find("Username") != std::string::npos || r2.error().message.find("username") != std::string::npos));
    CHECK(r2.error().code == forge::ErrorCode::Conflict);

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: signup fails with duplicate email", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_signup");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto r1 = auth.signup("_authtest_em1", "_authtest_shared@test.com",
                           "SecurePass123!", "_AUTHTEST_SIGNUP");
    REQUIRE(r1.isOk());

    auto r2 = auth.signup("_authtest_em2", "_authtest_shared@test.com",
                           "SecurePass123!", "_AUTHTEST_DUPEMAIL");
    REQUIRE(r2.isErr());
    REQUIRE((r2.error().message.find("Email") != std::string::npos || r2.error().message.find("email") != std::string::npos));
    CHECK(r2.error().code == forge::ErrorCode::Conflict);

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: signup database failure is an internal error, not 400", "[auth][unit]") {
    ensureCryptoInit();
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    forge::Config config;            // no db_connection: no connection can be acquired
    config.set("db_acquire_timeout_ms", "1");
    config.set("jwt_secret", "test_jwt_secret_signup");
    forge::Database db(config);
    forge::AuthService auth(db, config);

    auto r = auth.signup("_authtest_nodb", "_authtest_nodb@test.com",
                         "SecurePass123!", "_AUTHTEST_SIGNUP");
    REQUIRE(r.isErr());
    CHECK(r.error().code == forge::ErrorCode::Internal);
    CHECK(forge::mapServiceError(r.error()).statusCode == 500);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── Login Tests ────────────────────────────────────────────

TEST_CASE("Auth: login by username", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_login");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(result.isOk());
    REQUIRE_FALSE(result.value().accessToken.empty());
    REQUIRE(result.value().user["username"] == "_authtest_admin");

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: login by email", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_login");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.login("_authtest_admin@test.com", "AdminPass123!");
    REQUIRE(result.isOk());
    REQUIRE(result.value().user["username"] == "_authtest_admin");

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: login fails with wrong password", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_login");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.login("_authtest_admin", "WrongPassword!");
    REQUIRE(result.isErr());
    REQUIRE(result.error().message == "Invalid credentials");
    REQUIRE(result.error().code == forge::ErrorCode::Unauthorized);

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: login fails with nonexistent user", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_login");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.login("_authtest_nobody", "AnyPassword123!");
    REQUIRE(result.isErr());
    REQUIRE(result.error().message == "Invalid credentials");
    REQUIRE(result.error().code == forge::ErrorCode::Unauthorized);

    cleanupAuthTestData(db);
}

// ─── Refresh Token Storage ──────────────────────────────────

TEST_CASE("Auth: refresh token stored as hash", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_jwt_secret_refresh");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto result = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(result.isOk());

    auto session = db.queryOne(
        "SELECT refresh_token_hash FROM sessions WHERE user_id = "
        "(SELECT id FROM users WHERE username = '_authtest_admin') "
        "ORDER BY created_at DESC LIMIT 1");
    REQUIRE(session.has_value());
    std::string storedHash = session->get("refresh_token_hash");
    REQUIRE(storedHash.size() == 64);
    REQUIRE(storedHash != result.value().refreshToken);

    std::string computedHash = forge::Crypto::sha256Hex(result.value().refreshToken);
    REQUIRE(storedHash == computedHash);

    cleanupAuthTestData(db);
}

// ─── Cookie Parsing (no DB needed) ──────────────────────────

TEST_CASE("Auth: extractCookie single cookie", "[auth]") {
    ensureCryptoInit();
    std::string result = forge::CookieUtil::extractCookie("refresh_token=abc123", "refresh_token");
    REQUIRE(result == "abc123");
}

TEST_CASE("Auth: extractCookie from multiple cookies", "[auth]") {
    ensureCryptoInit();
    std::string result = forge::CookieUtil::extractCookie("session=x; refresh_token=abc123; other=y", "refresh_token");
    REQUIRE(result == "abc123");
}

TEST_CASE("Auth: extractCookie missing returns empty", "[auth]") {
    ensureCryptoInit();
    std::string result = forge::CookieUtil::extractCookie("session=x; other=y", "refresh_token");
    REQUIRE(result.empty());
}

// ─── Refresh / Logout Tests (DB required) ───────────────────

TEST_CASE("Auth: refresh valid session", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_refresh_secret");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto loginResult = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(loginResult.isOk());

    auto refreshResult = auth.refreshSession(loginResult.value().refreshToken);
    REQUIRE(refreshResult.isOk());
    REQUIRE_FALSE(refreshResult.value().newRefreshToken.empty());
    REQUIRE(refreshResult.value().newRefreshToken != loginResult.value().refreshToken);
    REQUIRE(refreshResult.value().userId > 0);
    REQUIRE(refreshResult.value().role == "admin");

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: refresh rotates token", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_refresh_rotate");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto loginResult = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(loginResult.isOk());

    auto refreshResult = auth.refreshSession(loginResult.value().refreshToken);
    REQUIRE(refreshResult.isOk());

    auto staleResult = auth.refreshSession(loginResult.value().refreshToken);
    REQUIRE(staleResult.isErr());

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: refresh expired session fails", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_refresh_expire", 900, 1);
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto loginResult = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(loginResult.isOk());

    std::this_thread::sleep_for(std::chrono::seconds(2));

    auto refreshResult = auth.refreshSession(loginResult.value().refreshToken);
    REQUIRE(refreshResult.isErr());

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: refresh invalid token fails", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_refresh_invalid");
    forge::Database db(config);

    forge::AuthService auth(db, config);
    auto result = auth.refreshSession("totally_random_invalid_token");
    REQUIRE(result.isErr());
}

TEST_CASE("Auth: logout deletes session", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_logout_secret");
    forge::Database db(config);
    setupAuthTestData(db);

    forge::AuthService auth(db, config);
    auto loginResult = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(loginResult.isOk());

    auth.revokeSession(loginResult.value().refreshToken);

    auto refreshResult = auth.refreshSession(loginResult.value().refreshToken);
    REQUIRE(refreshResult.isErr());

    cleanupAuthTestData(db);
}

TEST_CASE("Auth: replayed refresh token after the grace window revokes the whole login", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_refresh_reuse");
    forge::Database db(config);
    setupAuthTestData(db);
    forge::AuthService auth(db, config);

    auto login = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(login.isOk());
    const std::string t1 = login.value().refreshToken;
    auto r1 = auth.refreshSession(t1);
    REQUIRE(r1.isOk());
    const std::string t2 = r1.value().newRefreshToken;

    // Inside the grace window (two tabs at once): refused, but the new token keeps working.
    REQUIRE(auth.refreshSession(t1).isErr());
    auto r2 = auth.refreshSession(t2);
    REQUIRE(r2.isOk());
    const std::string t3 = r2.value().newRefreshToken;

    // Push t1's rotation back past the grace window: a replay now means theft.
    db.execute("UPDATE sessions SET rotated_at = NOW() - INTERVAL '1 hour' WHERE refresh_token_hash = $1",
               {forge::Crypto::sha256Hex(t1)});
    REQUIRE(auth.refreshSession(t1).isErr());
    REQUIRE(auth.refreshSession(t3).isErr());  // the thief's copy and the user's are both gone

    // Another login is a separate family and is untouched.
    cleanupAuthTestData(db);
}

TEST_CASE("Auth: logout ends rotated predecessors too; cleanup deletes expired rows", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_logout_family");
    forge::Database db(config);
    setupAuthTestData(db);
    forge::AuthService auth(db, config);

    auto login = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(login.isOk());
    auto other = auth.login("_authtest_admin", "AdminPass123!");  // a second device
    REQUIRE(other.isOk());
    auto r1 = auth.refreshSession(login.value().refreshToken);
    REQUIRE(r1.isOk());
    auth.revokeSession(r1.value().newRefreshToken);
    auto left = db.queryOne(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = '_authtest_admin')");
    REQUIRE(left->getInt("n") == 1);  // only the other device
    REQUIRE(auth.refreshSession(other.value().refreshToken).isOk());

    db.execute("UPDATE sessions SET expires_at = NOW() - INTERVAL '1 second' "
               "WHERE user_id = (SELECT id FROM users WHERE username = '_authtest_admin')");
    REQUIRE(auth.deleteExpiredSessions() >= 1);
    auto after = db.queryOne(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = '_authtest_admin')");
    REQUIRE(after->getInt("n") == 0);
    cleanupAuthTestData(db);
}

TEST_CASE("Auth: login moves an old heavy password hash to current settings", "[auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_rehash");
    forge::Database db(config);
    setupAuthTestData(db);
    char old[crypto_pwhash_STRBYTES];
    const std::string pw = "AdminPass123!";
    REQUIRE(crypto_pwhash_str(old, pw.c_str(), pw.size(), crypto_pwhash_OPSLIMIT_MODERATE,
                              crypto_pwhash_MEMLIMIT_MODERATE) == 0);
    db.execute("UPDATE users SET password_hash = $1 WHERE username = '_authtest_admin'", {std::string(old)});

    forge::AuthService auth(db, config);
    REQUIRE(auth.login("_authtest_admin", pw).isOk());
    auto row = db.queryOne("SELECT password_hash FROM users WHERE username = '_authtest_admin'");
    REQUIRE_FALSE(forge::Crypto::passwordNeedsRehash(row->get("password_hash")));
    REQUIRE(auth.login("_authtest_admin", pw).isOk());
    cleanupAuthTestData(db);
}

// ─── Fix round 4: sign-out reaches access tokens, and survives a restart ────

TEST_CASE("Auth: logout refuses that login's access tokens at once (E5)", "[auth][sessions]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_logout_family_claim");
    forge::Database db(config);
    setupAuthTestData(db);
    forge::AuthService auth(db, config);

    auto phone = auth.login("_authtest_admin", "AdminPass123!");
    auto laptop = auth.login("_authtest_admin", "AdminPass123!");
    REQUIRE(phone.isOk());
    REQUIRE(laptop.isOk());
    const int uid = phone.value().user["id"].get<int>();
    REQUIRE(auth.validateAccessToken(phone.value().accessToken));

    // A refreshed token belongs to the same login.
    auto r1 = auth.refreshSession(phone.value().refreshToken);
    REQUIRE(r1.isOk());
    CHECK_FALSE(r1.value().familyId.empty());
    const std::string refreshed = auth.createAccessToken(uid, "admin", r1.value().familyId);
    const std::string noClaim = auth.createAccessToken(uid, "admin");  // older tokens: no fid

    auth.revokeSession(r1.value().newRefreshToken);
    CHECK_FALSE(auth.validateAccessToken(phone.value().accessToken));
    CHECK_FALSE(auth.validateAccessToken(refreshed));
    CHECK(auth.validateAccessToken(laptop.value().accessToken));  // the other login stays in
    CHECK(auth.validateAccessToken(noClaim));                     // no claim: valid until expiry
    cleanupAuthTestData(db);
}

TEST_CASE("Auth: sign out everywhere and logout survive a restart (S-10)", "[auth][sessions]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_revocations_restart");
    forge::Database db(config);
    setupAuthTestData(db);

    std::string everywhereToken, logoutToken, otherToken, gamePass, mediaToken;
    int uid = 0;
    {
        forge::AuthService before(db, config);
        auto a = before.login("_authtest_admin", "AdminPass123!");
        REQUIRE(a.isOk());
        uid = a.value().user["id"].get<int>();
        everywhereToken = a.value().accessToken;
        gamePass = before.createGamePass(uid, "admin");
        mediaToken = before.createMediaToken(uid, "admin");
        before.revokeAllSessions(uid);

        auto b = before.login("_authtest_admin", "AdminPass123!");
        auto c = before.login("_authtest_admin", "AdminPass123!");
        REQUIRE(b.isOk());
        REQUIRE(c.isOk());
        logoutToken = b.value().accessToken;
        otherToken = c.value().accessToken;
        before.revokeSession(b.value().refreshToken);
        REQUIRE_FALSE(before.validateAccessToken(logoutToken));
    }

    forge::AuthService after(db, config);  // a restart: memory empty, table loaded
    CHECK_FALSE(after.validateAccessToken(everywhereToken));
    CHECK_FALSE(after.validateGamePass(gamePass));
    CHECK_FALSE(after.validateMediaToken(mediaToken));
    CHECK_FALSE(after.validateAccessToken(logoutToken));
    CHECK(after.validateAccessToken(otherToken));
    CHECK(after.validateAccessToken(after.createAccessToken(uid, "admin")));  // new ones work

    // Expired rows are pruned at start and by the daily cleanup.
    db.execute("INSERT INTO session_revocations (kind, subject, revoked_at_ms, expires_at) "
               "VALUES ('family', '00000000-0000-0000-0000-00000000dead', 1, NOW() - INTERVAL '1 second') "
               "ON CONFLICT (kind, subject) DO UPDATE SET expires_at = EXCLUDED.expires_at");
    forge::AuthService again(db, config);
    CHECK_FALSE(db.queryOne("SELECT 1 AS x FROM session_revocations "
                            "WHERE subject = '00000000-0000-0000-0000-00000000dead'"));
    db.execute("DELETE FROM session_revocations WHERE kind = 'user' AND subject = $1",
               {std::to_string(uid)});
    cleanupAuthTestData(db);
}
