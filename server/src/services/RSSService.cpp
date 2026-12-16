#include "RSSService.h"
#include "../util/BackgroundWorker.h"
#include "../util/Logger.h"
#include "../util/Pending.h"

#include <algorithm>
#include <chrono>
#include <ctime>
#include <sstream>

namespace forge {

RSSService::RSSService(Database& db, int cacheTtlSeconds)
    : db_(db), cacheTtlSeconds_(cacheTtlSeconds) {
    httpClient_.setPublicOnly(true);
    httpClient_.setMaxBodyBytes(kMaxFeedBytes);
}

std::string RSSService::stripCdata(const std::string& text) {
    std::string result = text;
    // Remove CDATA wrappers: <![CDATA[...]]>
    std::string cdataStart = "<![CDATA[";
    std::string cdataEnd = "]]>";
    while (true) {
        auto start = result.find(cdataStart);
        if (start == std::string::npos) break;
        auto end = result.find(cdataEnd, start + cdataStart.size());
        if (end == std::string::npos) break;
        result = result.substr(0, start) +
                 result.substr(start + cdataStart.size(), end - start - cdataStart.size()) +
                 result.substr(end + cdataEnd.size());
    }
    return result;
}

std::string RSSService::decodeEntities(const std::string& text) {
    std::string result = text;
    // Common XML entities
    auto replace = [&](const std::string& from, const std::string& to) {
        size_t pos = 0;
        while ((pos = result.find(from, pos)) != std::string::npos) {
            result.replace(pos, from.size(), to);
            pos += to.size();
        }
    };
    replace("&amp;", "&");
    replace("&lt;", "<");
    replace("&gt;", ">");
    replace("&quot;", "\"");
    replace("&apos;", "'");
    replace("&#39;", "'");
    return result;
}

std::string RSSService::extractTag(const std::string& xml, const std::string& tag) {
    // Find <tag> or <tag ...> (with attributes)
    std::string openTag = "<" + tag;
    auto start = xml.find(openTag);
    if (start == std::string::npos) return "";

    // Find end of opening tag (could be <tag> or <tag attr="...">)
    auto tagEnd = xml.find('>', start + openTag.size());
    if (tagEnd == std::string::npos) return "";

    // Check for self-closing tag <tag ... />
    if (xml[tagEnd - 1] == '/') return "";

    size_t contentStart = tagEnd + 1;

    // Find closing tag
    std::string closeTag = "</" + tag + ">";
    auto end = xml.find(closeTag, contentStart);
    if (end == std::string::npos) return "";

    std::string content = xml.substr(contentStart, end - contentStart);
    content = stripCdata(content);
    content = decodeEntities(content);

    // Trim whitespace
    auto first = content.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return "";
    auto last = content.find_last_not_of(" \t\r\n");
    return content.substr(first, last - first + 1);
}

std::string RSSService::extractAttr(const std::string& xml, const std::string& tag, const std::string& attr) {
    std::string openTag = "<" + tag;
    auto start = xml.find(openTag);
    if (start == std::string::npos) return "";

    auto tagEnd = xml.find('>', start + openTag.size());
    if (tagEnd == std::string::npos) return "";

    std::string tagContent = xml.substr(start, tagEnd - start + 1);
    std::string attrSearch = attr + "=\"";
    auto attrPos = tagContent.find(attrSearch);
    if (attrPos == std::string::npos) {
        // Try single quotes
        attrSearch = attr + "='";
        attrPos = tagContent.find(attrSearch);
        if (attrPos == std::string::npos) return "";
    }

    size_t valueStart = attrPos + attrSearch.size();
    char quote = tagContent[attrPos + attr.size() + 1];
    auto valueEnd = tagContent.find(quote, valueStart);
    if (valueEnd == std::string::npos) return "";

    return decodeEntities(tagContent.substr(valueStart, valueEnd - valueStart));
}

std::string RSSService::extractFeedTitle(const std::string& xml) {
    // For RSS: <channel><title>...</title>
    // For Atom: <feed><title>...</title>
    // Extract first <title> that's not inside an <item> or <entry>
    auto itemPos = xml.find("<item");
    auto entryPos = xml.find("<entry");
    size_t firstItemPos = std::string::npos;
    if (itemPos != std::string::npos) firstItemPos = itemPos;
    if (entryPos != std::string::npos && (firstItemPos == std::string::npos || entryPos < firstItemPos)) {
        firstItemPos = entryPos;
    }

    std::string header = firstItemPos != std::string::npos ? xml.substr(0, firstItemPos) : xml;
    return extractTag(header, "title");
}

JsonValue RSSService::parseRSS(const std::string& xml) {
    JsonValue items = JsonValue::array();

    // Find all <item> blocks
    std::string itemOpen = "<item";
    std::string itemClose = "</item>";
    size_t pos = 0;

    while (pos < xml.size()) {
        auto start = xml.find(itemOpen, pos);
        if (start == std::string::npos) break;

        auto end = xml.find(itemClose, start);
        if (end == std::string::npos) break;

        std::string block = xml.substr(start, end - start + itemClose.size());

        JsonValue item = JsonValue::object();
        item["title"] = extractTag(block, "title");
        item["link"] = extractTag(block, "link");
        item["description"] = extractTag(block, "description");
        item["pub_date"] = extractTag(block, "pubDate");

        if (!item["title"].get<std::string>().empty() ||
            !item["link"].get<std::string>().empty()) {
            items.push_back(std::move(item));
        }

        pos = end + itemClose.size();
    }

    return items;
}

JsonValue RSSService::parseAtom(const std::string& xml) {
    JsonValue items = JsonValue::array();

    std::string entryOpen = "<entry";
    std::string entryClose = "</entry>";
    size_t pos = 0;

    while (pos < xml.size()) {
        auto start = xml.find(entryOpen, pos);
        if (start == std::string::npos) break;

        auto end = xml.find(entryClose, start);
        if (end == std::string::npos) break;

        std::string block = xml.substr(start, end - start + entryClose.size());

        JsonValue item = JsonValue::object();
        item["title"] = extractTag(block, "title");

        // Atom uses <link href="..."/> or <link href="..." rel="alternate"/>
        std::string link = extractAttr(block, "link", "href");
        item["link"] = link;

        item["description"] = extractTag(block, "summary");
        if (item["description"].get<std::string>().empty()) {
            item["description"] = extractTag(block, "content");
        }

        std::string pubDate = extractTag(block, "published");
        if (pubDate.empty()) {
            pubDate = extractTag(block, "updated");
        }
        item["pub_date"] = pubDate;

        if (!item["title"].get<std::string>().empty() ||
            !link.empty()) {
            items.push_back(std::move(item));
        }

        pos = end + entryClose.size();
    }

    return items;
}

SvcResult<JsonValue> RSSService::fetchAndParse(const std::string& url) {
    auto response = httpClient_.get(url, {}, kFetchTimeoutSeconds);

    if (response.statusCode == 0) {
        return SvcResult<JsonValue>::err(ServiceError::badGateway("Failed to fetch feed: connection error"));
    }
    if (response.statusCode != 200) {
        return SvcResult<JsonValue>::err(ServiceError::badGateway(
            "Failed to fetch feed: HTTP " + std::to_string(response.statusCode)));
    }

    if (response.body.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::badGateway("Empty response from feed"));
    }

