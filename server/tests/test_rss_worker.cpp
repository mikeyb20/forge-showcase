// Fix-list item 26: RSS feeds are fetched on the background worker, never on the event
// loop. Adding a feed answers "pending" until the worker has checked it; reading the
// list serves the stored items and queues a refresh for stale feeds.
#include <catch2/catch_test_macros.hpp>

#include <arpa/inet.h>
#include <netinet/in.h>

#include <atomic>
#include <chrono>
#include <string>
#include <thread>

#include "db/Database.h"
#include "services/RSSService.h"
#include "util/BackgroundWorker.h"
#include "util/HttpClient.h"
#include "util/Logger.h"
#include "util/Pending.h"

#include "http_test_helpers.h"
#include "test_helpers.h"

using namespace forge;
using namespace forge::test;
using namespace std::chrono_literals;

namespace {

constexpr const char* kUser = "_rssworker_user";

template <typename Pred>
bool waitFor(Pred pred, std::chrono::milliseconds limit = 15s) {
    const auto end = std::chrono::steady_clock::now() + limit;
    while (std::chrono::steady_clock::now() < end) {
        if (pred()) return true;
        std::this_thread::sleep_for(5ms);
    }
    return pred();
}

template <typename F>
long long timedMs(F&& f) {
    const auto t0 = std::chrono::steady_clock::now();
    f();
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0)
        .count();
}

constexpr long long kFastMs = 100;  // an event-loop call (a few Postgres queries)

std::string rss(const std::string& title, const std::string& item) {
    return "<?xml version=\"1.0\"?><rss><channel><title>" + title +
           "</title><item><title>" + item + "</title><link>https://example.com/" + item +
           "</link></item></channel></rss>";
}

// A feed host that takes delayMs per request and counts them.
struct SlowFeeds {
    std::atomic<int> delayMs{600};
    std::atomic<int> status{200};
    std::atomic<int> hits{0};
    std::atomic<int> version{1};
    StubHttpServer server{[this](const std::string& target) -> StubHttpServer::Reply {
        ++hits;
        std::this_thread::sleep_for(std::chrono::milliseconds(delayMs.load()));
        if (target == "/notfeed") return {status.load(), "<html><body>hi</body></html>"};
        return {status.load(), rss("Feed v" + std::to_string(version.load()),
                                   "item" + std::to_string(version.load()))};
    }};
    std::string url(const std::string& path = "/feed.xml") {
        return "http://127.0.0.1:" + std::to_string(server.port()) + path;
    }
};

struct RssFixture {
    Database db{makeTestDbConfig(2)};
    int userId = 0;
    RssFixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        userId = db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                             "VALUES ($1, $2, 'x', 'member') RETURNING id",
                             {kUser, std::string(kUser) + "@test.local"})
                     ->getInt("id");
    }
    ~RssFixture() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }
    void cleanup() { db.execute("DELETE FROM users WHERE username = $1", {kUser}); }  // cascades
    int64_t feedCount() {
        return db.queryOne("SELECT COUNT(*) AS c FROM rss_feeds WHERE user_id = $1",
                           {std::to_string(userId)})
            ->getInt64("c");
    }
};

}  // namespace

TEST_CASE("Item 26: adding a feed answers pending at once, then saves it",
          "[rss][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    RssFixture f;
    SlowFeeds feeds;
    REQUIRE(feeds.server.port() > 0);
    BackgroundWorker worker("test-upstream");
    RSSService svc(f.db);
    svc.setAllowPrivateHosts(true);  // the stub feed runs on 127.0.0.1
    svc.setWorker(&worker);

    SvcResult<JsonValue> first = SvcResult<JsonValue>::err(ServiceError::internal("unset"));
    CHECK(timedMs([&] { first = svc.addFeed(f.userId, feeds.url()); }) < kFastMs);
    REQUIRE(first.isOk());
    CHECK(isPending(first.value()));
    CHECK(first.value()["state"] == "fetching");
    CHECK(isPending(svc.addFeed(f.userId, feeds.url()).value()));  // asked again: same fetch
    CHECK(f.feedCount() == 0);
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(feeds.hits == 1);

    auto saved = svc.addFeed(f.userId, feeds.url());
    REQUIRE(saved.isOk());
    CHECK_FALSE(isPending(saved.value()));
    CHECK(saved.value()["title"] == "Feed v1");
    CHECK(saved.value()["items"].size() == 1);
    CHECK(f.feedCount() == 1);

    // Already subscribed: said at once, nothing fetched.
    auto dup = svc.addFeed(f.userId, feeds.url());
    REQUIRE(dup.isErr());
    CHECK(dup.error().code == ErrorCode::Conflict);
    CHECK(feeds.hits == 1);
}

