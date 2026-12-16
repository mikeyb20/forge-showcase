// Two-step login (public-Forge plan, lane L3 PR2): TOTP maths against the RFC
// vectors, the service, and the HTTP routes through the real router.

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <string>
#include <tuple>
#include <vector>

#include "auth/AuthMiddleware.h"
#include "auth/AuthService.h"
#include "auth/TwoStepService.h"
#include "core/AppContext.h"
#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/Middleware.h"
#include "core/Router.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "util/Totp.h"

#include "test_helpers.h"

using namespace forge::test;
namespace Totp = forge::Totp;

namespace {

std::string hex(const std::string& raw) {
    static const char* d = "0123456789abcdef";
    std::string out;
    for (char ch : raw) {
        auto c = static_cast<unsigned char>(ch);
        out += d[c >> 4];
        out += d[c & 15];
    }
    return out;
}

int64_t nowUnix() {
    return std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

} // namespace

// ─── Maths (no DB) ───────────────────────────────────────────

TEST_CASE("2FA: HMAC-SHA1 matches RFC 2202", "[two_step]") {
    CHECK(hex(Totp::hmacSha1(std::string(20, '\x0b'), "Hi There")) ==
          "b617318655057264e28bc0b6fb378c8ef146be00");
    CHECK(hex(Totp::hmacSha1("Jefe", "what do ya want for nothing?")) ==
          "effcdf6ae5eb2fa2d27416d5f184df9c259a7c79");
    // Key longer than the block is hashed first (RFC 2202 case 6).
    CHECK(hex(Totp::hmacSha1(std::string(80, '\xaa'),
                             "Test Using Larger Than Block-Size Key - Hash Key First")) ==
          "aa4ae5e15272d00e95705637ce8a3b55ed402112");
}

TEST_CASE("2FA: TOTP codes match RFC 6238 (SHA-1, last 6 digits)", "[two_step]") {
    const std::string secret = "12345678901234567890";
    CHECK(Totp::codeAt(secret, Totp::stepFor(59)) == "287082");
    CHECK(Totp::codeAt(secret, Totp::stepFor(1111111109)) == "081804");
    CHECK(Totp::codeAt(secret, Totp::stepFor(1234567890)) == "005924");
    CHECK(Totp::codeAt(secret, Totp::stepFor(2000000000)) == "279037");
}

TEST_CASE("2FA: base32 matches RFC 4648 and round-trips", "[two_step]") {
    CHECK(Totp::base32Encode("foobar") == "MZXW6YTBOI");
    CHECK(Totp::base32Encode("f") == "MY");
    auto back = Totp::base32Decode("mzxw 6ytb oi======");
    REQUIRE(back);
    CHECK(*back == "foobar");
    CHECK_FALSE(Totp::base32Decode("MZX1"));
    std::string random = forge::Crypto::randomBytes(20);
    CHECK(*Totp::base32Decode(Totp::base32Encode(random)) == random);
}

TEST_CASE("2FA: a code matches only within one step either side", "[two_step]") {
    const std::string secret = "12345678901234567890";
    const int64_t t = 1234567890;
    const int64_t step = Totp::stepFor(t);
    CHECK(Totp::matchStep(secret, Totp::codeAt(secret, step), t) == step);
    CHECK(Totp::matchStep(secret, Totp::codeAt(secret, step - 1), t) == step - 1);
    CHECK(Totp::matchStep(secret, Totp::codeAt(secret, step + 1), t) == step + 1);
    CHECK_FALSE(Totp::matchStep(secret, Totp::codeAt(secret, step + 2), t));
    CHECK_FALSE(Totp::matchStep(secret, "12345", t));
    CHECK_FALSE(Totp::matchStep(secret, "12a456", t));
}

TEST_CASE("2FA: otpauth URI names the issuer, account and SHA1", "[two_step]") {
    auto uri = Totp::otpauthUri("Forge", "mike b", "ABC");
    CHECK(uri.rfind("otpauth://totp/Forge:mike%20b?secret=ABC&issuer=Forge", 0) == 0);
    CHECK(uri.find("algorithm=SHA1&digits=6&period=30") != std::string::npos);
}

// ─── Service + login flow (DB) ───────────────────────────────

namespace {

struct TwoStepDb {
    forge::Config config;
    forge::Database db;
    forge::AuthService auth;
    int userId = 0;

