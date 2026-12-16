#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <map>
#include <fstream>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <unistd.h>

#include "db/Database.h"
#include "db/Migrations.h"
#include "services/TagService.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge::test;

// ─── Filesystem tests ───────────────────────────────────────

TEST_CASE("Migrations scan files ordered", "[migrations]") {
    std::string dir = "/tmp/forge_test_migrations_ordered";
    std::filesystem::create_directories(dir);

    { std::ofstream f(dir + "/003_third.sql"); f << "SELECT 3;"; }
    { std::ofstream f(dir + "/001_first.sql"); f << "SELECT 1;"; }
    { std::ofstream f(dir + "/002_second.sql"); f << "SELECT 2;"; }

    forge::Config config;
    forge::Database db(config);
    forge::Migrations migrations(db, dir);

    auto files = migrations.scanMigrationFiles();
    REQUIRE(files.size() == 3);

    auto it = files.begin();
    REQUIRE(it->first == 1); REQUIRE(it->second == "001_first.sql"); ++it;
    REQUIRE(it->first == 2); REQUIRE(it->second == "002_second.sql"); ++it;
    REQUIRE(it->first == 3); REQUIRE(it->second == "003_third.sql");

    std::filesystem::remove_all(dir);
}

TEST_CASE("Migrations scan ignores non-SQL files", "[migrations]") {
    std::string dir = "/tmp/forge_test_migrations_nonsql";
    std::filesystem::create_directories(dir);

    { std::ofstream f(dir + "/001_real.sql"); f << "SELECT 1;"; }
    { std::ofstream f(dir + "/002_readme.md"); f << "# readme"; }
    { std::ofstream f(dir + "/003_notes.txt"); f << "notes"; }

    forge::Config config;
    forge::Database db(config);
    forge::Migrations migrations(db, dir);

    auto files = migrations.scanMigrationFiles();
    REQUIRE(files.size() == 1);
    REQUIRE(files.begin()->second == "001_real.sql");

    std::filesystem::remove_all(dir);
}

TEST_CASE("Migrations scan ignores bad prefix", "[migrations]") {
    std::string dir = "/tmp/forge_test_migrations_badprefix";
    std::filesystem::create_directories(dir);

    { std::ofstream f(dir + "/abc_bad.sql"); f << "SELECT 1;"; }
    { std::ofstream f(dir + "/_no_number.sql"); f << "SELECT 1;"; }
    { std::ofstream f(dir + "/001_good.sql"); f << "SELECT 1;"; }

    forge::Config config;
    forge::Database db(config);
    forge::Migrations migrations(db, dir);

    auto files = migrations.scanMigrationFiles();
    REQUIRE(files.size() == 1);
    REQUIRE(files.begin()->second == "001_good.sql");

    std::filesystem::remove_all(dir);
}

TEST_CASE("Migrations scan empty directory", "[migrations]") {
    std::string dir = "/tmp/forge_test_migrations_empty";
    std::filesystem::create_directories(dir);

    forge::Config config;
    forge::Database db(config);
    forge::Migrations migrations(db, dir);

    auto files = migrations.scanMigrationFiles();
    REQUIRE(files.empty());

    std::filesystem::remove_all(dir);
}

TEST_CASE("Migrations scan missing directory", "[migrations]") {
    forge::Config config;
    forge::Database db(config);
    forge::Migrations migrations(db, "/tmp/forge_test_migrations_nonexistent_xyz");

    auto files = migrations.scanMigrationFiles();
    REQUIRE(files.empty());
}

// ─── Database tests ─────────────────────────────────────────
//
// These tests create and drop schema_migrations. They must never touch the
// shared public schema (other tests and the dev server rely on its
// schema_migrations), so each one runs inside a throwaway schema: every
// connection gets search_path=<schema>, and the schema is dropped with
// CASCADE afterwards.

namespace {

std::optional<int> publicSchemaMigrationsCount() {
    forge::Database admin(makeTestDbConfig());
    auto exists = admin.queryOne(
        "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present");
    if (!exists || !exists->getBool("present")) return std::nullopt;
    auto row = admin.queryOne("SELECT count(*)::int AS cnt FROM public.schema_migrations");
    if (!row) return std::nullopt;
    return row->getInt("cnt");
}

class IsolatedMigrationSchema {
public:
    IsolatedMigrationSchema()
        : name_("forge_test_mig_" + std::to_string(::getpid())) {
        forge::Database admin(makeTestDbConfig());
        // Schema name is built from a pid, not user input; identifiers
        // cannot be bound as parameters.
        admin.executeRaw("DROP SCHEMA IF EXISTS " + name_ + " CASCADE; CREATE SCHEMA " + name_);
    }
    ~IsolatedMigrationSchema() {
        forge::Database admin(makeTestDbConfig());
        admin.executeRaw("DROP SCHEMA IF EXISTS " + name_ + " CASCADE");
    }
    IsolatedMigrationSchema(const IsolatedMigrationSchema&) = delete;
    IsolatedMigrationSchema& operator=(const IsolatedMigrationSchema&) = delete;