    // Detect RSS vs Atom
    bool isAtom = response.body.find("<feed") != std::string::npos;

    JsonValue items;
    if (isAtom) {
        items = parseAtom(response.body);
    } else {
        items = parseRSS(response.body);
    }

    JsonValue result = JsonValue::object();
    result["title"] = extractFeedTitle(response.body);
    result["items"] = std::move(items);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> RSSService::addFeed(int userId, const std::string& url) {
    if (url.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("URL is required"));
    }
    if (url.substr(0, 7) != "http://" && url.substr(0, 8) != "https://") {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("URL must start with http:// or https://"));
    }
    if (worker_) return addFeedQueued(userId, url);

    // No worker: fetch and parse to validate, on the caller's thread.
    auto parseResult = fetchAndParse(url);
    if (parseResult.isErr()) {
        return SvcResult<JsonValue>::err(parseResult.error());
    }
    return saveFeed(userId, url, parseResult.value());
}

SvcResult<JsonValue> RSSService::addFeedQueued(int userId, const std::string& url) {
    using Res = SvcResult<JsonValue>;
    // Already subscribed: say so before fetching anything.
    if (db_.queryOne("SELECT 1 AS ok FROM rss_feeds WHERE user_id = $1 AND url = $2",
                     {std::to_string(userId), url})) {
        return Res::err(ServiceError::conflict("Feed already subscribed"));
    }

    const std::string key = std::to_string(userId) + "|" + url;
    std::optional<Res> finished;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        const auto now = std::chrono::steady_clock::now();
        for (auto it = adds_.begin(); it != adds_.end();) {
            const bool expired = it->second.result &&
                now - it->second.doneAt > std::chrono::seconds(kAddResultKeepSeconds);
            it = expired ? adds_.erase(it) : std::next(it);
        }
        auto it = adds_.find(key);
        if (it != adds_.end()) {
            if (!it->second.result) return Res::ok(pendingJson("fetching"));
            finished = std::move(*it->second.result);
            adds_.erase(it);
        } else {
            adds_[key] = AddFetch{};
        }
    }

    if (finished) {
        if (finished->isErr()) return Res::err(finished->error());
        return saveFeed(userId, url, finished->value());
    }

    const auto queued = worker_->submit("rss-add|" + key, [this, key, url] {
        auto r = fetchAndParse(url);
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = adds_.find(key);
        if (it == adds_.end()) return;
        it->second.result = std::move(r);
        it->second.doneAt = std::chrono::steady_clock::now();
    });
    if (queued == BackgroundWorker::Submit::Full || queued == BackgroundWorker::Submit::Stopped) {
        std::lock_guard<std::mutex> lock(mutex_);
        adds_.erase(key);
        return Res::err(ServiceError::serviceUnavailable("Forge is busy; try adding the feed again"));
    }
    return Res::ok(pendingJson("fetching"));
}

