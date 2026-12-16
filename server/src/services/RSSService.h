#pragma once

#include "../db/Database.h"
#include "../util/HttpClient.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>

#include <nlohmann/json.hpp>

namespace forge {

using JsonValue = nlohmann::json;
class BackgroundWorker;

class RSSService {
public:
    static constexpr int kFetchTimeoutSeconds = 10;
    // After a failed background refresh, serve the stored items this long before trying again.
    static constexpr int kFailureRetrySeconds = 5 * 60;
    // A finished add fetch waits this long for the client to ask again, then is dropped.
    static constexpr int kAddResultKeepSeconds = 5 * 60;

    explicit RSSService(Database& db, int cacheTtlSeconds = 3600);

    // Item 26: feed fetches run on this worker (AppContext's "upstream" one), never on the
    // event loop. Unset (tests, tools), they run on the caller's thread as before.
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }

    // Feed URLs come from members, so by default the server only connects to public
    // addresses and stops reading a feed after kMaxFeedBytes (audit S-5). Config key
    // rss_allow_private_hosts=true (and tests with a local feed) turn the address check off.
    static constexpr size_t kMaxFeedBytes = 4 * 1024 * 1024;
    void setAllowPrivateHosts(bool allow) { httpClient_.setPublicOnly(!allow); }

    // Subscribe to a feed after fetching it once to check it is RSS or Atom. With a worker,
    // the first call queues the fetch and returns pendingJson("fetching") (util/Pending.h);
    // calling again with the same URL returns pending until the fetch is done, then saves
    // and returns the feed (or the fetch's error). Conflict when already subscribed.
    SvcResult<JsonValue> addFeed(int userId, const std::string& url);
    // The stored items, never waiting on a feed. A feed older than the TTL queues one
    // background refresh; its new items are saved and shown on the next read.
    SvcResult<JsonValue> getFeeds(int userId);
    SvcResult<void> removeFeed(int userId, int feedId);

private:
    struct AddFetch {
        std::optional<SvcResult<JsonValue>> result;  // empty while the worker fetches
        std::chrono::steady_clock::time_point doneAt;
    };
    struct Refreshed {
        std::string title;
        JsonValue items;
    };

    SvcResult<JsonValue> saveFeed(int userId, const std::string& url, const JsonValue& feedData);
    SvcResult<JsonValue> addFeedQueued(int userId, const std::string& url);
    void queueRefresh(int feedId, const std::string& url);
    SvcResult<JsonValue> fetchAndParse(const std::string& url);
    static JsonValue parseRSS(const std::string& xml);
    static JsonValue parseAtom(const std::string& xml);
    static std::string extractTag(const std::string& xml, const std::string& tag);
    static std::string extractAttr(const std::string& xml, const std::string& tag, const std::string& attr);
    static std::string decodeEntities(const std::string& text);
    static std::string stripCdata(const std::string& text);
    static std::string extractFeedTitle(const std::string& xml);

    Database& db_;
    HttpClient httpClient_;  // one curl handle: the worker's (or the caller's, with none)
    int cacheTtlSeconds_;
    BackgroundWorker* worker_ = nullptr;

    // Hand-offs from the worker, guarded by mutex_. The worker never touches the database:
    // the event loop saves what it left here on the next add or read.
    std::mutex mutex_;
    std::unordered_map<std::string, AddFetch> adds_;  // "userId|url"
    std::unordered_map<int, Refreshed> refreshed_;    // feed id -> fetched, not yet saved
    std::unordered_map<int, std::chrono::steady_clock::time_point> failedUntil_;  // feed id
};

} // namespace forge