    // Config whose connections resolve unqualified names only in this schema.
    forge::Config config() const {
        auto config = makeTestDbConfig();
        config.set("db_connection",
                   TEST_DB_CONN + " options='-c search_path=" + name_ + "'");
        return config;
    }
    const std::string& name() const { return name_; }

private:
    std::string name_;
};

} // namespace

TEST_CASE("Migrations run pending on fresh DB", "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());

    std::string dir = "/tmp/forge_test_mig_run_fresh";
    std::filesystem::create_directories(dir);
    {
        std::ofstream f(dir + "/001_create_test.sql");
        f << "CREATE TABLE IF NOT EXISTS _test_mig_fresh (id int);\n"
          << "INSERT INTO schema_migrations (version, name) VALUES (1, '001_create_test.sql');\n";
    }

    forge::Migrations migrations(db, dir);
    migrations.runPending();

    auto row = db.queryOne("SELECT count(*)::int AS cnt FROM schema_migrations WHERE version = 1");
    REQUIRE(row.has_value());
    REQUIRE(row->getInt("cnt") == 1);

    auto check = db.queryOne(
        "SELECT EXISTS(SELECT 1 FROM information_schema.tables "
        "WHERE table_schema = $1 AND table_name = '_test_mig_fresh')::bool AS exists_flag",
        {schema.name()});
    REQUIRE(check.has_value());
    REQUIRE(check->getBool("exists_flag") == true);

    std::filesystem::remove_all(dir);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migrations skips already applied", "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());

    std::string dir = "/tmp/forge_test_mig_skip";
    std::filesystem::create_directories(dir);
    {
        std::ofstream f(dir + "/001_skip_test.sql");
        f << "CREATE TABLE IF NOT EXISTS _test_mig_skip (id serial);\n"
          << "INSERT INTO _test_mig_skip (id) VALUES (1);\n";
    }

    forge::Migrations migrations(db, dir);
    migrations.runPending();
    migrations.runPending();

    auto row = db.queryOne("SELECT count(*)::int AS cnt FROM _test_mig_skip");
    REQUIRE(row.has_value());
    REQUIRE(row->getInt("cnt") == 1);

    std::filesystem::remove_all(dir);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migrations detects new migrations", "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());

    std::string dir = "/tmp/forge_test_mig_new";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    {
        std::ofstream f(dir + "/001_first.sql");
        f << "CREATE TABLE IF NOT EXISTS _test_mig_new1 (id int);\n";
    }

    forge::Migrations migrations(db, dir);
    migrations.runPending();

    {
        std::ofstream f(dir + "/002_second.sql");
        f << "CREATE TABLE IF NOT EXISTS _test_mig_new2 (id int);\n";
    }

    forge::Migrations migrations2(db, dir);
    migrations2.runPending();

    auto applied = migrations2.getAppliedVersions();
    REQUIRE(applied.count(1));
    REQUIRE(applied.count(2));

    std::filesystem::remove_all(dir);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migrations fail on bad SQL", "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());

    std::string dir = "/tmp/forge_test_mig_bad";
    std::filesystem::create_directories(dir);
    {
        std::ofstream f(dir + "/001_bad.sql");
        f << "THIS IS NOT VALID SQL AT ALL;\n";
    }

    forge::Migrations migrations(db, dir);
    REQUIRE_THROWS_AS(migrations.runPending(), std::runtime_error);

    std::filesystem::remove_all(dir);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migrations DB tests leave public.schema_migrations intact",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    auto before = publicSchemaMigrationsCount();
    {
        IsolatedMigrationSchema schema;
        forge::Database db(schema.config());

        std::string dir = "/tmp/forge_test_mig_isolation";
        std::filesystem::remove_all(dir);
        std::filesystem::create_directories(dir);
        { std::ofstream f(dir + "/001_iso.sql"); f << "CREATE TABLE _test_mig_iso (id int);\n"; }

        // Exactly what the old tests did against the shared schema.
        db.executeRaw("DROP TABLE IF EXISTS schema_migrations");
        forge::Migrations migrations(db, dir);
        migrations.runPending();
        REQUIRE(migrations.getAppliedVersions() == std::set<int>{1});
        std::filesystem::remove_all(dir);
    }
    REQUIRE(publicSchemaMigrationsCount() == before);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 018_drop_unused_tables ─────────────────────────────────

