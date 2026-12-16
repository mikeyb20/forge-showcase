// Fix list 25: the storage map's folder picker. Approved roots only, folders only, every
// escape refused, cursor paging, and the pending/cache path used with a background runner.
#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <functional>
#include <string>
#include <vector>

#include <unistd.h>

#include "services/assistant/FolderBrowser.h"
#include "util/Config.h"
#include "util/Json.h"
#include "util/Logger.h"

using namespace forge;
namespace fs = std::filesystem;

namespace {

// /tmp/forge_fb_<pid>/{a,b,outside}: a and b are roots, outside is not.
struct Tree {
    fs::path base = fs::path("/tmp") / ("forge_fb_" + std::to_string(::getpid()));
    std::string a, b, outside;

    Tree() {
        Logger::setLevel(Logger::Level::ERROR);
        fs::remove_all(base);
        a = (base / "a").string();
        b = (base / "b").string();
        outside = (base / "outside").string();
        for (const char* d : {"models", "photos", "photos/2026", ".hidden", "Zeta"}) {
            fs::create_directories(base / "a" / d);
        }
        fs::create_directories(base / "b" / "books");
        fs::create_directories(base / "outside" / "secret");
        std::ofstream(base / "a" / "readme.txt") << "x";            // a file: never listed
        fs::create_directory_symlink(base / "outside", base / "a" / "trap");     // escapes
        fs::create_directory_symlink(base / "b" / "books", base / "a" / "books");  // stays in roots
        fs::create_directory_symlink(base / "a", base / "link-to-a");             // a root that is a symlink
    }
    ~Tree() { fs::remove_all(base); }

    std::vector<std::string> roots() const { return {a, b}; }
};

std::vector<std::string> names(const JsonValue& page) {
    std::vector<std::string> out;
    for (const auto& f : page["folders"]) out.push_back(f["name"].get<std::string>());
    return out;
}

ErrorCode codeOf(const SvcResult<JsonValue>& r) {
    REQUIRE(r.isErr());
    return r.error().code;
}

} // namespace

TEST_CASE("Fix 25: no path lists the approved roots without touching the disk",
          "[folder_browser][fix25]") {
    auto r = FolderBrowser::list({"/srv/models", "/does/not/exist"}, "", "");
    REQUIRE(r.isOk());
    CHECK(r.value()["path"] == "");
    CHECK(r.value()["parent"].is_null());
    CHECK(names(r.value()) == std::vector<std::string>{"/srv/models", "/does/not/exist"});
}

TEST_CASE("Fix 25: a root lists its folders only, sorted, no dot-folders or files",
          "[folder_browser][fix25]") {
    Tree t;
    auto r = FolderBrowser::list(t.roots(), t.a, "");
    REQUIRE(r.isOk());
    const auto& page = r.value();
    // "books" is a symlink into root b: allowed. "trap" points outside: skipped.
    CHECK(names(page) == std::vector<std::string>{"Zeta", "books", "models", "photos"});
    CHECK(page["path"] == t.a);
    CHECK(page["root"] == t.a);
    CHECK(page["parent"] == "");  // back to the roots list
    CHECK(page["next_cursor"].is_null());
    CHECK(page["folders"][2]["path"] == t.a + "/models");

    auto sub = FolderBrowser::list(t.roots(), t.a + "/photos/", "");  // trailing slash is fine
    REQUIRE(sub.isOk());
    CHECK(sub.value()["path"] == t.a + "/photos");
    CHECK(sub.value()["parent"] == t.a);
    CHECK(names(sub.value()) == std::vector<std::string>{"2026"});
}

