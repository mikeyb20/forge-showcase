#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#include "auth/AuthService.h"
#include "auth/LoginLockout.h"
#include "auth/PasswordBudget.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Constants.h"
#include "util/Crypto.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge::test;
using forge::LoginLockout;
using std::chrono::seconds;

namespace {

LoginLockout::Config smallConfig() {
    LoginLockout::Config c;
    c.threshold = 3;
    c.baseSeconds = 10;
    c.maxSeconds = 60;
    c.resetSeconds = 100;
    c.maxEntries = 4;
    return c;
}

const LoginLockout::Clock::time_point T0 = LoginLockout::Clock::time_point{} + std::chrono::hours(1);

} // namespace

// ─── LoginLockout (pure) ─────────────────────────────────────

TEST_CASE("N5 lockout: no lock under the threshold, then base, doubling, capped", "[auth][lockout]") {
    LoginLockout l(smallConfig());
    CHECK(l.recordFailure("k", false, T0) == 0);
    CHECK(l.recordFailure("k", false, T0) == 0);
    CHECK(l.lockedFor("k", T0) == 0);
    CHECK(l.recordFailure("k", false, T0) == 10);
    CHECK(l.lockedFor("k", T0) == 10);
    CHECK(l.lockedFor("k", T0 + seconds(4)) == 6);
    CHECK(l.lockedFor("k", T0 + seconds(10)) == 0);
    CHECK(l.recordFailure("k", false, T0 + seconds(11)) == 20);
    CHECK(l.recordFailure("k", false, T0 + seconds(40)) == 40);
    CHECK(l.recordFailure("k", false, T0 + seconds(90)) == 60);   // capped
    CHECK(l.recordFailure("k", false, T0 + seconds(160)) == 60);
    CHECK(l.lockedFor("other", T0) == 0);
}

TEST_CASE("N5 lockout: success clears the key", "[auth][lockout]") {
    LoginLockout l(smallConfig());
    for (int i = 0; i < 3; i++) l.recordFailure("k", false, T0);
    REQUIRE(l.lockedFor("k", T0) > 0);
    l.recordSuccess("k");
    CHECK(l.lockedFor("k", T0) == 0);
    CHECK(l.recordFailure("k", false, T0) == 0);
}

TEST_CASE("N5 lockout: failures older than resetSeconds are forgotten", "[auth][lockout]") {
    LoginLockout l(smallConfig());
    l.recordFailure("k", false, T0);
    l.recordFailure("k", false, T0);
    // Third failure long after the second starts a fresh count.
    CHECK(l.recordFailure("k", false, T0 + seconds(101)) == 0);
}

TEST_CASE("N5 lockout: threshold 0 turns it off", "[auth][lockout]") {
    auto c = smallConfig();
    c.threshold = 0;
    LoginLockout l(c);
    for (int i = 0; i < 20; i++) CHECK(l.recordFailure("k", true, T0) == 0);
    CHECK(l.lockedFor("k", T0) == 0);
    CHECK(l.size() == 0);
}

TEST_CASE("N5 lockout: table is bounded; known accounts are still tracked", "[auth][lockout]") {
    LoginLockout l(smallConfig());  // maxEntries 4
    for (int i = 0; i < 4; i++) l.recordFailure("name:" + std::to_string(i), false, T0);
    REQUIRE(l.size() == 4);
    l.recordFailure("name:extra", false, T0);
    CHECK(l.size() == 4);  // skipped: nothing old enough to sweep
    l.recordFailure("id:1", true, T0);
    CHECK(l.size() == 5);
    // Once the old entries age out, cleanup frees room.
    l.cleanup(T0 + seconds(101));
    CHECK(l.size() == 0);
}