namespace {

std::string readRepoMigration(const std::string& filename) {
    std::ifstream f(std::string(FORGE_SOURCE_DIR) + "/src/db/migrations/" + filename);
    REQUIRE(f.is_open());
    std::ostringstream ss;
    ss << f.rdbuf();
    return ss.str();
}

bool tableExists(forge::Database& db, const std::string& schema, const std::string& table) {
    auto row = db.queryOne(
        "SELECT EXISTS(SELECT 1 FROM information_schema.tables "
        "WHERE table_schema = $1 AND table_name = $2)::bool AS present",
        {schema, table});
    return row && row->getBool("present");
}

// Same shapes as 001_initial_schema (minus the users FK, which would need
// a users table in the isolated schema).
void createLegacyTables(forge::Database& db) {
    REQUIRE(db.executeRaw(
        "CREATE TABLE system_config (key VARCHAR(128) PRIMARY KEY, value TEXT NOT NULL,"
        "  updated_at TIMESTAMPTZ DEFAULT NOW(), updated_by INTEGER);"
        "CREATE TABLE tags (id SERIAL PRIMARY KEY, name VARCHAR(64) UNIQUE NOT NULL);"
        "CREATE TABLE taggings (tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,"
        "  target_type VARCHAR(32) NOT NULL, target_id INTEGER NOT NULL,"
        "  PRIMARY KEY (tag_id, target_type, target_id));"
        "CREATE INDEX idx_taggings_target ON taggings(target_type, target_id);"
        "CREATE TABLE idempotency_keys (key VARCHAR(128) PRIMARY KEY, user_id INTEGER NOT NULL,"
        "  response_status INTEGER, response_body TEXT,"
        "  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"));
}

} // namespace