    TwoStepDb()
        : config(makeConfig()), db(config), auth(db, config) {
        cleanup(db);
        db.execute("INSERT INTO users (username, email, password_hash, role) "
                   "VALUES ('_2fatest_user', '_2fatest_user@test.com', $1, 'member')",
                   {forge::Crypto::hashPassword("TwoStepPass123!")});
        userId = db.queryOne("SELECT id FROM users WHERE username = '_2fatest_user'")->getInt("id");
    }
    ~TwoStepDb() { cleanup(db); }

    static forge::Config makeConfig() {
        auto c = makeAuthTestConfig("test_jwt_secret_two_step");
        c.set("login_lockout_threshold", "3");
        return c;
    }
    static void cleanup(forge::Database& d) {
        d.executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_2fatest_%')");
        d.executeRaw("DELETE FROM users WHERE username LIKE '_2fatest_%'");
    }

    // Turn two-step on; returns the recovery codes.
    std::vector<std::string> turnOn() {
        auto setup = auth.twoStep().beginSetup(userId, "_2fatest_user");
        REQUIRE(setup.isOk());
        auto codes = auth.twoStep().enable(userId, auth.twoStep().currentCodeForTesting(userId, nowUnix()));
        REQUIRE(codes.isOk());
        return codes.value();
    }
};

} // namespace

TEST_CASE("2FA: setup then enable turns it on and gives 10 recovery codes", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    auto& ts = t.auth.twoStep();

    CHECK_FALSE(ts.status(t.userId).value().enabled);
    auto setup = ts.beginSetup(t.userId, "_2fatest_user");
    REQUIRE(setup.isOk());
    CHECK(setup.value().secret.size() == 32);  // 20 bytes in base32
    CHECK(setup.value().otpauthUri.find(setup.value().secret) != std::string::npos);
    CHECK(ts.status(t.userId).value().setupPending);
    // The stored secret is encrypted, not the base32 the user saw.
    auto stored = t.db.queryOne("SELECT totp_secret_enc FROM users WHERE id = $1",
                                {std::to_string(t.userId)})->get("totp_secret_enc");
    CHECK(stored.find(setup.value().secret) == std::string::npos);

    auto wrong = ts.enable(t.userId, "000000");
    if (wrong.isOk()) {  // 1 in a million: 000000 happened to be right
        SUCCEED("lucky code");
        return;
    }
    CHECK(wrong.error().code == forge::ErrorCode::BadRequest);

    auto codes = ts.enable(t.userId, ts.currentCodeForTesting(t.userId, nowUnix()));
    REQUIRE(codes.isOk());
    CHECK(codes.value().size() == 10);
    CHECK(codes.value()[0].size() == 11);  // XXXXX-XXXXX
    auto st = ts.status(t.userId).value();
    CHECK(st.enabled);
    CHECK(st.recoveryCodesLeft == 10);
    CHECK(ts.beginSetup(t.userId, "x").error().code == forge::ErrorCode::Conflict);
}

TEST_CASE("2FA: login with two-step on needs a code; each code works once", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    t.turnOn();

    auto step1 = t.auth.login("_2fatest_user", "TwoStepPass123!", "10.7.0.1");
    REQUIRE(step1.isOk());
    CHECK(step1.value().accessToken.empty());
    CHECK(step1.value().refreshToken.empty());
    const std::string ticket = step1.value().twoStepToken;
    REQUIRE_FALSE(ticket.empty());
    // The ticket is not an access token.
    CHECK_FALSE(t.auth.validateAccessToken(ticket));

    // The code used to enable was this step; the next step's code is new.
    const std::string code = t.auth.twoStep().currentCodeForTesting(t.userId, nowUnix() + 30);
    auto done = t.auth.completeTwoStep(ticket, code, "10.7.0.1");
    REQUIRE(done.isOk());
    CHECK_FALSE(done.value().accessToken.empty());
    CHECK(done.value().user["two_step_enabled"] == true);
    CHECK(t.auth.validateAccessToken(done.value().accessToken));

    // Same code again: refused (replay).
    auto again = t.auth.completeTwoStep(ticket, code, "10.7.0.1");
    REQUIRE(again.isErr());
    CHECK(again.error().code == forge::ErrorCode::Unauthorized);
}

TEST_CASE("2FA: bad tickets and wrong codes are 401; wrong codes lock the account", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    t.turnOn();

    auto access = t.auth.createAccessToken(t.userId, "member");
    CHECK(t.auth.completeTwoStep(access, "123456").error().code == forge::ErrorCode::Unauthorized);
    CHECK(t.auth.completeTwoStep("garbage", "123456").error().code == forge::ErrorCode::Unauthorized);

    const std::string ticket = t.auth.login("_2fatest_user", "TwoStepPass123!").value().twoStepToken;
    int unauthorized = 0;
    for (int i = 0; i < 3; i++) {
        auto r = t.auth.completeTwoStep(ticket, "bad-code-xx");
        if (r.isErr() && r.error().code == forge::ErrorCode::Unauthorized) unauthorized++;
    }
    CHECK(unauthorized == 3);
    // Locked: even a right code is refused now, with Retry-After.
    auto locked = t.auth.completeTwoStep(
        ticket, t.auth.twoStep().currentCodeForTesting(t.userId, nowUnix() + 30));
    REQUIRE(locked.isErr());
    CHECK(locked.error().code == forge::ErrorCode::TooManyRequests);
    CHECK(locked.error().retryAfterSeconds > 0);
}

TEST_CASE("2FA: a recovery code signs in once, in any case and with or without the dash", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    auto codes = t.turnOn();

    const std::string ticket = t.auth.login("_2fatest_user", "TwoStepPass123!").value().twoStepToken;
    std::string messy = codes[3];
    for (auto& c : messy) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    messy.erase(messy.find('-'), 1);
    REQUIRE(t.auth.completeTwoStep(ticket, messy).isOk());
    CHECK(t.auth.twoStep().status(t.userId).value().recoveryCodesLeft == 9);
    CHECK(t.auth.completeTwoStep(ticket, codes[3]).isErr());
}

TEST_CASE("2FA: new recovery codes replace the old ones; reset turns it off", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    auto old = t.turnOn();
    auto fresh = t.auth.twoStep().regenerateRecoveryCodes(t.userId);
    REQUIRE(fresh.isOk());
    CHECK_FALSE(t.auth.twoStep().verify(t.userId, old[0]).value());
    CHECK(t.auth.twoStep().verify(t.userId, fresh.value()[0]).value());

    REQUIRE(t.auth.twoStep().resetUser(t.userId).isOk());
    CHECK_FALSE(t.auth.twoStep().status(t.userId).value().enabled);
    // Off again: the password alone signs in.
    auto r = t.auth.login("_2fatest_user", "TwoStepPass123!");
    REQUIRE(r.isOk());
    CHECK(r.value().twoStepToken.empty());
    CHECK_FALSE(r.value().accessToken.empty());
}

TEST_CASE("2FA: a secret made under another jwt_secret can't be read", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    t.turnOn();
    auto other = makeAuthTestConfig("a_different_jwt_secret");
    forge::AuthService otherAuth(t.db, other);
    auto r = otherAuth.twoStep().verify(t.userId, "123456");
    REQUIRE(r.isErr());
    CHECK(r.error().code == forge::ErrorCode::Internal);
}

namespace {
const std::string kTotpKey = "8f3c2a9e5b7d1f4a6c0e2b8d9f1a3c5e7b9d0f2a4c6e8a1b3d5f7091c2e4a6b8";
const std::string kOtherTotpKey(64, 'c');

std::string recoveryHashFor(forge::Database& db, int userId) {
    return db.queryOne("SELECT code_hash FROM user_recovery_codes WHERE user_id = $1 LIMIT 1",
                       {std::to_string(userId)})->get("code_hash");
}
} // namespace

TEST_CASE("2FA: with totp_key set, an old jwt_secret secret is read, moved once, and survives a "
          "jwt_secret rotation (S-06)", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    t.turnOn();  // enrolled before totp_key existed: jwt_secret key
    const auto before = t.db.queryOne("SELECT totp_secret_enc FROM users WHERE id = $1",
                                      {std::to_string(t.userId)})->get("totp_secret_enc");

    auto withKey = TwoStepDb::makeConfig();
    withKey.set("totp_key", kTotpKey);
    forge::AuthService keyed(t.db, withKey);
    CHECK(keyed.twoStep().hasOwnKey());
    // Read with the old key before the move (decrypt tries new, then old).
    CHECK_FALSE(keyed.twoStep().currentCodeForTesting(t.userId, nowUnix()).empty());

    auto moved = keyed.twoStep().reencryptSecrets(t.userId);
    CHECK(moved.moved == 1);
    CHECK(moved.current == 0);
    CHECK(t.db.queryOne("SELECT totp_secret_enc FROM users WHERE id = $1",
                        {std::to_string(t.userId)})->get("totp_secret_enc") != before);
    // Idempotent: a second start leaves the row alone.
    auto again = keyed.twoStep().reencryptSecrets(t.userId);
    CHECK(again.moved == 0);
    CHECK(again.current == 1);

    // jwt_secret rotated, totp_key kept: codes still work.
    auto rotated = makeAuthTestConfig("a_rotated_jwt_secret_after_incident");
    rotated.set("totp_key", kTotpKey);
    forge::AuthService afterRotation(t.db, rotated);
    const std::string code = afterRotation.twoStep().currentCodeForTesting(t.userId, nowUnix() + 30);
    REQUIRE_FALSE(code.empty());
    auto ok = afterRotation.twoStep().verify(t.userId, code);
    REQUIRE(ok.isOk());
    CHECK(ok.value());

    // Without totp_key (a rollback to the old binary's behaviour) the row is unreadable.
    auto r = t.auth.twoStep().verify(t.userId, "123456");
    REQUIRE(r.isErr());
    CHECK(r.error().code == forge::ErrorCode::Internal);
    // A different totp_key can't read it either.
    auto wrongKey = TwoStepDb::makeConfig();
    wrongKey.set("totp_key", kOtherTotpKey);
    forge::AuthService other(t.db, wrongKey);
    CHECK(other.twoStep().verify(t.userId, "123456").isErr());
    CHECK(other.twoStep().reencryptSecrets(t.userId).unreadable == 1);
}

TEST_CASE("2FA: a malformed totp_key is refused (S-06)", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = TwoStepDb::makeConfig();
    forge::Database db(config);
    config.set("totp_key", "not-hex");
    CHECK_THROWS(forge::AuthService(db, config));
    CHECK(forge::TwoStepService::isValidKey(kTotpKey));
    CHECK_FALSE(forge::TwoStepService::isValidKey(kTotpKey.substr(1)));
}

TEST_CASE("2FA: recovery codes are stored as HMAC; old SHA-256 rows still work (S-11)",
          "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    auto withKey = TwoStepDb::makeConfig();
    withKey.set("totp_key", kTotpKey);
    forge::AuthService keyed(t.db, withKey);
    // Made before totp_key was set (jwt_secret HMAC): still accepted after it is.
    auto early = t.turnOn();
    std::string raw = early[0];
    raw.erase(raw.find('-'), 1);
    CHECK(recoveryHashFor(t.db, t.userId) != forge::Crypto::sha256Hex(raw));
    CHECK(keyed.twoStep().verify(t.userId, early[0]).value());

    auto codes = keyed.twoStep().regenerateRecoveryCodes(t.userId);
    REQUIRE(codes.isOk());
    // Nothing stored is the plain SHA-256 of any code.
    for (auto code : codes.value()) {
        code.erase(code.find('-'), 1);
        CHECK(t.db.queryOne("SELECT count(*)::int AS n FROM user_recovery_codes "
                            "WHERE user_id = $1 AND code_hash = $2",
                            {std::to_string(t.userId), forge::Crypto::sha256Hex(code)})
                  ->getInt("n") == 0);
    }
    CHECK(keyed.twoStep().verify(t.userId, codes.value()[1]).value());

    // A legacy row (plain SHA-256, from before S-11) verifies once.
    t.db.execute("INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ($1, $2)",
                 {std::to_string(t.userId), forge::Crypto::sha256Hex("ABCDE23456")});
    CHECK(keyed.twoStep().verify(t.userId, "abcde-23456").value());
    CHECK_FALSE(keyed.twoStep().verify(t.userId, "abcde-23456").value());
}

TEST_CASE("2FA: over the account ceiling, the right password and a code still sign in (S-05)",
          "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = TwoStepDb::makeConfig();
    config.set("login_ceiling_failures", "4");
    TwoStepDb t;
    forge::AuthService auth(t.db, config);
    t.turnOn();

    for (int i = 0; i < 6; i++) {
        auto r = auth.login("_2fatest_user", "WrongPass123!", "10.5.0." + std::to_string(i));
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::Unauthorized);
    }
    REQUIRE(auth.accountCeiling().over("id:" + std::to_string(t.userId)));
    // Not slowed, not locked: password then code, twice in a row.
    for (int round = 0; round < 2; round++) {
        auto step1 = auth.login("_2fatest_user", "TwoStepPass123!", "10.5.0.99");
        REQUIRE(step1.isOk());
        REQUIRE_FALSE(step1.value().twoStepToken.empty());
        CHECK(step1.value().accessToken.empty());
        if (round == 0) {
            auto done = auth.completeTwoStep(
                step1.value().twoStepToken,
                auth.twoStep().currentCodeForTesting(t.userId, nowUnix() + 30), "10.5.0.99");
            REQUIRE(done.isOk());
            CHECK_FALSE(done.value().accessToken.empty());
        }
    }
}