TEST_CASE("N5 lockout: cleanup keeps locked keys", "[auth][lockout]") {
    auto c = smallConfig();
    c.maxSeconds = 1000;
    c.resetSeconds = 1;
    LoginLockout l(c);
    for (int i = 0; i < 8; i++) l.recordFailure("k", false, T0);  // 10 * 2^5 = 320 s
    l.cleanup(T0 + seconds(50));
    CHECK(l.lockedFor("k", T0 + seconds(50)) > 0);
    l.cleanup(T0 + seconds(400));
    CHECK(l.size() == 0);
}

// ─── AuthService::login with lockout (DB) ───────────────────

namespace {

forge::Config lockoutAuthConfig() {
    auto config = makeAuthTestConfig("test_jwt_secret_lockout");
    config.set("login_lockout_threshold", "3");
    config.set("login_lockout_base_seconds", "30");
    return config;
}

void setupLockoutUser(forge::Database& db) {
    db.executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_locktest_%')");
    db.executeRaw("DELETE FROM users WHERE username LIKE '_locktest_%'");
    db.execute(
        "INSERT INTO users (username, email, password_hash, role) "
        "VALUES ('_locktest_user', '_locktest_user@test.com', $1, 'member')",
        {forge::Crypto::hashPassword("LockPass123!")});
}

void cleanupLockoutUser(forge::Database& db) {
    db.executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_locktest_%')");
    db.executeRaw("DELETE FROM users WHERE username LIKE '_locktest_%'");
}

} // namespace

TEST_CASE("Login: wrong passwords lock that address only; the owner signs in from another (S-05)",
          "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = lockoutAuthConfig();
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);

    const std::string attacker = "10.9.0.66";
    for (int i = 0; i < 3; i++) {
        auto r = auth.login("_locktest_user", "WrongPass123!", attacker);
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::Unauthorized);
    }
    // Locked at the attacker's address: even the right password, with Retry-After.
    auto locked = auth.login("_locktest_user", "LockPass123!", attacker);
    REQUIRE(locked.isErr());
    CHECK(locked.error().code == forge::ErrorCode::TooManyRequests);
    CHECK(locked.error().retryAfterSeconds > 0);
    CHECK(locked.error().retryAfterSeconds <= 30);
    // The email names the same account, so it is locked there as well.
    auto byEmail = auth.login("_locktest_user@test.com", "LockPass123!", attacker);
    REQUIRE(byEmail.isErr());
    CHECK(byEmail.error().code == forge::ErrorCode::TooManyRequests);
    // The owner's phone, another address: signs in.
    CHECK(auth.login("_locktest_user", "LockPass123!", "10.9.0.7").isOk());

    cleanupLockoutUser(db);
}

TEST_CASE("Login: over the account ceiling, no two-step means one try a minute, not a lock (S-05)",
          "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = lockoutAuthConfig();
    config.set("login_ceiling_failures", "4");
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);

    // Five addresses, one wrong try each: no address is locked, the account is over 4.
    for (int i = 0; i < 5; i++) {
        auto r = auth.login("_locktest_user", "WrongPass123!", "10.8.0." + std::to_string(i));
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::Unauthorized);
    }
    CHECK(auth.accountCeiling().over("id:" + std::to_string(
        db.queryOne("SELECT id FROM users WHERE username = '_locktest_user'")->getInt("id"))));
    // The next try goes ahead (and is wrong); the one after it, from anywhere, waits.
    CHECK(auth.login("_locktest_user", "WrongPass123!", "10.8.0.50").error().code ==
          forge::ErrorCode::Unauthorized);
    auto slowed = auth.login("_locktest_user", "LockPass123!", "10.8.0.51");
    REQUIRE(slowed.isErr());
    CHECK(slowed.error().code == forge::ErrorCode::TooManyRequests);
    CHECK(slowed.error().retryAfterSeconds > 0);
    CHECK(slowed.error().retryAfterSeconds <= 60);
    // Other accounts are untouched.
    CHECK(auth.login("_locktest_nobody", "WrongPass123!", "10.8.0.51").error().code ==
          forge::ErrorCode::Unauthorized);

    cleanupLockoutUser(db);
}