TEST_CASE("Migration 018 drops the unused tables when they are empty",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createLegacyTables(db);

    REQUIRE(db.executeRaw(readRepoMigration("018_drop_unused_tables.sql")));

    CHECK_FALSE(tableExists(db, schema.name(), "system_config"));
    CHECK_FALSE(tableExists(db, schema.name(), "tags"));
    CHECK_FALSE(tableExists(db, schema.name(), "taggings"));
    CHECK_FALSE(tableExists(db, schema.name(), "idempotency_keys"));

    // Idempotent: a second run with the tables already gone is a no-op.
    REQUIRE(db.executeRaw(readRepoMigration("018_drop_unused_tables.sql")));

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migration 018 keeps any unused table that still holds rows",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createLegacyTables(db);

    // A row in system_config, and a tag that is not referenced by taggings.
    REQUIRE(db.executeRaw(
        "INSERT INTO system_config (key, value) VALUES ('keep_me', 'yes');"
        "INSERT INTO tags (name) VALUES ('keep-tag');"));

    REQUIRE(db.executeRaw(readRepoMigration("018_drop_unused_tables.sql")));

    REQUIRE(tableExists(db, schema.name(), "system_config"));
    REQUIRE(tableExists(db, schema.name(), "tags"));
    CHECK_FALSE(tableExists(db, schema.name(), "taggings"));
    CHECK_FALSE(tableExists(db, schema.name(), "idempotency_keys"));

    auto cfg = db.queryOne("SELECT value FROM system_config WHERE key = 'keep_me'");
    REQUIRE(cfg.has_value());
    CHECK(cfg->get("value") == "yes");
    auto tag = db.queryOne("SELECT count(*)::int AS cnt FROM tags WHERE name = 'keep-tag'");
    REQUIRE(tag.has_value());
    CHECK(tag->getInt("cnt") == 1);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migration 018 keeps tags and taggings when taggings has rows",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createLegacyTables(db);

    REQUIRE(db.executeRaw(
        "INSERT INTO tags (id, name) VALUES (1, 't');"
        "INSERT INTO taggings (tag_id, target_type, target_id) VALUES (1, 'file', 42);"));

    REQUIRE(db.executeRaw(readRepoMigration("018_drop_unused_tables.sql")));

    REQUIRE(tableExists(db, schema.name(), "taggings"));
    REQUIRE(tableExists(db, schema.name(), "tags"));
    CHECK_FALSE(tableExists(db, schema.name(), "system_config"));
    CHECK_FALSE(tableExists(db, schema.name(), "idempotency_keys"));

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 019_retire_calendar_events ─────────────────────────────

namespace {

// users (just enough for the FKs), the real events table from 012, and
// calendar_events in its 001 shape.
void createCalendarTables(forge::Database& db) {
    REQUIRE(db.executeRaw("CREATE TABLE users (id SERIAL PRIMARY KEY);"
                          "INSERT INTO users (id) VALUES (1), (2);"));
    REQUIRE(db.executeRaw(readRepoMigration("012_events.sql")));
    REQUIRE(db.executeRaw(
        "CREATE TABLE calendar_events ("
        "  id SERIAL PRIMARY KEY,"
        "  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,"
        "  title VARCHAR(255) NOT NULL, description TEXT,"
        "  start_time TIMESTAMPTZ NOT NULL, end_time TIMESTAMPTZ,"
        "  color VARCHAR(16), is_shared BOOLEAN NOT NULL DEFAULT TRUE);"
        "CREATE INDEX idx_calendar_events_time ON calendar_events(start_time, end_time);"
        "CREATE INDEX idx_calendar_events_creator ON calendar_events(created_by);"));
}

int countRows(forge::Database& db, const std::string& sql) {
    auto row = db.queryOne(sql);
    REQUIRE(row.has_value());
    return row->getInt("cnt");
}

} // namespace

TEST_CASE("Migration 019 copies calendar_events into events and drops it",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createCalendarTables(db);

    // An events row that already exists must be left alone.
    REQUIRE(db.executeRaw(
        "INSERT INTO events (owner_id, title, start_local, end_local, timezone, start_utc)"
        " VALUES (1, 'existing', '2026-01-01 08:00', '2026-01-01 09:00', 'America/Toronto',"
        "         '2026-01-01 08:00'::timestamp AT TIME ZONE 'America/Toronto');"));

    // Offsets in the literals are deliberate: the copy must land at UTC
    // whatever offset the value was written with.
    REQUIRE(db.executeRaw(
        "INSERT INTO calendar_events (created_by, title, description, start_time, end_time, color, is_shared) VALUES"
        " (1, 'Standup', 'daily sync', '2026-03-08 09:30:15.678+00', '2026-03-08 10:00:00-05', '#3b82f6', true),"
        " (2, 'Open ended', NULL, '2026-04-01 23:15:00-04', NULL, NULL, false),"
        " (1, 'Backwards', '', '2026-05-02 12:00:00+00', '2026-05-02 11:00:00+00', NULL, true),"
        " (2, '', NULL, '2026-06-30 00:00:00+00', '2026-06-30 01:00:00+00', NULL, false);"));

    REQUIRE(db.executeRaw(readRepoMigration("019_retire_calendar_events.sql")));

    CHECK_FALSE(tableExists(db, schema.name(), "calendar_events"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM events") == 5);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM events WHERE title = 'existing'"
                        " AND timezone = 'America/Toronto'") == 1);

    // Every copy is a single, timed UTC event whose derived start_utc matches
    // what EventService writes (start_local AT TIME ZONE timezone).
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM events WHERE title <> 'existing'"
                        " AND timezone = 'UTC' AND all_day = false AND rrule IS NULL"
                        " AND start_utc = (start_local AT TIME ZONE timezone)") == 4);

    auto rows = db.query(
        "SELECT owner_id, title, description, start_local::text AS s, end_local::text AS e,"
        "       to_char(start_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS u"
        " FROM events WHERE title <> 'existing' ORDER BY start_local");
    REQUIRE(rows.size() == 4);

    CHECK(rows[0].getInt("owner_id") == 1);
    CHECK(rows[0].get("title") == "Standup");
    CHECK(rows[0].get("description") == "daily sync");
    CHECK(rows[0].get("s") == "2026-03-08 09:30:15"); // truncated to the second
    CHECK(rows[0].get("e") == "2026-03-08 15:00:00"); // -05 offset -> UTC
    CHECK(rows[0].get("u") == "2026-03-08 09:30:15");

    CHECK(rows[1].getInt("owner_id") == 2);
    CHECK(rows[1].get("title") == "Open ended");
    CHECK(rows[1].get("description") == "");          // NULL -> ''
    CHECK(rows[1].get("s") == "2026-04-02 03:15:00"); // -04 offset crosses midnight
    CHECK(rows[1].get("e") == "2026-04-02 03:15:00"); // no end -> zero length

    CHECK(rows[2].get("title") == "Backwards");
    CHECK(rows[2].get("s") == "2026-05-02 12:00:00");
    CHECK(rows[2].get("e") == "2026-05-02 12:00:00"); // end before start clamped

    CHECK(rows[3].getInt("owner_id") == 2);
    CHECK(rows[3].get("title") == "Untitled");
    CHECK(rows[3].get("s") == "2026-06-30 00:00:00");
    CHECK(rows[3].get("e") == "2026-06-30 01:00:00");

    // Rerun with the table already gone: no-op, no duplicates.
    REQUIRE(db.executeRaw(readRepoMigration("019_retire_calendar_events.sql")));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM events") == 5);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migration 019 drops an empty calendar_events and skips a missing one",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createCalendarTables(db);

    REQUIRE(db.executeRaw(readRepoMigration("019_retire_calendar_events.sql")));
    CHECK_FALSE(tableExists(db, schema.name(), "calendar_events"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM events") == 0);

    // Fresh install / already retired: the table is absent and nothing happens.
    REQUIRE(db.executeRaw(readRepoMigration("019_retire_calendar_events.sql")));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM events") == 0);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migration 019 rolls back and keeps calendar_events when the copy count differs",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createCalendarTables(db);

    REQUIRE(db.executeRaw(
        "INSERT INTO calendar_events (created_by, title, start_time) VALUES"
        " (1, 'keep', '2026-03-01 10:00:00+00'),"
        " (1, 'swallowed', '2026-03-02 10:00:00+00');"));
    // Simulate a lost row: a trigger silently discards one insert into events.
    REQUIRE(db.executeRaw(
        "CREATE FUNCTION drop_swallowed() RETURNS trigger LANGUAGE plpgsql AS $$"
        " BEGIN IF NEW.title = 'swallowed' THEN RETURN NULL; END IF; RETURN NEW; END $$;"
        "CREATE TRIGGER drop_swallowed BEFORE INSERT ON events"
        " FOR EACH ROW EXECUTE FUNCTION drop_swallowed();"));

    // Run it the way the server does, so the failure also proves the version
    // is not recorded and the migration will be retried on the next start.
    std::string dir = "/tmp/forge_test_mig_019_mismatch_" + std::to_string(::getpid());
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    {
        std::ofstream f(dir + "/019_retire_calendar_events.sql");
        f << readRepoMigration("019_retire_calendar_events.sql");
    }
    forge::Migrations migrations(db, dir);
    REQUIRE_THROWS_AS(migrations.runPending(), std::runtime_error);
    CHECK(migrations.getAppliedVersions().count(19) == 0);
    std::filesystem::remove_all(dir);

    // Nothing lost, nothing half-copied.
    REQUIRE(tableExists(db, schema.name(), "calendar_events"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM calendar_events") == 2);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM events") == 0);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 020_note_kinds ─────────────────────────────────────────

namespace {

// users + projects (just enough for the FKs) and notes as 009 + 014 left it.
void createNotesTables(forge::Database& db) {
    REQUIRE(db.executeRaw("CREATE TABLE users (id SERIAL PRIMARY KEY);"
                          "INSERT INTO users (id) VALUES (1), (2);"
                          "CREATE TABLE projects (id SERIAL PRIMARY KEY);"
                          "INSERT INTO projects (id) VALUES (1);"));
    REQUIRE(db.executeRaw(readRepoMigration("009_notes.sql")));
    REQUIRE(db.executeRaw(readRepoMigration("014_notes_search.sql")));
}

} // namespace

TEST_CASE("Migration 020 keeps every note as kind note, state filed (AC-01)",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createNotesTables(db);
    REQUIRE(db.executeRaw(
        "INSERT INTO notes (owner_id, title, body_md, created_at) VALUES"
        " (1, 'first', 'body one', '2026-01-01 10:00:00+00'),"
        " (2, 'second', '', '2026-02-01 10:00:00+00');"));

    REQUIRE(db.executeRaw(readRepoMigration("020_note_kinds.sql")));
    // Forward-only but safe to re-run (IF NOT EXISTS / DROP CONSTRAINT IF EXISTS).
    REQUIRE(db.executeRaw(readRepoMigration("020_note_kinds.sql")));

    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM notes") == 2);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM notes WHERE kind = 'note'"
                        " AND state = 'filed' AND url IS NULL AND source IS NULL"
                        " AND project_id IS NULL AND external_key IS NULL"
                        " AND external_rev IS NULL") == 2);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM notes WHERE title = 'first'"
                        " AND body_md = 'body one'"
                        " AND created_at = '2026-01-01 10:00:00+00'") == 1);
    // Search still indexes the old rows.
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM notes"
                        " WHERE search_vector @@ to_tsquery('english', 'one')") == 1);

    // New rows: CHECKs and the per-owner external key.
    CHECK_FALSE(db.executeRaw("INSERT INTO notes (owner_id, title, kind) VALUES (1, 'x', 'poem')"));
    CHECK_FALSE(db.executeRaw("INSERT INTO notes (owner_id, title, state) VALUES (1, 'x', 'lost')"));
    CHECK_FALSE(db.executeRaw("INSERT INTO notes (owner_id, title, url) VALUES (1, 'x', '" +
                              std::string(2049, 'a') + "')"));
    REQUIRE(db.executeRaw(
        "INSERT INTO notes (owner_id, title, kind, external_key, external_rev, project_id)"
        " VALUES (1, 'r', 'report', 'automation:outputs/brief-2026-12-07.md', 'abc', 1);"
        "INSERT INTO notes (owner_id, title, kind, external_key)"
        " VALUES (2, 'r', 'report', 'automation:outputs/brief-2026-12-07.md');"));
    CHECK_FALSE(db.executeRaw(
        "INSERT INTO notes (owner_id, title, kind, external_key)"
        " VALUES (1, 'dup', 'report', 'automation:outputs/brief-2026-12-07.md')"));

    // Deleting a project unlinks its notes instead of deleting them.
    REQUIRE(db.executeRaw("DELETE FROM projects WHERE id = 1"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM notes WHERE title = 'r'") == 2);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 021_user_delete_fk_rules ───────────────────────────────

TEST_CASE("Migration 021 sets ON DELETE rules on the user FKs",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    // The 001/004 shapes of the affected columns, with no ON DELETE rule.
    // share_links is left out to show a missing table is skipped.
    REQUIRE(db.executeRaw(
        "CREATE TABLE users (id SERIAL PRIMARY KEY, invited_by INTEGER REFERENCES users(id));"
        "CREATE TABLE invite_codes (id SERIAL PRIMARY KEY, code TEXT,"
        "  created_by INTEGER NOT NULL REFERENCES users(id),"
        "  used_by INTEGER CONSTRAINT renamed_used_by_fk REFERENCES users(id));"
        "CREATE TABLE chat_channels (id SERIAL PRIMARY KEY, created_by INTEGER REFERENCES users(id));"
        "CREATE TABLE runtime_config (key TEXT PRIMARY KEY, updated_by INTEGER REFERENCES users(id));"
        "INSERT INTO users (id) VALUES (1), (2);"
        "UPDATE users SET invited_by = 1 WHERE id = 2;"
        "INSERT INTO invite_codes (code, created_by, used_by) VALUES ('a', 1, 2), ('b', 2, NULL);"
        "INSERT INTO chat_channels (created_by) VALUES (2);"
        "INSERT INTO runtime_config (key, updated_by) VALUES ('k', 2);"));

    REQUIRE(db.executeRaw(readRepoMigration("021_user_delete_fk_rules.sql")));
    // Idempotent: a second run leaves one FK per column.
    REQUIRE(db.executeRaw(readRepoMigration("021_user_delete_fk_rules.sql")));

    auto fks = db.queryOne(
        "SELECT count(*)::int AS cnt FROM pg_constraint WHERE contype = 'f'"
        " AND connamespace = '" + schema.name() + "'::regnamespace");
    REQUIRE(fks.has_value());
    CHECK(fks->getInt("cnt") == 5);

    // Deleting user 2 nulls the "who" columns and drops the invite they made.
    REQUIRE(db.executeRaw("DELETE FROM users WHERE id = 2;"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM invite_codes WHERE code = 'a'"
                        " AND used_by IS NULL") == 1);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM invite_codes WHERE code = 'b'") == 0);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM chat_channels WHERE created_by IS NULL") == 1);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM runtime_config WHERE updated_by IS NULL") == 1);

    // And the inviter can now be deleted too.
    REQUIRE(db.executeRaw("DELETE FROM users WHERE id = 1;"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM invite_codes") == 0);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 025_assistant_usage ────────────────────────────────────

TEST_CASE("Migration 025 creates assistant_usage with its checks and user rule",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    REQUIRE(db.executeRaw("CREATE TABLE users (id SERIAL PRIMARY KEY);"
                          "INSERT INTO users (id) VALUES (1), (2);"));

    REQUIRE(db.executeRaw(readRepoMigration("025_assistant_usage.sql")));
    // Forward-only but safe to re-run (IF NOT EXISTS).
    REQUIRE(db.executeRaw(readRepoMigration("025_assistant_usage.sql")));

    REQUIRE(db.executeRaw(
        "INSERT INTO assistant_usage (user_id, provider, model, skill, input_tokens,"
        " output_tokens, cost_usd, duration_ms, ok) VALUES"
        " (1, 'claude', 'Claude Opus 5.5', 'answer', 1000, 200, 0.008, 1500, true),"
        " (2, 'local', 'Qwen3-4B (local)', 'navigate', 50, 5, 0, 300, false);"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM assistant_usage"
                        " WHERE requests = 1 AND NOT rolled_up AND created_at IS NOT NULL") == 2);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM assistant_usage"
                        " WHERE cost_usd = 0.008") == 1);

    // CHECKs: provider, no negative tokens or cost, at least one request.
    CHECK_FALSE(db.executeRaw("INSERT INTO assistant_usage (provider, ok) VALUES ('openai', true)"));
    CHECK_FALSE(db.executeRaw("INSERT INTO assistant_usage (provider, ok, cost_usd) VALUES ('claude', true, -1)"));
    CHECK_FALSE(db.executeRaw("INSERT INTO assistant_usage (provider, ok, input_tokens) VALUES ('claude', true, -1)"));
    CHECK_FALSE(db.executeRaw("INSERT INTO assistant_usage (provider, ok, requests) VALUES ('claude', true, 0)"));
    CHECK_FALSE(db.executeRaw("INSERT INTO assistant_usage (provider) VALUES ('claude')"));  // ok required

    // Both indexes exist.
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM pg_indexes WHERE schemaname = '" +
                        schema.name() + "' AND indexname IN ('idx_assistant_usage_created',"
                        " 'idx_assistant_usage_user')") == 2);

    // Deleting a user keeps their rows (the totals stay right) with user_id NULL.
    REQUIRE(db.executeRaw("DELETE FROM users WHERE id = 1"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM assistant_usage WHERE user_id IS NULL"
                        " AND model = 'Claude Opus 5.5'") == 1);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 022_tags ───────────────────────────────────────────────