TEST_CASE("Sessions: sign out everywhere refuses older access tokens at once", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    auto login = t.auth.login("_2fatest_user", "TwoStepPass123!");
    REQUIRE(login.isOk());
    const std::string access = login.value().accessToken;
    const std::string refresh = login.value().refreshToken;
    auto otherUser = t.auth.createAccessToken(t.userId + 100000, "member");
    REQUIRE(t.auth.validateAccessToken(access));

    CHECK(t.auth.revokeAllSessions(t.userId) >= 1);
    CHECK_FALSE(t.auth.validateAccessToken(access));
    CHECK(t.auth.refreshSession(refresh).isErr());
    CHECK(t.auth.validateAccessToken(otherUser));  // other users untouched
    // (revokeAllSessions(0), everyone, isn't run here: it would end other tests' sessions.)
}

TEST_CASE("2FA: two_step_required_for_admins refuses an admin until two-step is on", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;

    auto runAdminMw = [&](bool require) {
        forge::HttpParser parser;
        std::string req = "GET /api/v1/admin/users HTTP/1.1\r\nHost: localhost\r\n\r\n";
        parser.feed({req.data(), req.size()});
        forge::Connection conn(-1);
        forge::RequestContext ctx{parser.request(), conn};
        ctx.userRole = "admin";
        ctx.userId = t.userId;
        bool called = false;
        forge::makeAdminMiddleware(t.auth, require)(ctx, [&](forge::RequestContext&) { called = true; });
        std::string out(conn.writeBuffer.begin(), conn.writeBuffer.end());
        return std::make_tuple(called, ctx.responseStatus, out);
    };

    auto [offCalled, offStatus, offBody] = runAdminMw(false);
    CHECK(offCalled);
    auto [called, status, body] = runAdminMw(true);
    CHECK_FALSE(called);
    CHECK(status == 403);
    CHECK(body.find("two-step") != std::string::npos);
    t.turnOn();
    auto [onCalled, onStatus, onBody] = runAdminMw(true);
    CHECK(onCalled);
}

