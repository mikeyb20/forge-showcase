#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include "db/Database.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge::test;

TEST_CASE("Database pool with no connection string", "[database]") {
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    forge::Config config;
    forge::Database db(config);
    REQUIRE_FALSE(db.isConnected());
    REQUIRE(db.poolSize() == 0);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Database pool with bad connection string", "[database]") {
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    forge::Config config;
    config.set("db_connection", "host=192.0.2.1 port=1 dbname=nonexistent connect_timeout=1");
    config.set("db_pool_size", "1");
    forge::Database db(config);
    REQUIRE_FALSE(db.isConnected());
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Database pool initialization", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig(3);
    forge::Database db(config);
    REQUIRE(db.isConnected());
    REQUIRE(db.poolSize() == 3);
}

TEST_CASE("Database query SELECT 1", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    auto row = db.queryOne("SELECT 1 AS num");
    REQUIRE(row.has_value());
    REQUIRE(row->getInt("num") == 1);
}

TEST_CASE("Database parameterized query", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    auto row = db.queryOne("SELECT $1::text AS name, $2::int AS age",
                           {"alice", "30"});
    REQUIRE(row.has_value());
    REQUIRE(row->get("name") == "alice");
    REQUIRE(row->getInt("age") == 30);
}

TEST_CASE("Database query multiple rows", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    auto rows = db.query("SELECT generate_series(1,3) AS n");
    REQUIRE(rows.size() == 3);
    REQUIRE(rows[0].getInt("n") == 1);
    REQUIRE(rows[1].getInt("n") == 2);
    REQUIRE(rows[2].getInt("n") == 3);
}

TEST_CASE("Database query empty result", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    auto rows = db.query("SELECT 1 WHERE false");
    REQUIRE(rows.empty());
}

TEST_CASE("Database NULL handling", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    auto row = db.queryOne("SELECT NULL::text AS val");
    REQUIRE(row.has_value());
    REQUIRE(row->isNull("val"));
    REQUIRE_FALSE(row->getOptional("val").has_value());
}

TEST_CASE("Database execute and affected rows", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    db.executeRaw("CREATE TEMP TABLE _test_exec(id serial, name text)");
    int affected = db.execute("INSERT INTO _test_exec(name) VALUES($1)", {"test"});
    REQUIRE(affected == 1);
    auto row = db.queryOne("SELECT count(*)::int AS cnt FROM _test_exec");
    REQUIRE(row.has_value());
    REQUIRE(row->getInt("cnt") == 1);
}

TEST_CASE("Database executeRaw multi-statement", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    bool ok = db.executeRaw(
        "CREATE TEMP TABLE _test_raw(id int); "
        "INSERT INTO _test_raw VALUES(42);"
    );
    REQUIRE(ok);
    auto row = db.queryOne("SELECT id FROM _test_raw");
    REQUIRE(row.has_value());
    REQUIRE(row->getInt("id") == 42);
}

TEST_CASE("Database bad query throws", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    REQUIRE_THROWS_AS(db.query("SELECT * FROM _nonexistent_table_xyz_123"), std::runtime_error);
}

TEST_CASE("Database pool checkout/return", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig(2);
    forge::Database db(config);
    REQUIRE(db.poolSize() == 2);
    {
        auto guard = db.acquire();
        REQUIRE(static_cast<bool>(guard));
        REQUIRE(db.poolSize() == 1);
    }
    REQUIRE(db.poolSize() == 2);
}

TEST_CASE("Database connection guard RAII", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    forge::Database db(config);
    REQUIRE(db.poolSize() == 1);
    {
        auto guard = db.acquire();
        REQUIRE(static_cast<bool>(guard));
        REQUIRE(db.poolSize() == 0);
    }
    REQUIRE(db.poolSize() == 1);
}