namespace {

// users, projects and project_tags as 001 left them, plus notes (009 + 014 + 020).
void createTagSourceTables(forge::Database& db) {
    REQUIRE(db.executeRaw(
        "CREATE TABLE users (id SERIAL PRIMARY KEY);"
        "INSERT INTO users (id) VALUES (1), (2);"
        "CREATE TABLE projects (id SERIAL PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),"
        "  name TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
        "CREATE TABLE project_tags ("
        "  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,"
        "  tag VARCHAR(64) NOT NULL, PRIMARY KEY (project_id, tag));"));
    REQUIRE(db.executeRaw(readRepoMigration("009_notes.sql")));
    REQUIRE(db.executeRaw(readRepoMigration("014_notes_search.sql")));
    REQUIRE(db.executeRaw(readRepoMigration("020_note_kinds.sql")));
}

// What the public project JSON showed before 022, and what it shows after
// (TagService::projectTagsJsonSql), per project.
std::map<int, std::string> projectTagJson(forge::Database& db, const std::string& expr) {
    std::map<int, std::string> out;
    for (auto& r : db.query("SELECT p.id, " + expr + "::text AS j FROM projects p ORDER BY p.id"))
        out[r.getInt("id")] = r.get("j");
    return out;
}

} // namespace

TEST_CASE("Migration 022 moves project tags onto per-owner tags, merging case (AC-12)",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createTagSourceTables(db);
    REQUIRE(db.executeRaw(
        "INSERT INTO projects (id, owner_id, name, created_at) VALUES"
        " (1, 1, 'old', '2026-01-01'), (2, 1, 'new', '2026-02-01'),"
        " (3, 2, 'theirs', '2026-01-15'), (4, 1, 'plain', '2026-03-01');"
        "INSERT INTO project_tags (project_id, tag) VALUES"
        " (1, 'Cpp'), (1, 'cpp'), (1, 'game'),"   // case twins inside one project
        " (2, 'CPP'), (2, 'web '),"               // twin across projects + trailing space
        " (3, 'cpp'), (3, 'Web'),"                // another owner: kept apart
        " (4, 'alpha'), (4, 'beta');"));          // nothing to merge
    const std::string oldJson =
        "(SELECT COALESCE(json_agg(pt.tag ORDER BY pt.tag), '[]'::json)"
        " FROM project_tags pt WHERE pt.project_id = p.id)";
    auto before = projectTagJson(db, oldJson);

    REQUIRE(db.executeRaw(readRepoMigration("022_tags.sql")));
    // Safe to re-run: the copy is skipped once project_tags holds tag ids.
    REQUIRE(db.executeRaw(readRepoMigration("022_tags.sql")));

    auto after = projectTagJson(db, forge::TagService::projectTagsJsonSql("p.id"));
    // A project with no case twins shows exactly what it showed before.
    CHECK(after[4] == before[4]);
    // Owner 1: Cpp (oldest project, byte order) wins over cpp and CPP.
    CHECK(after[1] == "[\"Cpp\", \"game\"]");
    CHECK(after[2] == "[\"Cpp\", \"web\"]");
    // Owner 2 keeps its own spellings.
    CHECK(after[3] == "[\"Web\", \"cpp\"]");

    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM tags WHERE owner_id = 1") == 5);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM tags WHERE owner_id = 2") == 2);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM project_tags") == 8);
    // One name per owner, any case.
    CHECK_FALSE(db.executeRaw("INSERT INTO tags (owner_id, name) VALUES (1, 'GAME')"));
    CHECK_FALSE(db.executeRaw("INSERT INTO tags (owner_id, name) VALUES (1, '   ')"));
    REQUIRE(db.executeRaw("INSERT INTO tags (owner_id, name) VALUES (2, 'GAME')"));

    // Deleting a project drops its links, not the tags.
    REQUIRE(db.executeRaw("DELETE FROM projects WHERE id = 4"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM tags WHERE name = 'alpha'") == 1);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Migration 022 keeps an old 001-shaped tags table under a new name",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    createTagSourceTables(db);
    REQUIRE(db.executeRaw(
        "CREATE TABLE tags (id SERIAL PRIMARY KEY, name VARCHAR(64) UNIQUE NOT NULL);"
        "CREATE TABLE taggings (tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,"
        "  target_type VARCHAR(32) NOT NULL, target_id INTEGER NOT NULL,"
        "  PRIMARY KEY (tag_id, target_type, target_id));"
        "INSERT INTO tags (name) VALUES ('legacy');"
        "INSERT INTO taggings VALUES (1, 'project', 1);"));

    REQUIRE(db.executeRaw(readRepoMigration("022_tags.sql")));
    REQUIRE(db.executeRaw(readRepoMigration("022_tags.sql")));

    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM tags_legacy_001") == 1);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM taggings_legacy_001") == 1);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM tags") == 0);
    REQUIRE(db.executeRaw("INSERT INTO tags (owner_id, name) VALUES (1, 'legacy')"));

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 024_todos ──────────────────────────────────────────────