// ─── Routes (in-process router) ──────────────────────────────

namespace {

struct Resp {
    int status = 0;
    std::string head;  // status line + headers
    std::string body;
    forge::JsonValue json() const {
        try { return forge::Json::parse(body); } catch (...) { return {}; }
    }
};

void cleanupRouteUsers(forge::Database& d) {
    d.executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_2faroute_%')");
    d.executeRaw("DELETE FROM users WHERE username LIKE '_2faroute_%'");
}

struct TwoStepApp {
    forge::Config config;
    forge::AppContext app;
    forge::Router router;
    int adminId = 0;
    int memberId = 0;

    TwoStepApp() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        std::filesystem::create_directories("/tmp/forge_test_2fa_storage");
        std::filesystem::create_directories("/tmp/forge_test_2fa_no_migrations");
        config = makeAuthTestConfig("test_jwt_secret_2fa_routes");
        config.set("storage_path", "/tmp/forge_test_2fa_storage");
        config.set("migrations_path", "/tmp/forge_test_2fa_no_migrations");
        config.set("general_rate_limit_max", "100000");
        config.set("general_rate_limit_refill", "10000");
        config.set("auth_rate_limit_max", "1000");
        config.set("auth_rate_limit_refill", "100");
        config.set("allowed_origin", "http://localhost:3000");
        {
            forge::Database db(makeTestDbConfig());
            TwoStepDb::cleanup(db);
            cleanupRouteUsers(db);
        }
        app = forge::AppContext::create(config);
        REQUIRE(app.db);
        forge::registerRoutes(router, config, app);
        const std::string hash = forge::Crypto::hashPassword("RoutePass123!");
        app.db->execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                        "('_2faroute_admin', '_2faroute_admin@test.com', $1, 'admin'), "
                        "('_2faroute_member', '_2faroute_member@test.com', $1, 'member')",
                        {hash});
        adminId = app.db->queryOne("SELECT id FROM users WHERE username = '_2faroute_admin'")->getInt("id");
        memberId = app.db->queryOne("SELECT id FROM users WHERE username = '_2faroute_member'")->getInt("id");
    }
    ~TwoStepApp() {
        if (app.db) cleanupRouteUsers(*app.db);
        std::filesystem::remove_all("/tmp/forge_test_2fa_storage");
        std::filesystem::remove_all("/tmp/forge_test_2fa_no_migrations");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }

    Resp call(const std::string& method, const std::string& path, const std::string& bearer,
              const std::string& body = "", const std::string& extraHeaders = "") {
        std::string raw = method + " " + path + " HTTP/1.1\r\nHost: localhost\r\n" + extraHeaders;
        if (!bearer.empty()) raw += "Authorization: Bearer " + bearer + "\r\n";
        if (!body.empty()) {
            raw += "Content-Type: application/json\r\nContent-Length: " +
                   std::to_string(body.size()) + "\r\n";
        }
        raw += "\r\n" + body;
        forge::HttpParser parser;
        parser.feed({raw.data(), raw.size()});
        forge::Connection conn(-1);
        conn.clientIp = "10.8.0.1";
        forge::RequestContext ctx{parser.request(), conn};
        ctx.requestId = "test";
        router.dispatch(ctx);
        Resp r;
        r.status = ctx.responseStatus;
        std::string out(conn.writeBuffer.begin(), conn.writeBuffer.end());
        auto pos = out.find("\r\n\r\n");
        if (pos != std::string::npos) {
            r.head = out.substr(0, pos + 2);
            r.body = out.substr(pos + 4);
        }
        return r;
    }

    Resp login(const std::string& user) {
        return call("POST", "/api/v1/auth/login", "",
                    R"({"username_or_email":")" + user + R"(","password":"RoutePass123!"})");
    }
};