TEST_CASE("Item 26: a feed that can't be fetched is refused once, and nothing is saved",
          "[rss][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    RssFixture f;
    SlowFeeds feeds;
    feeds.delayMs = 0;
    feeds.status = 404;
    BackgroundWorker worker("test-upstream");
    RSSService svc(f.db);
    svc.setAllowPrivateHosts(true);  // the stub feed runs on 127.0.0.1
    svc.setWorker(&worker);

    CHECK(isPending(svc.addFeed(f.userId, feeds.url()).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    auto refused = svc.addFeed(f.userId, feeds.url());
    REQUIRE(refused.isErr());
    CHECK(refused.error().code == ErrorCode::BadGateway);
    CHECK(f.feedCount() == 0);
    // A new try fetches again.
    feeds.status = 200;
    CHECK(isPending(svc.addFeed(f.userId, feeds.url()).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    REQUIRE(svc.addFeed(f.userId, feeds.url()).isOk());
    CHECK(f.feedCount() == 1);

    // Bad URLs never reach the worker.
    auto bad = svc.addFeed(f.userId, "ftp://example.com/x");
    REQUIRE(bad.isErr());
    CHECK(bad.error().code == ErrorCode::BadRequest);
}

TEST_CASE("Item 26: reading feeds never waits; a stale feed refreshes in the background",
          "[rss][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    RssFixture f;
    SlowFeeds feeds;
    feeds.delayMs = 0;
    BackgroundWorker worker("test-upstream");
    RSSService svc(f.db, 3600);
    svc.setAllowPrivateHosts(true);  // the stub feed runs on 127.0.0.1
    svc.setWorker(&worker);
    REQUIRE(isPending(svc.addFeed(f.userId, feeds.url()).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    REQUIRE(svc.addFeed(f.userId, feeds.url()).isOk());
    const int hitsAfterAdd = feeds.hits;

    // Fresh: no fetch at all.
    REQUIRE(svc.getFeeds(f.userId).isOk());
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(feeds.hits == hitsAfterAdd);

    // Stale and the host is slow: the stored items at once, a refresh queued.
    f.db.execute("UPDATE rss_feeds SET last_fetched = NOW() - interval '2 hours' WHERE user_id = $1",
                 {std::to_string(f.userId)});
    feeds.delayMs = 600;
    feeds.version = 2;
    SvcResult<JsonValue> read = SvcResult<JsonValue>::err(ServiceError::internal("unset"));
    CHECK(timedMs([&] { read = svc.getFeeds(f.userId); }) < kFastMs);
    REQUIRE(read.isOk());
    REQUIRE(read.value().size() == 1);
    CHECK(read.value()[0]["title"] == "Feed v1");
    CHECK(read.value()[0]["items"][0]["title"] == "item1");
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(feeds.hits == hitsAfterAdd + 1);

    // The next read saves and shows the refresh, and the feed is fresh again.
    auto next = svc.getFeeds(f.userId);
    REQUIRE(next.isOk());
    CHECK(next.value()[0]["title"] == "Feed v2");
    CHECK(next.value()[0]["items"][0]["title"] == "item2");
    auto row = f.db.queryOne(
        "SELECT title, EXTRACT(EPOCH FROM NOW() - last_fetched) < 60 AS fresh FROM rss_feeds "
        "WHERE user_id = $1",
        {std::to_string(f.userId)});
    REQUIRE(row);
    CHECK(row->get("title") == "Feed v2");
    CHECK(row->get("fresh") == "t");
    REQUIRE(svc.getFeeds(f.userId).isOk());
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(feeds.hits == hitsAfterAdd + 1);

    SECTION("a failed refresh keeps the stored items and waits before trying again") {
        f.db.execute("UPDATE rss_feeds SET last_fetched = NOW() - interval '2 hours' WHERE user_id = $1",
                     {std::to_string(f.userId)});
        feeds.delayMs = 0;
        feeds.status = 500;
        REQUIRE(svc.getFeeds(f.userId).isOk());
        REQUIRE(waitFor([&] { return worker.idle(); }));
        auto kept = svc.getFeeds(f.userId);
        REQUIRE(kept.isOk());
        CHECK(kept.value()[0]["items"][0]["title"] == "item2");
        REQUIRE(waitFor([&] { return worker.idle(); }));
        CHECK(feeds.hits == hitsAfterAdd + 2);  // no second try inside the window
    }
}

TEST_CASE("Audit S-5: a feed on a private address is never fetched by default",
          "[rss][upstream][db_required][security]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    RssFixture f;
    SlowFeeds feeds;
    REQUIRE(feeds.server.port() > 0);
    RSSService svc(f.db);  // default: public addresses only
    auto r = svc.addFeed(f.userId, feeds.url());
    CHECK(r.isErr());
    CHECK(feeds.hits == 0);
    CHECK(f.feedCount() == 0);
}

TEST_CASE("Audit S-5: public-address check", "[rss][unit][security]") {
    auto v4 = [](const char* ip) {
        sockaddr_in a{};
        a.sin_family = AF_INET;
        inet_pton(AF_INET, ip, &a.sin_addr);
        return HttpClient::isPublicAddress(&a);
    };
    auto v6 = [](const char* ip) {
        sockaddr_in6 a{};
        a.sin6_family = AF_INET6;
        inet_pton(AF_INET6, ip, &a.sin6_addr);
        return HttpClient::isPublicAddress(&a);
    };
    CHECK(v4("1.1.1.1"));
    CHECK(v4("142.250.80.46"));
    for (const char* ip : {"127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10",
                           "169.254.169.254", "100.64.0.1", "100.101.102.103", "0.0.0.0",
                           "224.0.0.1", "255.255.255.255"}) {
        INFO(ip);
        CHECK_FALSE(v4(ip));
    }
    CHECK(v4("172.32.0.1"));
    CHECK(v4("100.128.0.1"));
    CHECK(v6("2606:4700:4700::1111"));
    for (const char* ip : {"::1", "::", "fe80::1", "fd7a:115c:a1e0::1", "::ffff:127.0.0.1",
                           "::ffff:192.168.0.1", "ff02::1"}) {
        INFO(ip);
        CHECK_FALSE(v6(ip));
    }
}