TEST_CASE("Migration 024 creates todos with its checks, index and cascade (AC-116)",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    REQUIRE(db.executeRaw("CREATE TABLE users (id SERIAL PRIMARY KEY);"
                          "INSERT INTO users (id) VALUES (1), (2);"));

    REQUIRE(db.executeRaw(readRepoMigration("024_todos.sql")));
    // Forward-only but safe to re-run (IF NOT EXISTS).
    REQUIRE(db.executeRaw(readRepoMigration("024_todos.sql")));

    REQUIRE(db.executeRaw("INSERT INTO todos (owner_id, text) VALUES (1, 'Buy milk'), (2, 'x')"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM todos WHERE status = 'open'"
                        " AND NOT once AND done_count = 0 AND done_at IS NULL"
                        " AND created_at IS NOT NULL AND updated_at IS NOT NULL") == 2);

    // CHECKs: text 1..500 characters (not bytes), known status, no negative count.
    CHECK_FALSE(db.executeRaw("INSERT INTO todos (owner_id, text) VALUES (1, '')"));
    CHECK_FALSE(db.executeRaw("INSERT INTO todos (owner_id, text) VALUES (1, repeat('a', 501))"));
    CHECK(db.executeRaw("INSERT INTO todos (owner_id, text) VALUES (1, repeat('é', 500))"));
    CHECK_FALSE(db.executeRaw("INSERT INTO todos (owner_id, text, status) VALUES (1, 'a', 'scheduled')"));
    CHECK_FALSE(db.executeRaw("INSERT INTO todos (owner_id, text, done_count) VALUES (1, 'a', -1)"));
    CHECK_FALSE(db.executeRaw("INSERT INTO todos (owner_id, text) VALUES (99, 'no such user')"));

    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM pg_indexes WHERE schemaname = '" +
                        schema.name() + "' AND indexname = 'idx_todos_owner_status'") == 1);

    // Deleting a user deletes their list.
    REQUIRE(db.executeRaw("DELETE FROM users WHERE id = 1"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM todos WHERE owner_id = 1") == 0);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM todos WHERE owner_id = 2") == 1);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 023_api_tokens ─────────────────────────────────────────