TwoStepApp* g_2fa = nullptr;
struct TwoStepAppCleanup {
    ~TwoStepAppCleanup() { delete g_2fa; }
} g_2faCleanup;

TwoStepApp& twoStepApp() {
    if (!g_2fa) g_2fa = new TwoStepApp();
    return *g_2fa;
}

} // namespace

TEST_CASE("2FA routes: enrol, log in with a code, turn off; admin reset and sign-outs", "[two_step]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = twoStepApp();

    auto first = t.login("_2faroute_member");
    REQUIRE(first.status == 200);
    std::string jwt = first.json()["access_token"].get<std::string>();
    CHECK(first.json()["user"]["two_step_enabled"] == false);

    auto st = t.call("GET", "/api/v1/users/me/two-step", jwt);
    REQUIRE(st.status == 200);
    CHECK(st.json()["enabled"] == false);

    CHECK(t.call("POST", "/api/v1/users/me/two-step/setup", jwt, R"({"password":"nope-nope-nope"})").status == 400);
    auto setup = t.call("POST", "/api/v1/users/me/two-step/setup", jwt, R"({"password":"RoutePass123!"})");
    REQUIRE(setup.status == 200);
    CHECK(setup.json()["otpauth_uri"].get<std::string>().rfind("otpauth://totp/Forge:", 0) == 0);

    auto& ts = t.app.authService->twoStep();
    auto enable = t.call("POST", "/api/v1/users/me/two-step/enable", jwt,
                         R"({"code":")" + ts.currentCodeForTesting(t.memberId, nowUnix()) + R"("})");
    REQUIRE(enable.status == 200);
    REQUIRE(enable.json()["recovery_codes"].size() == 10);
    const std::string recovery = enable.json()["recovery_codes"][0].get<std::string>();

    // Login now stops after the password.
    auto step1 = t.login("_2faroute_member");
    REQUIRE(step1.status == 200);
    CHECK(step1.json()["two_step_required"] == true);
    CHECK_FALSE(step1.json().contains("access_token"));
    const std::string ticket = step1.json()["two_step_token"].get<std::string>();
    CHECK(t.call("POST", "/api/v1/auth/login/two-step", "",
                 R"({"two_step_token":")" + ticket + R"(","code":"bad-code-xx"})").status == 401);
    auto step2 = t.call("POST", "/api/v1/auth/login/two-step", "",
                        R"({"two_step_token":")" + ticket + R"(","code":")" + recovery + R"("})");
    REQUIRE(step2.status == 200);
    jwt = step2.json()["access_token"].get<std::string>();
    CHECK(step2.json()["user"]["two_step_enabled"] == true);

    // Members can't use the admin routes.
    CHECK(t.call("DELETE", "/api/v1/admin/users/" + std::to_string(t.memberId) + "/two-step", jwt).status == 403);
    CHECK(t.call("POST", "/api/v1/admin/sessions/revoke-all", jwt).status == 403);

    // Admin reset turns it off and signs the member out.
    auto admin = t.login("_2faroute_admin");
    REQUIRE(admin.status == 200);
    const std::string adminJwt = admin.json()["access_token"].get<std::string>();
    CHECK(t.call("DELETE", "/api/v1/admin/users/999999999/two-step", adminJwt).status == 404);
    CHECK(t.call("DELETE", "/api/v1/admin/users/" + std::to_string(t.memberId) + "/two-step", adminJwt).status == 204);
    CHECK(t.call("GET", "/api/v1/users/me", jwt).status == 401);

    // My own sign-out-everywhere ends my sessions too.
    CHECK(t.call("POST", "/api/v1/admin/users/" + std::to_string(t.memberId) + "/sessions/revoke", adminJwt).status == 200);
    auto mine = t.call("POST", "/api/v1/users/me/sessions/revoke-all", adminJwt);
    REQUIRE(mine.status == 200);
    CHECK(mine.json()["sessions_ended"].get<int>() >= 1);
    CHECK(t.call("GET", "/api/v1/users/me", adminJwt).status == 401);
}