SvcResult<JsonValue> RSSService::saveFeed(int userId, const std::string& url,
                                          const JsonValue& feedData) {
    std::string title = feedData.value("title", "Untitled Feed");
    if (title.empty()) title = "Untitled Feed";
    std::string cachedContent = feedData["items"].dump();

    // Insert into DB
    try {
        auto rows = db_.query(
            "INSERT INTO rss_feeds (user_id, url, title, last_fetched, cached_content) "
            "VALUES ($1, $2, $3, NOW(), $4::jsonb) "
            "RETURNING id, user_id, url, title, last_fetched, cached_content",
            {std::to_string(userId), url, title, cachedContent});

        if (rows.empty()) {
            return SvcResult<JsonValue>::err(ServiceError::internal("Failed to save feed"));
        }

        JsonValue feed = JsonValue::object();
        feed["id"] = rows[0].getInt("id");
        feed["url"] = rows[0].get("url");
        feed["title"] = rows[0].get("title");
        feed["items"] = feedData["items"];

        return SvcResult<JsonValue>::ok(std::move(feed));
    } catch (const std::exception& e) {
        std::string err = e.what();
        if (err.find("rss_feeds_user_id_url_key") != std::string::npos ||
            err.find("duplicate key") != std::string::npos) {
            return SvcResult<JsonValue>::err(ServiceError::conflict("Feed already subscribed"));
        }
        return SvcResult<JsonValue>::err(ServiceError::internal("Database error: " + err));
    }
}

void RSSService::queueRefresh(int feedId, const std::string& url) {
    worker_->submit("rss|" + std::to_string(feedId), [this, feedId, url] {
        auto r = fetchAndParse(url);
        std::lock_guard<std::mutex> lock(mutex_);
        if (r.isOk()) {
            auto data = r.takeValue();
            refreshed_[feedId] = Refreshed{data.value("title", std::string()), std::move(data["items"])};
            failedUntil_.erase(feedId);
        } else {
            Logger::warn("rss", "Feed refresh failed",
                         {{"feed_id", feedId}, {"error", r.error().message}});
            failedUntil_[feedId] = std::chrono::steady_clock::now() +
                                   std::chrono::seconds(kFailureRetrySeconds);
        }
    });
}