TEST_CASE("Migration 023 creates api_tokens with its checks, unique keys and cascade (AC-31)",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    REQUIRE(db.executeRaw("CREATE TABLE users (id SERIAL PRIMARY KEY);"
                          "INSERT INTO users (id) VALUES (1), (2);"));

    REQUIRE(db.executeRaw(readRepoMigration("023_api_tokens.sql")));
    // Forward-only but safe to re-run (IF NOT EXISTS).
    REQUIRE(db.executeRaw(readRepoMigration("023_api_tokens.sql")));

    const std::string h1(64, 'a'), h2(64, 'b'), h3(64, 'c');
    REQUIRE(db.executeRaw(
        "INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes) VALUES"
        " (1, 'claude', '" + h1 + "', 'forge_pat_abcdef', ARRAY['notes:read', 'inbox:write']),"
        " (2, 'claude', '" + h2 + "', 'forge_pat_ghijkl', ARRAY['notes:read'])"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM api_tokens WHERE created_at IS NOT NULL"
                        " AND last_used_at IS NULL AND revoked_at IS NULL") == 2);

    // Name unique per user; hash unique; hash is 64 lower-case hex; known scopes only.
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (1, 'claude', '" + h3 + "', 'p', ARRAY['notes:read'])"));
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (1, 'other', '" + h1 + "', 'p', ARRAY['notes:read'])"));
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (1, 'other', 'forge_pat_secret', 'p', ARRAY['notes:read'])"));
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (1, 'other', '" + std::string(64, 'A') + "', 'p', ARRAY['notes:read'])"));
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (1, 'other', '" + h3 + "', 'p', ARRAY['files:write'])"));
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (1, 'other', '" + h3 + "', 'p', ARRAY[]::text[])"));
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (1, ' ', '" + h3 + "', 'p', ARRAY['notes:read'])"));
    CHECK_FALSE(db.executeRaw("INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes)"
                              " VALUES (99, 'other', '" + h3 + "', 'p', ARRAY['notes:read'])"));

    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM pg_indexes WHERE schemaname = '" +
                        schema.name() + "' AND indexname = 'idx_api_tokens_user'") == 1);

    // Deleting a user deletes their tokens.
    REQUIRE(db.executeRaw("DELETE FROM users WHERE id = 1"));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM api_tokens WHERE user_id = 1") == 0);
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM api_tokens WHERE user_id = 2") == 1);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── 040_users_lower_unique (E2) ────────────────────────────