TEST_CASE("Sessions: a token made right after sign out everywhere still works", "[two_step]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    TwoStepDb t;
    auto before = t.auth.createAccessToken(t.userId, "member");
    auto mediaBefore = t.auth.createMediaToken(t.userId, "member");
    REQUIRE(t.auth.validateMediaToken(mediaBefore));
    t.auth.revokeAllSessions(t.userId);
    CHECK_FALSE(t.auth.validateMediaToken(mediaBefore));  // media links end too
    CHECK(t.auth.validateMediaToken(t.auth.createMediaToken(t.userId, "member")));
    auto after = t.auth.issueTokens(t.userId, "member");  // same second, later millisecond
    CHECK_FALSE(t.auth.validateAccessToken(before));
    CHECK(t.auth.validateAccessToken(after.first));
    CHECK(t.auth.refreshSession(after.second).isOk());
}

TEST_CASE("Audit A-2: browsers get the refresh token only as a cookie", "[two_step]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = twoStepApp();
    const std::string body = R"({"username_or_email":"_2faroute_admin","password":"RoutePass123!"})";

    auto app = t.call("POST", "/api/v1/auth/login", "", body);  // phone app: no Origin
    REQUIRE(app.status == 200);
    CHECK(app.json().contains("refresh_token"));

    auto web = t.call("POST", "/api/v1/auth/login", "", body, "Origin: http://localhost:3000\r\n");
    REQUIRE(web.status == 200);
    CHECK(web.json().contains("access_token"));
    CHECK_FALSE(web.json().contains("refresh_token"));

    auto fetch = t.call("POST", "/api/v1/auth/login", "", body, "Sec-Fetch-Mode: cors\r\n");
    REQUIRE(fetch.status == 200);
    CHECK_FALSE(fetch.json().contains("refresh_token"));

    const std::string refresh = app.json()["refresh_token"].get<std::string>();
    auto renewed = t.call("POST", "/api/v1/auth/refresh", "",
                          R"({"refresh_token":")" + refresh + R"("})",
                          "Origin: http://localhost:3000\r\n");
    REQUIRE(renewed.status == 200);
    CHECK_FALSE(renewed.json().contains("refresh_token"));
}