TEST_CASE("AccountCeiling: over past the threshold inside the window; delay between tries (S-05)",
          "[auth][lockout]") {
    using forge::AccountCeiling;
    using std::chrono::seconds;
    const auto t0 = AccountCeiling::Clock::now();
    AccountCeiling::Config c;
    c.threshold = 3;
    c.windowSeconds = 100;
    c.delaySeconds = 60;
    AccountCeiling ceiling(c);
    for (int i = 0; i < 3; i++) ceiling.recordFailure("a", t0);
    CHECK_FALSE(ceiling.over("a", t0));
    CHECK(ceiling.waitFor("a", t0) == 0);
    ceiling.recordFailure("a", t0 + seconds(1));
    CHECK(ceiling.over("a", t0 + seconds(1)));
    CHECK(ceiling.waitFor("a", t0 + seconds(1)) == 0);  // first try goes ahead
    ceiling.recordTry("a", t0 + seconds(1));
    CHECK(ceiling.waitFor("a", t0 + seconds(31)) == 30);
    CHECK(ceiling.waitFor("a", t0 + seconds(61)) == 0);
    CHECK_FALSE(ceiling.over("b", t0));
    // The window slides: the first three failures age out.
    CHECK_FALSE(ceiling.over("a", t0 + seconds(100)));
    ceiling.cleanup(t0 + seconds(200));
    CHECK(ceiling.size() == 0);
    AccountCeiling::Config off;
    off.threshold = 0;
    AccountCeiling none(off);
    for (int i = 0; i < 10; i++) none.recordFailure("a", t0);
    CHECK_FALSE(none.over("a", t0));
}

TEST_CASE("Login: the name is trimmed and matched ignoring case; the password as typed (E2, E3)",
          "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = lockoutAuthConfig();
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);

    CHECK(auth.login("_Locktest_user ", "LockPass123!", "10.6.0.1").isOk());
    CHECK(auth.login("  _LOCKTEST_USER@Test.COM\t", "LockPass123!", "10.6.0.1").isOk());
    // The password is not trimmed or folded.
    CHECK(auth.login("_locktest_user", "LockPass123! ", "10.6.0.1").isErr());
    CHECK(auth.login("_locktest_user", "lockpass123!", "10.6.0.1").isErr());
    // A password stored with a trailing newline (before E3) still signs in as typed.
    db.execute("UPDATE users SET password_hash = $1 WHERE username = '_locktest_user'",
               {forge::Crypto::hashPassword("LockPass123!\n")});
    CHECK(auth.login("_locktest_user", "LockPass123!\n", "10.6.0.2").isOk());

    cleanupLockoutUser(db);
}

TEST_CASE("Signup: a name or email differing only in case is taken (E2)", "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = lockoutAuthConfig();
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);
    db.executeRaw("INSERT INTO invite_codes (code, created_by) SELECT '_locktest_inv', id FROM users "
                  "WHERE username = '_locktest_user'");

    auto name = auth.signup(" _LockTest_User ", "_locktest_x@test.com", "LongEnough123!",
                            "_locktest_inv");
    REQUIRE(name.isErr());
    CHECK(name.error().code == forge::ErrorCode::Conflict);
    auto email = auth.signup("_locktest_x", "_LOCKTEST_USER@test.com ", "LongEnough123!",
                             "_locktest_inv");
    REQUIRE(email.isErr());
    CHECK(email.error().code == forge::ErrorCode::Conflict);
    const int self = db.queryOne("SELECT id FROM users WHERE username = '_locktest_user'")->getInt("id");
    CHECK(auth.emailTaken(" _LockTest_User@TEST.com", self + 100000));
    CHECK_FALSE(auth.emailTaken("_LockTest_User@TEST.com", self));

    // Stored trimmed, as typed otherwise.
    auto ok = auth.signup(" _locktest_New ", " _locktest_new@test.com ", "LongEnough123!",
                          "_locktest_inv");
    REQUIRE(ok.isOk());
    CHECK(ok.value().user["username"] == "_locktest_New");
    CHECK(ok.value().user["email"] == "_locktest_new@test.com");

    db.executeRaw("DELETE FROM invite_codes WHERE code = '_locktest_inv'");
    cleanupLockoutUser(db);
}