SvcResult<JsonValue> RSSService::getFeeds(int userId) {
    auto rows = db_.query(
        "SELECT id, url, title, last_fetched, cached_content, "
        "(last_fetched IS NULL OR EXTRACT(EPOCH FROM NOW() - last_fetched) > $2) AS stale "
        "FROM rss_feeds WHERE user_id = $1 ORDER BY id",
        {std::to_string(userId), std::to_string(cacheTtlSeconds_)});

    JsonValue feeds = JsonValue::array();
    for (const auto& row : rows) {
        const int id = row.getInt("id");
        JsonValue feed = JsonValue::object();
        feed["id"] = id;
        feed["url"] = row.get("url");
        feed["title"] = row.get("title");

        // Parse cached_content
        std::string cachedStr = row.get("cached_content");
        JsonValue items = JsonValue::array();
        if (!cachedStr.empty() && cachedStr != "null") {
            try {
                items = JsonValue::parse(cachedStr);
            } catch (...) {
                // Use empty array on parse error
            }
        }
        const bool stale = row.get("stale") == "t";

        if (worker_) {
            // Item 26: save what the worker fetched since the last read; queue a refresh
            // for a stale feed and serve the stored items meanwhile.
            std::optional<Refreshed> fresh;
            bool wait = false;
            {
                std::lock_guard<std::mutex> lock(mutex_);
                auto r = refreshed_.find(id);
                if (r != refreshed_.end()) {
                    fresh = std::move(r->second);
                    refreshed_.erase(r);
                }
                auto f = failedUntil_.find(id);
                wait = f != failedUntil_.end() && std::chrono::steady_clock::now() < f->second;
            }
            if (fresh) {
                std::string newTitle = fresh->title.empty() ? row.get("title") : fresh->title;
                items = std::move(fresh->items);
                try {
                    db_.execute(
                        "UPDATE rss_feeds SET cached_content = $1::jsonb, title = $2, last_fetched = NOW() "
                        "WHERE id = $3 AND user_id = $4",
                        {items.dump(), newTitle, std::to_string(id), std::to_string(userId)});
                    feed["title"] = newTitle;
                } catch (const std::exception& e) {
                    Logger::warn("rss", "Feed refresh not saved",
                                 {{"feed_id", id}, {"error", std::string(e.what())}});
                }
            } else if (stale && !wait) {
                queueRefresh(id, row.get("url"));
            }
            feed["items"] = std::move(items);
            feeds.push_back(std::move(feed));
            continue;
        }

        // No worker: re-fetch a stale feed on the caller's thread.
        if (stale) {
            auto parseResult = fetchAndParse(row.get("url"));
            if (parseResult.isOk()) {
                auto freshData = parseResult.takeValue();
                items = freshData["items"];
                std::string newTitle = freshData.value("title", row.get("title"));
                std::string newCached = items.dump();
                try {
                    db_.execute(
                        "UPDATE rss_feeds SET cached_content = $1::jsonb, title = $2, last_fetched = NOW() WHERE id = $3",
                        {newCached, newTitle, std::to_string(id)});
                    feed["title"] = newTitle;
                } catch (...) {
                    // Non-fatal: use cached content
                }
            }
            // On fetch error, keep using cached items
        }

        feed["items"] = std::move(items);
        feeds.push_back(std::move(feed));
    }

    return SvcResult<JsonValue>::ok(std::move(feeds));
}

SvcResult<void> RSSService::removeFeed(int userId, int feedId) {
    auto rows = db_.query(
        "DELETE FROM rss_feeds WHERE id = $1 AND user_id = $2 RETURNING id",
        {std::to_string(feedId), std::to_string(userId)});

    if (rows.empty()) {
        return SvcResult<void>::err(ServiceError::notFound("Feed not found"));
    }
    {
        std::lock_guard<std::mutex> lock(mutex_);
        refreshed_.erase(feedId);
        failedUntil_.erase(feedId);
    }

    return SvcResult<void>::ok();
}

} // namespace forge