TEST_CASE("Fix 25: every escape attempt is refused", "[folder_browser][fix25]") {
    Tree t;
    const auto roots = t.roots();
    // ".." in any form (the query string is URL-decoded before it gets here).
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "/..", "")) == ErrorCode::BadRequest);
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "/../outside", "")) == ErrorCode::BadRequest);
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "/models/../../outside", "")) == ErrorCode::BadRequest);
    // Relative, null byte, control characters, too long.
    CHECK(codeOf(FolderBrowser::list(roots, "models", "")) == ErrorCode::BadRequest);
    CHECK(codeOf(FolderBrowser::list(roots, t.a + std::string("\0x", 2), "")) == ErrorCode::BadRequest);
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "\n", "")) == ErrorCode::BadRequest);
    CHECK(codeOf(FolderBrowser::list(roots, "/" + std::string(250, 'x'), "")) == ErrorCode::BadRequest);
    // Absolute paths outside every root, including a sibling that shares a prefix.
    CHECK(codeOf(FolderBrowser::list(roots, t.outside, "")) == ErrorCode::Forbidden);
    CHECK(codeOf(FolderBrowser::list(roots, "/etc", "")) == ErrorCode::Forbidden);
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "x", "")) == ErrorCode::Forbidden);
    CHECK(codeOf(FolderBrowser::list(roots, t.base.string(), "")) == ErrorCode::Forbidden);
    // A symlink inside a root that points out of every root.
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "/trap", "")) == ErrorCode::Forbidden);
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "/trap/secret", "")) == ErrorCode::Forbidden);
    // A file is not a folder; a missing folder is a typed 404.
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "/readme.txt", "")) == ErrorCode::BadRequest);
    CHECK(codeOf(FolderBrowser::list(roots, t.a + "/gone", "")) == ErrorCode::NotFound);
    // A bad cursor.
    CHECK(codeOf(FolderBrowser::list(roots, t.a, "x/y")) == ErrorCode::BadRequest);
    // No roots: the picker is off.
    CHECK(codeOf(FolderBrowser::list({}, t.a, "")) == ErrorCode::ServiceUnavailable);
}

TEST_CASE("Fix 25: a symlink into another root shows under that root's name",
          "[folder_browser][fix25]") {
    Tree t;
    auto r = FolderBrowser::list(t.roots(), t.a + "/books", "");
    REQUIRE(r.isOk());
    CHECK(r.value()["path"] == t.b + "/books");
    CHECK(r.value()["root"] == t.b);

    // A configured root that is itself a symlink keeps its configured name.
    const std::string linked = (t.base / "link-to-a").string();
    auto viaLink = FolderBrowser::list({linked}, linked + "/models", "");
    REQUIRE(viaLink.isOk());
    CHECK(viaLink.value()["path"] == linked + "/models");
    CHECK(viaLink.value()["parent"] == linked);
}

TEST_CASE("Fix 25: folders page by cursor", "[folder_browser][fix25]") {
    Tree t;
    auto first = FolderBrowser::list(t.roots(), t.a, "", 2);
    REQUIRE(first.isOk());
    CHECK(names(first.value()) == std::vector<std::string>{"Zeta", "books"});
    REQUIRE(first.value()["next_cursor"] == "books");
    auto second = FolderBrowser::list(t.roots(), t.a, "books", 2);
    REQUIRE(second.isOk());
    CHECK(names(second.value()) == std::vector<std::string>{"models", "photos"});
    CHECK(second.value()["next_cursor"].is_null());
}

TEST_CASE("Fix 25: roots from server.conf are validated", "[folder_browser][fix25]") {
    Config c;
    c.set(FolderBrowser::kConfigKey, " /srv/models/ , relative, /, /srv/../etc, /srv/models,,/mnt/storage/library ");
    CHECK(FolderBrowser::rootsFromConfig(c) ==
          std::vector<std::string>{"/srv/models", "/mnt/storage/library"});
    Config empty;
    CHECK(FolderBrowser::rootsFromConfig(empty).empty());
    CHECK_FALSE(FolderBrowser(FolderBrowser::rootsFromConfig(empty)).enabled());
}

