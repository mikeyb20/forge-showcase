#include <catch2/catch_test_macros.hpp>

#include <memory>

#include "core/AppContext.h"
#include "db/Database.h"
#include "util/Config.h"
#include "test_helpers.h"

using forge::AppContext;
using forge::Config;
using forge::Database;
using namespace forge::test;  // ensureCryptoInit, canConnectToTestDb, makeTestDbConfig

// A pool_size=1 Database whose session has an EMPTY temp `users` table shadowing
// the real one — so bootstrapAdmin's global COUNT==0 create-path can be tested in
// isolation on the shared dev DB. The temp table is auto-dropped at session close,
// leaving the real users table untouched.
static AppContext makeCtxWithEmptyUsers() {
    AppContext ctx;
    ctx.db = std::make_unique<Database>(makeTestDbConfig(1));
    ctx.db->executeRaw(
        "CREATE TEMP TABLE users (username text, email text, password_hash text, role text)");
    return ctx;
}

static Config bootstrapConfig(const std::string& password = "BootstrapPass123!") {
    Config c;
    c.set("bootstrap_admin_username", "rootadmin");
    c.set("bootstrap_admin_email", "root@example.com");
    c.set("bootstrap_admin_password", password);
    return c;
}

TEST_CASE("bootstrapAdmin creates one admin on an empty users table", "[bootstrap][db_required]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto ctx = makeCtxWithEmptyUsers();
    ctx.bootstrapAdmin(bootstrapConfig());

    auto row = ctx.db->queryOne("SELECT username, email, role, password_hash FROM users");
    REQUIRE(row.has_value());
    REQUIRE(row->get("username") == "rootadmin");
    REQUIRE(row->get("email") == "root@example.com");
    REQUIRE(row->get("role") == "admin");
    REQUIRE_FALSE(row->get("password_hash").empty());          // stored hashed
    REQUIRE(row->get("password_hash") != "BootstrapPass123!"); // not plaintext
    REQUIRE(ctx.db->queryOne("SELECT COUNT(*) AS n FROM users")->getInt("n") == 1);
}

TEST_CASE("bootstrapAdmin is a no-op when a user already exists", "[bootstrap][db_required]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto ctx = makeCtxWithEmptyUsers();
    ctx.db->execute("INSERT INTO users (username,email,password_hash,role) "
                    "VALUES ('existing','e@x.com','h','member')");
    ctx.bootstrapAdmin(bootstrapConfig());

    REQUIRE(ctx.db->queryOne("SELECT COUNT(*) AS n FROM users")->getInt("n") == 1);
    REQUIRE_FALSE(ctx.db->queryOne("SELECT 1 FROM users WHERE username='rootadmin'").has_value());
}

TEST_CASE("bootstrapAdmin is a no-op when config is unset", "[bootstrap][db_required]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto ctx = makeCtxWithEmptyUsers();
    ctx.bootstrapAdmin(Config{});  // no bootstrap_admin_* keys
    REQUIRE(ctx.db->queryOne("SELECT COUNT(*) AS n FROM users")->getInt("n") == 0);
}

TEST_CASE("bootstrapAdmin refuses a too-short password", "[bootstrap][db_required]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto ctx = makeCtxWithEmptyUsers();
    ctx.bootstrapAdmin(bootstrapConfig("short"));  // below MIN_PASSWORD_LENGTH
    REQUIRE(ctx.db->queryOne("SELECT COUNT(*) AS n FROM users")->getInt("n") == 0);
}