TEST_CASE("Passwords: counted in characters, 12 to 256, no trailing line break (E3)",
          "[auth][lockout]") {
    using forge::AuthService;
    CHECK_FALSE(AuthService::passwordProblem("twelve-chars"));
    CHECK(AuthService::passwordProblem("eleven-char") ==
          std::optional<std::string>("Password must be at least 12 characters"));
    // 4 emoji are 16 bytes but 4 characters.
    const std::string emoji = "\xF0\x9F\x94\x91";
    CHECK(AuthService::passwordProblem(emoji + emoji + emoji + emoji).has_value());
    std::string twelveEmoji;
    for (int i = 0; i < 12; i++) twelveEmoji += emoji;
    CHECK_FALSE(AuthService::passwordProblem(twelveEmoji));
    // 256 characters is the most, even when they are 4 bytes each.
    std::string max;
    for (int i = 0; i < 256; i++) max += emoji;
    CHECK_FALSE(AuthService::passwordProblem(max));
    CHECK(AuthService::passwordProblem(max + "x") ==
          std::optional<std::string>("Password must be at most 256 characters"));
    CHECK(AuthService::passwordProblem(std::string(1 << 20, 'a')).has_value());
    CHECK(AuthService::passwordProblem("twelve-chars\n", "New password") ==
          std::optional<std::string>("New password must not end with a line break"));
    CHECK(AuthService::passwordProblem("twelve-chars\r\n").has_value());
    CHECK_FALSE(AuthService::passwordProblem("twelve\nchars"));
}
TEST_CASE("N5 login: a success resets the failure count", "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = lockoutAuthConfig();
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);

    auth.login("_locktest_user", "WrongPass123!");
    auth.login("_locktest_user", "WrongPass123!");
    REQUIRE(auth.login("_locktest_user", "LockPass123!").isOk());
    auth.login("_locktest_user", "WrongPass123!");
    auth.login("_locktest_user", "WrongPass123!");
    CHECK(auth.login("_locktest_user", "LockPass123!").isOk());

    cleanupLockoutUser(db);
}

TEST_CASE("N5 login: an unknown name locks the same way as a real account", "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = lockoutAuthConfig();
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);

    for (int i = 0; i < 3; i++) {
        auto r = auth.login("_locktest_nobody", "WrongPass123!");
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::Unauthorized);
        CHECK(r.error().message == "Invalid credentials");
    }
    // Case variants share the count.
    auto locked = auth.login("_LOCKTEST_NOBODY ", "WrongPass123!");
    REQUIRE(locked.isErr());
    CHECK(locked.error().code == forge::ErrorCode::TooManyRequests);
    // Other accounts are untouched.
    CHECK(auth.login("_locktest_user", "LockPass123!").isOk());

    cleanupLockoutUser(db);
}

TEST_CASE("N4 login: failed logins are logged at info with the client IP, never the password", "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = lockoutAuthConfig();
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);

    const std::string logFile = "/tmp/forge_test_login_lockout.log";
    std::filesystem::remove(logFile);
    forge::Logger::setOutputFile(logFile);
    forge::Logger::setLevel(forge::Logger::Level::INFO);
    forge::Logger::setEnabledCategories("all");

    auth.login("_locktest_user", "SecretGuess-777", "203.0.113.7");
    auth.login("_locktest_ghost", "SecretGuess-888", "203.0.113.8");

    forge::Logger::closeOutputFile();
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    std::ifstream in(logFile);
    std::stringstream buf;
    buf << in.rdbuf();
    const std::string log = buf.str();
    std::filesystem::remove(logFile);

    CHECK(log.find("\"Login failed\"") != std::string::npos);
    CHECK(log.find("\"INFO\"") != std::string::npos);
    CHECK(log.find("203.0.113.7") != std::string::npos);
    CHECK(log.find("203.0.113.8") != std::string::npos);
    CHECK(log.find("bad_password") != std::string::npos);
    CHECK(log.find("unknown_user") != std::string::npos);
    CHECK(log.find("SecretGuess") == std::string::npos);
    CHECK(log.find("_locktest_ghost") == std::string::npos);

    cleanupLockoutUser(db);
}