TEST_CASE("L4: home, system folders and whole drives are never roots", "[folder_browser][l4]") {
    for (const char* bad : {"/home", "/home/forge", "/home/forge/Music", "/root", "/etc",
                            "/etc/forge", "/proc", "/sys/kernel", "/dev", "/boot", "/run",
                            "/var/lib/postgresql", "/usr", "/mnt", "/mnt/storage",
                            "/media", "/media/usb", "/media/homebox/usb"}) {
        CAPTURE(bad);
        CHECK(FolderBrowser::deniedRoot(bad));
    }
    for (const char* ok : {"/srv/forge/storage", "/srv/models", "/mnt/storage/library",
                           "/mnt/storage/forge-backup", "/media/homebox/usb/music", "/srv"}) {
        CAPTURE(ok);
        CHECK_FALSE(FolderBrowser::deniedRoot(ok));
    }
    Config c;
    c.set(FolderBrowser::kConfigKey,
          "/srv/models, /home/forge, /mnt/storage, /etc, /mnt/storage/library");
    CHECK(FolderBrowser::rootsFromConfig(c) ==
          std::vector<std::string>{"/srv/models", "/mnt/storage/library"});

    // A root that resolves into a denied folder is denied too.
    namespace fs = std::filesystem;
    const fs::path link = fs::path("/srv") / ("forge_l4_" + std::to_string(::getpid()));
    std::error_code ec;
    fs::create_directory_symlink("/etc", link, ec);
    if (!ec) {
        CHECK(FolderBrowser::deniedRoot(link.string()));
        fs::remove(link, ec);
    }
}

TEST_CASE("Fix 25: with a runner the first call is pending, then the cached page",
          "[folder_browser][fix25]") {
    Tree t;
    std::vector<std::function<void()>> queued;
    FolderBrowser fb(t.roots(), [&](const std::string& key, std::function<void()> job) {
        CHECK(key.rfind("folders:", 0) == 0);
        queued.push_back(std::move(job));
        return true;
    });

    // Roots, bad paths and off answer at once, without the runner.
    CHECK_FALSE(fb.browse("", "").pending);
    CHECK(codeOf(fb.browse(t.a + "/..", "").result) == ErrorCode::BadRequest);
    CHECK(codeOf(fb.browse("/etc", "").result) == ErrorCode::Forbidden);
    CHECK(codeOf(fb.browse(t.a, "x/y").result) == ErrorCode::BadRequest);
    CHECK(queued.empty());

    auto first = fb.browse(t.a, "");
    CHECK(first.pending);
    CHECK(fb.browse(t.a, "").pending);  // asked again before it ran: still pending, not queued twice
    REQUIRE(queued.size() == 1);
    queued[0]();
    auto done = fb.browse(t.a, "");
    REQUIRE_FALSE(done.pending);
    REQUIRE(done.result.isOk());
    CHECK(names(done.result.value()).size() == 4);

    // An inline runner finishes before browse returns.
    FolderBrowser inlineFb(t.roots(), [](const std::string&, std::function<void()> job) {
        job();
        return true;
    });
    auto now = inlineFb.browse(t.a + "/trap", "");
    CHECK_FALSE(now.pending);
    CHECK(codeOf(now.result) == ErrorCode::Forbidden);

    // A full queue: 503 with Retry-After, and nothing left pending (the next call tries again).
    FolderBrowser full(t.roots(), [](const std::string&, std::function<void()>) { return false; });
    auto refused = full.browse(t.a, "");
    CHECK_FALSE(refused.pending);
    REQUIRE(refused.result.isErr());
    CHECK(refused.result.error().code == ErrorCode::ServiceUnavailable);
    CHECK(refused.result.error().retryAfterSeconds == 1);
    CHECK(full.browse(t.a, "").result.isErr());  // tried again, not stuck on "pending"

    // No runner: synchronous.
    FolderBrowser sync(t.roots());
    CHECK(sync.browse(t.b, "").result.isOk());
}