TEST_CASE("Audit A-17: a new password signs out every other session", "[two_step]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = twoStepApp();
    auto other = t.login("_2faroute_admin");
    auto self = t.login("_2faroute_admin");
    REQUIRE(other.status == 200);
    REQUIRE(self.status == 200);
    const std::string otherJwt = other.json()["access_token"].get<std::string>();
    const std::string otherRefresh = other.json()["refresh_token"].get<std::string>();
    const std::string jwt = self.json()["access_token"].get<std::string>();

    auto changed = t.call("PUT", "/api/v1/users/me/password", jwt,
                          R"({"current_password":"RoutePass123!","new_password":"RoutePass123!new"})");
    REQUIRE(changed.status == 200);
    const std::string fresh = changed.json()["access_token"].get<std::string>();
    CHECK(changed.json().contains("refresh_token"));

    CHECK(t.call("GET", "/api/v1/users/me", otherJwt).status == 401);
    CHECK(t.call("GET", "/api/v1/users/me", jwt).status == 401);
    CHECK(t.call("POST", "/api/v1/auth/refresh", "",
                 R"({"refresh_token":")" + otherRefresh + R"("})").status == 401);
    CHECK(t.call("GET", "/api/v1/users/me", fresh).status == 200);

    // Put it back for the other route tests.
    REQUIRE(t.call("PUT", "/api/v1/users/me/password", fresh,
                   R"({"current_password":"RoutePass123!new","new_password":"RoutePass123!"})").status == 200);
}