TEST_CASE("N5 login: unknown user and wrong password take about the same time", "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_jwt_secret_lockout");
    config.set("login_lockout_threshold", "0");
    forge::Database db(config);
    setupLockoutUser(db);
    forge::AuthService auth(db, config);

    auto timeIt = [&](const std::string& who) {
        auto start = std::chrono::steady_clock::now();
        for (int i = 0; i < 3; i++) auth.login(who, "WrongPass123!");
        return std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    };
    timeIt("_locktest_user");  // warm up
    double known = timeIt("_locktest_user");
    double unknown = timeIt("_locktest_nobody");
    // Both paths do one Argon2 check; a skipped hash would be ~10x faster.
    CHECK(unknown > known * 0.4);
    CHECK(known > unknown * 0.4);

    cleanupLockoutUser(db);
}

TEST_CASE("N6 signup: new passwords need 12 characters", "[auth][lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    STATIC_REQUIRE(forge::constants::MIN_PASSWORD_LENGTH == 12);
    auto config = lockoutAuthConfig();
    forge::Database db(config);
    forge::AuthService auth(db, config);
    // Length is checked before the invite, so no invite is needed here.
    auto r = auth.signup("_locktest_new", "_locktest_new@test.com", "Elevenchars", "none");
    REQUIRE(r.isErr());
    CHECK(r.error().code == forge::ErrorCode::BadRequest);
    CHECK(r.error().message == "Password must be at least 12 characters");
}

// ─── Server-wide password-check cap (audit A-18 stopgap) ─────


TEST_CASE("PasswordBudget: bursts up to the cap, refills over time; 0 = off", "[login_lockout]") {
    using forge::PasswordBudget;
    const auto t0 = PasswordBudget::Clock::now();
    PasswordBudget b(3);
    CHECK(b.take(t0));
    CHECK(b.take(t0));
    CHECK(b.take(t0));
    CHECK_FALSE(b.take(t0));
    CHECK_FALSE(b.take(t0 + std::chrono::milliseconds(200)));  // 0.6 of a check back
    CHECK(b.take(t0 + std::chrono::milliseconds(400)));        // 1.2 back
    CHECK(b.take(t0 + std::chrono::seconds(10)));               // refilled, capped at 3
    CHECK(b.take(t0 + std::chrono::seconds(10)));
    CHECK(b.take(t0 + std::chrono::seconds(10)));
    CHECK_FALSE(b.take(t0 + std::chrono::seconds(10)));

    PasswordBudget off(0);
    for (int i = 0; i < 100; ++i) CHECK(off.take(t0));
}

TEST_CASE("PasswordBudget: over the cap, login answers 429 + Retry-After before any hashing",
          "[login_lockout]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_jwt_secret_pw_budget");
    config.set("password_checks_per_second", "2");
    config.set("login_lockout_threshold", "0");
    forge::Database db(config);
    forge::AuthService auth(db, config);

    CHECK(auth.login("_pwbudget_nobody", "whatever-password-1").error().code ==
          forge::ErrorCode::Unauthorized);
    CHECK(auth.login("_pwbudget_nobody", "whatever-password-1").error().code ==
          forge::ErrorCode::Unauthorized);
    auto busy = auth.login("_pwbudget_nobody", "whatever-password-1");
    REQUIRE(busy.isErr());
    CHECK(busy.error().code == forge::ErrorCode::TooManyRequests);
    CHECK(busy.error().retryAfterSeconds == 1);
}