TEST_CASE("Database pool exhaustion timeout", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    auto config = makeTestDbConfig();
    config.set("db_acquire_timeout_ms", "100");
    forge::Database db(config);

    auto guard1 = db.acquire();
    REQUIRE(static_cast<bool>(guard1));
    REQUIRE(db.poolSize() == 0);

    auto guard2 = db.acquire();
    REQUIRE_FALSE(static_cast<bool>(guard2));
}

// ─── Prepared hot queries (fix-list item 21, 1h) ─────────────────────────────

TEST_CASE("Database queryPrepared gives the same rows as query", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Database db(makeTestDbConfig(1));
    const std::string sql = "SELECT g AS n, $1::text || g AS label FROM generate_series(1, $2::int) g ORDER BY g";
    for (int run = 0; run < 3; ++run) {  // first call prepares, later ones reuse
        auto a = db.query(sql, {"x", "5"});
        auto b = db.queryPrepared("test_series", sql, {"x", "5"});
        REQUIRE(a.size() == 5);
        REQUIRE(b.size() == a.size());
        for (size_t i = 0; i < a.size(); ++i) {
            CHECK(a[i].getInt("n") == b[i].getInt("n"));
            CHECK(a[i].get("label") == b[i].get("label"));
        }
    }
    auto one = db.queryOnePrepared("test_one", "SELECT $1::int + 1 AS v WHERE $1::int > 0", {"41"});
    REQUIRE(one.has_value());
    CHECK(one->getInt("v") == 42);
    CHECK_FALSE(db.queryOnePrepared("test_one", "SELECT $1::int + 1 AS v WHERE $1::int > 0", {"-1"}).has_value());
}

TEST_CASE("Database queryPrepared prepares again after the server forgot the statement",
          "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Database db(makeTestDbConfig(1));  // one connection, so every call shares it
    REQUIRE(db.queryOnePrepared("test_forget", "SELECT $1::int AS v", {"7"})->getInt("v") == 7);
    REQUIRE(db.executeRaw("DEALLOCATE ALL"));  // as a pooler or DISCARD ALL would
    CHECK(db.queryOnePrepared("test_forget", "SELECT $1::int AS v", {"8"})->getInt("v") == 8);
}

TEST_CASE("Database queryPrepared prepares again after a reconnect", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    forge::Database db(makeTestDbConfig(1));
    forge::Database admin(makeTestDbConfig(1));
    REQUIRE(db.queryOnePrepared("test_reconnect", "SELECT $1::int AS v", {"1"})->getInt("v") == 1);
    auto pid = db.queryOne("SELECT pg_backend_pid() AS pid");
    REQUIRE(pid.has_value());
    admin.query("SELECT pg_terminate_backend($1::int)", {pid->get("pid")});

    // The call that meets the dead backend fails, as any query would; the pool then resets
    // the connection and the statement is prepared again on the new session.
    bool recovered = false;
    for (int i = 0; i < 5 && !recovered; ++i) {
        try {
            recovered = db.queryOnePrepared("test_reconnect", "SELECT $1::int AS v", {"2"})->getInt("v") == 2;
        } catch (const std::runtime_error&) {
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
    }
    CHECK(recovered);
    auto newPid = db.queryOne("SELECT pg_backend_pid() AS pid");
    CHECK(newPid->get("pid") != pid->get("pid"));
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Database queryPrepared from many threads over the pool", "[database][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Database db(makeTestDbConfig(3));
    std::atomic<int> wrong{0}, done{0};
    std::vector<std::thread> threads;
    for (int t = 0; t < 8; ++t) {
        threads.emplace_back([&, t] {
            for (int i = 0; i < 100; ++i) {
                int v = t * 1000 + i;
                auto row = db.queryOnePrepared("test_threads", "SELECT $1::int * 2 AS v", {std::to_string(v)});
                if (!row || row->getInt("v") != v * 2) ++wrong;
                ++done;
            }
        });
    }
    for (auto& th : threads) th.join();
    CHECK(done == 800);
    CHECK(wrong == 0);
}