TEST_CASE("Audit A-17: changing the email needs the current password", "[two_step]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = twoStepApp();
    auto self = t.login("_2faroute_member");
    REQUIRE(self.status == 200);
    const std::string jwt = self.json()["access_token"].get<std::string>();

    // Same email as now (the forms always send it): no password needed.
    CHECK(t.call("PUT", "/api/v1/users/me", jwt,
                 R"({"display_name":"Member","email":"_2faroute_member@test.com"})").status == 200);
    // A new email without, or with a wrong, current password is refused.
    CHECK(t.call("PUT", "/api/v1/users/me", jwt, R"({"email":"_2faroute_new@test.com"})").status == 400);
    CHECK(t.call("PUT", "/api/v1/users/me", jwt,
                 R"({"email":"_2faroute_new@test.com","current_password":"wrong-password-1"})").status == 400);
    auto moved = t.call("PUT", "/api/v1/users/me", jwt,
                        R"({"email":"_2faroute_new@test.com","current_password":"RoutePass123!"})");
    REQUIRE(moved.status == 200);
    CHECK(moved.json()["email"] == "_2faroute_new@test.com");
    REQUIRE(t.call("PUT", "/api/v1/users/me", jwt,
                   R"({"email":"_2faroute_member@test.com","current_password":"RoutePass123!"})").status == 200);
}

// ─── Fix round 4 (sessions) ──────────────────────────────────

namespace {
std::string setCookieOf(const Resp& r) {
    auto p = r.head.find("Set-Cookie: ");
    return p == std::string::npos ? "" : r.head.substr(p, r.head.find("\r\n", p) - p);
}
}  // namespace

TEST_CASE("Sessions: Secure cookie flag ignores X-Forwarded-Proto from an untrusted peer (E6)",
          "[two_step][sessions]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = twoStepApp();
    const std::string fwd = "X-Forwarded-Proto: https\r\n";  // sent by 10.8.0.1, not a proxy

    auto login = t.login("_2faroute_member");
    REQUIRE(login.status == 200);
    std::string jwt = login.json()["access_token"].get<std::string>();
    auto changed = t.call("PUT", "/api/v1/users/me/password", jwt,
                          R"({"current_password":"RoutePass123!","new_password":"RoutePass456!"})", fwd);
    REQUIRE(changed.status == 200);
    CHECK(setCookieOf(changed).find("refresh_token=") != std::string::npos);
    CHECK(setCookieOf(changed).find("Secure") == std::string::npos);
    jwt = changed.json()["access_token"].get<std::string>();
    auto back = t.call("PUT", "/api/v1/users/me/password", jwt,
                       R"({"current_password":"RoutePass456!","new_password":"RoutePass123!"})");
    REQUIRE(back.status == 200);
    jwt = back.json()["access_token"].get<std::string>();

    auto revoked = t.call("POST", "/api/v1/users/me/sessions/revoke-all", jwt, "", fwd);
    REQUIRE(revoked.status == 200);
    CHECK(setCookieOf(revoked).find("Max-Age=0") != std::string::npos);
    CHECK(setCookieOf(revoked).find("Secure") == std::string::npos);
}

TEST_CASE("Sessions: sign out everywhere calls the socket hook for every caller (T1)",
          "[two_step][sessions]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = twoStepApp();
    std::vector<int> seen;
    t.app.authService->setSignedOutEverywhereHook([&seen](int uid) { seen.push_back(uid); });

    auto login = t.login("_2faroute_member");
    REQUIRE(login.status == 200);
    const std::string jwt = login.json()["access_token"].get<std::string>();
    REQUIRE(t.call("POST", "/api/v1/users/me/sessions/revoke-all", jwt).status == 200);
    // Password change and admin sign-outs go through the same revokeAllSessions.
    t.app.authService->revokeAllSessions(t.adminId);
    t.app.authService->setSignedOutEverywhereHook(nullptr);
    REQUIRE(seen.size() == 2);
    CHECK(seen[0] == t.memberId);
    CHECK(seen[1] == t.adminId);
}