TEST_CASE("Migration 040: names differing only in case stop it before any change (E2)",
          "[migrations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    IsolatedMigrationSchema schema;
    forge::Database db(schema.config());
    REQUIRE(db.executeRaw("CREATE TABLE users (id SERIAL PRIMARY KEY, username TEXT, email TEXT);"
                          "INSERT INTO users (username, email) VALUES"
                          " ('Bob', 'bob@x.test'), ('bob', 'other@x.test'), ('amy', 'Amy@x.test');"));

    CHECK_FALSE(db.executeRaw(readRepoMigration("040_users_lower_unique.sql")));
    // Not half-applied: neither index exists.
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM pg_indexes WHERE schemaname = '" +
                        schema.name() + "' AND indexname LIKE 'idx_users_%_lower'") == 0);

    // Renamed: it applies, and is safe to re-run.
    REQUIRE(db.executeRaw("UPDATE users SET username = 'bob2' WHERE username = 'bob'"));
    REQUIRE(db.executeRaw(readRepoMigration("040_users_lower_unique.sql")));
    REQUIRE(db.executeRaw(readRepoMigration("040_users_lower_unique.sql")));
    CHECK(countRows(db, "SELECT count(*)::int AS cnt FROM pg_indexes WHERE schemaname = '" +
                        schema.name() + "' AND indexname LIKE 'idx_users_%_lower'") == 2);
    CHECK_FALSE(db.executeRaw("INSERT INTO users (username, email) VALUES ('BOB', 'new@x.test')"));
    CHECK_FALSE(db.executeRaw("INSERT INTO users (username, email) VALUES ('new', 'AMY@X.TEST')"));
    CHECK(db.executeRaw("INSERT INTO users (username, email) VALUES ('new', 'new@x.test')"));

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}
