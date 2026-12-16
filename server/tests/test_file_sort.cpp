// Fix list 63 (layout lane L5): file lists sorted by name / date / size with keyset cursors,
// and folders carrying item_count + size_bytes for the slimmer Files tiles.
#include <catch2/catch_test_macros.hpp>

#include <memory>
#include <string>
#include <vector>

#include "db/Database.h"
#include "services/FileService.h"
#include "util/Config.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge::test;
using Sort = forge::FileService::FileSort;

namespace {

struct FileSortFixture {
    forge::Config cfg;
    std::unique_ptr<forge::Database> db;
    std::unique_ptr<forge::FileService> files;
    int userId = 0;

    FileSortFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        cfg = makeTestDbConfig(2);
        db = std::make_unique<forge::Database>(cfg);
        cleanup();
        userId = db->queryOne(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_filesort_user', '_filesort_user@test.com', 'x', 'member') RETURNING id", {})
            ->getInt("id");
        files = std::make_unique<forge::FileService>(*db, "/tmp/forge_test_filesort");
    }
    ~FileSortFixture() { cleanup(); }
    void cleanup() {
        const char* owned = "(SELECT id FROM users WHERE username = '_filesort_user')";
        db->executeRaw(std::string("DELETE FROM files WHERE owner_id IN ") + owned);
        db->executeRaw(std::string("DELETE FROM folders WHERE owner_id IN ") + owned);
        db->executeRaw("DELETE FROM users WHERE username = '_filesort_user'");
    }
    int addFolder(const std::string& name, int parent = 0) {
        return db->queryOne(
            "INSERT INTO folders (owner_id, name, parent_folder_id) VALUES ($1, $2, NULLIF($3, '0')::int) "
            "RETURNING id",
            {std::to_string(userId), name, std::to_string(parent)})->getInt("id");
    }
    int addFile(const std::string& name, long long size, int folder = 0, int minutesAgo = 0) {
        return db->queryOne(
            "INSERT INTO files (owner_id, folder_id, filename, filepath, mime_type, size_bytes, created_at) "
            "VALUES ($1, NULLIF($2, '0')::int, $3, '/tmp/none', 'text/plain', $4, "
            "NOW() - ($5 || ' minutes')::interval) RETURNING id",
            {std::to_string(userId), std::to_string(folder), name, std::to_string(size),
             std::to_string(minutesAgo)})->getInt("id");
    }
    // Every page of a folder's file list, following next_cursor, as filenames.
    std::vector<std::string> allPages(int folder, Sort sort, int limit) {
        std::vector<std::string> out;
        std::string createdAt, id, value;
        for (int guard = 0; guard < 50; ++guard) {
            auto page = files->listFiles(userId, createdAt, id, limit, folder, sort, value);
            for (const auto& f : page["files"]) out.push_back(f["filename"].get<std::string>());
            if (!page["has_more"].get<bool>()) break;
            const auto& c = page["next_cursor"];
            id = std::to_string(c["id"].get<int>());
            if (c.contains("created_at")) createdAt = c["created_at"].get<std::string>();
            if (c.contains("value")) value = c["value"].get<std::string>();
        }
        return out;
    }
};

} // namespace

TEST_CASE("Fix 63: parseFileSort accepts date, name, size and nothing else", "[files][fix63]") {
    CHECK(forge::FileService::parseFileSort("") == Sort::Date);
    CHECK(forge::FileService::parseFileSort("date") == Sort::Date);
    CHECK(forge::FileService::parseFileSort("name") == Sort::Name);
    CHECK(forge::FileService::parseFileSort("size") == Sort::Size);
    CHECK_FALSE(forge::FileService::parseFileSort("Name").has_value());
    CHECK_FALSE(forge::FileService::parseFileSort("size; DROP TABLE files").has_value());
}

TEST_CASE("Fix 63: file lists sort by name, size and date across pages", "[files][fix63][db]") {
    if (!canConnectToTestDb()) SKIP("test database not reachable");
    FileSortFixture fx;
    int folder = fx.addFolder("Docs");
    // Names out of order and mixed case; equal sizes to test the id tie-break.
    fx.addFile("delta.txt", 300, folder, 5);
    fx.addFile("Alpha.txt", 100, folder, 4);
    fx.addFile("charlie.txt", 300, folder, 3);
    fx.addFile("bravo.txt", 50, folder, 2);
    fx.addFile("echo.txt", 900, folder, 1);

    SECTION("name: A-Z ignoring case, two per page, no repeats") {
        auto names = fx.allPages(folder, Sort::Name, 2);
        CHECK(names == std::vector<std::string>{"Alpha.txt", "bravo.txt", "charlie.txt", "delta.txt", "echo.txt"});
    }
    SECTION("size: largest first, ties newest id first") {
        auto names = fx.allPages(folder, Sort::Size, 2);
        CHECK(names == std::vector<std::string>{"echo.txt", "charlie.txt", "delta.txt", "Alpha.txt", "bravo.txt"});
    }
    SECTION("date: newest first (unchanged default)") {
        auto names = fx.allPages(folder, Sort::Date, 2);
        CHECK(names == std::vector<std::string>{"echo.txt", "bravo.txt", "charlie.txt", "Alpha.txt", "delta.txt"});
    }
    SECTION("a size cursor that is not a number restarts at the first page") {
        auto page = fx.files->listFiles(fx.userId, "", "1", 2, folder, Sort::Size, "1 OR 1=1");
        REQUIRE(page["files"].size() == 2);
        CHECK(page["files"][0]["filename"] == "echo.txt");
    }
    SECTION("getFolder returns its first page in the asked order") {
        auto res = fx.files->getFolder(fx.userId, folder, Sort::Name);
        REQUIRE(res.isOk());
        CHECK(res.value()["files"][0]["filename"] == "Alpha.txt");
    }
}

TEST_CASE("Fix 63: folders carry item_count and size_bytes", "[files][fix63][db]") {
    if (!canConnectToTestDb()) SKIP("test database not reachable");
    FileSortFixture fx;
    int music = fx.addFolder("Music");
    int albums = fx.addFolder("Albums", music);
    int deep = fx.addFolder("Deep", albums);
    fx.addFolder("Empty");
    fx.addFile("a.mp3", 1000, music);
    fx.addFile("b.mp3", 2000, albums);
    fx.addFile("c.mp3", 4000, deep);
    fx.addFile("root.txt", 7);  // at the root: counted in no folder

    auto root = fx.files->listRootFolders(fx.userId);
    REQUIRE(root["folders"].size() == 2);
    const auto& empty = root["folders"][0];
    const auto& top = root["folders"][1];
    CHECK(empty["name"] == "Empty");
    CHECK(empty["item_count"] == 0);
    CHECK(empty["size_bytes"] == 0);
    CHECK(top["name"] == "Music");
    CHECK(top["item_count"] == 2);        // Albums + a.mp3 (direct children only)
    CHECK(top["size_bytes"] == 7000);     // everything below it

    auto inside = fx.files->getFolder(fx.userId, music);
    REQUIRE(inside.isOk());
    const auto& sub = inside.value()["subfolders"][0];
    CHECK(sub["name"] == "Albums");
    CHECK(sub["item_count"] == 2);        // Deep + b.mp3
    CHECK(sub["size_bytes"] == 6000);
}
