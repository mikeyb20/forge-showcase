#include "NotificationService.h"
#include "PushService.h"
#include "../db/SqlTime.h"
#include "../util/StringUtil.h"
#include "../util/Logger.h"

#include <algorithm>
#include <chrono>

namespace forge {

NotificationService::NotificationService(Database& db)
    : db_(db) {}

void NotificationService::setSendToUser(SendToUserFn fn) {
    sendToUserFn_ = std::move(fn);
}

void NotificationService::setIsUserOnline(IsUserOnlineFn fn) {
    isUserOnlineFn_ = std::move(fn);
}

void NotificationService::setIsUserViewingChannel(IsUserViewingChannelFn fn) {
    isUserViewingChannelFn_ = std::move(fn);
}

void NotificationService::setPushService(PushService* svc) {
    pushService_ = svc;
}

// ─── Core ────────────────────────────────────────────────────

void NotificationService::create(int userId, const std::string& type,
                                  const std::string& title, const std::string& body,
                                  const std::string& targetUrl) {
    // Check notification preferences — if a row exists and is disabled, skip
    auto prefRow = db_.queryOne(
        "SELECT enabled FROM notification_preferences "
        "WHERE user_id = $1 AND event_type = $2",
        {std::to_string(userId), type});

    if (prefRow && prefRow->get("enabled") == "f") {
        Logger::debug("notifications", "Notification suppressed by preference",
                      {{"user_id", userId}, {"type", type}});
        return;
    }

    // Insert notification
    auto rows = db_.query(
        "INSERT INTO notifications (user_id, type, title, body, target_url) "
        "VALUES ($1, $2, $3, $4, $5) "
        "RETURNING id, user_id, type, title, body, target_url, is_read, created_at",
        {std::to_string(userId), type, title, body, targetUrl});

    if (rows.empty()) {
        Logger::warn("notifications", "Failed to insert notification",
                     {{"user_id", userId}, {"type", type}});
        return;
    }

    // Build JSON for push
    JsonValue notification;
    notification["id"] = rows[0].getInt("id");
    notification["user_id"] = rows[0].getInt("user_id");
    notification["type"] = rows[0].get("type");
    notification["title"] = rows[0].get("title");
    notification["body"] = rows[0].get("body");
    notification["target_url"] = rows[0].get("target_url");
    notification["is_read"] = false;
    notification["created_at"] = pgToIso(rows[0].get("created_at"));

    pushNotification(userId, notification);
    pushUnreadCount(userId);
}

void NotificationService::createScheduled(int userId, const std::string& type,
                                          const std::string& title, const std::string& body,
                                          const std::string& targetUrl) {
    // 1. Preference gate (same as create).
    auto prefRow = db_.queryOne(
        "SELECT enabled FROM notification_preferences "
        "WHERE user_id = $1 AND event_type = $2",
        {std::to_string(userId), type});
    if (prefRow && prefRow->get("enabled") == "f") {
        Logger::debug("notifications", "Scheduled notification suppressed by preference",
                      {{"user_id", userId}, {"type", type}});
        return;
    }

    // 2. Insert the row (same as create).
    auto rows = db_.query(
        "INSERT INTO notifications (user_id, type, title, body, target_url) "
        "VALUES ($1, $2, $3, $4, $5) "
        "RETURNING id, user_id, type, title, body, target_url, is_read, created_at",
        {std::to_string(userId), type, title, body, targetUrl});
    if (rows.empty()) {
        Logger::warn("notifications", "Failed to insert scheduled notification",
                     {{"user_id", userId}, {"type", type}});
        return;
    }

    // 3. Push ONLY — NO sendToUserFn_, NO isUserOnlineFn_ (worker thread; WS maps are unguarded).
    if (!pushService_) return;

    JsonValue data = JsonValue::object();
    data["target_url"] = targetUrl;
    data["notification_id"] = rows[0].getInt("id");
    data["type"] = type;

    std::lock_guard<std::mutex> lg(pendingMutex_);
    // Reap completed futures to keep the pending queue bounded (mirrors pushNotification).
    pendingPushSends_.erase(
        std::remove_if(pendingPushSends_.begin(), pendingPushSends_.end(),
            [](std::future<void>& f) {
                return !f.valid() ||
                       f.wait_for(std::chrono::seconds(0)) == std::future_status::ready;
            }),
        pendingPushSends_.end());
    pendingPushSends_.push_back(pushService_->send(userId, title, body, data));
}

// ─── REST Methods ────────────────────────────────────────────

SvcResult<JsonValue> NotificationService::getNotifications(int userId, int limit,
                                                            const std::string& cursor,
                                                            bool unreadOnly) {
    std::string sql =
        "SELECT id, user_id, type, title, body, target_url, is_read, created_at "
        "FROM notifications WHERE user_id = $1";

    std::vector<std::string> params = {std::to_string(userId)};
    int paramIdx = 2;

    if (!cursor.empty()) {
        sql += " AND id < $" + std::to_string(paramIdx++);
        params.push_back(cursor);
    }

    if (unreadOnly) {
        sql += " AND is_read = false";
    }

    sql += " ORDER BY id DESC LIMIT $" + std::to_string(paramIdx);
    params.push_back(std::to_string(limit));

    auto rows = db_.query(sql, params);

    JsonValue items = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue n;
        n["id"] = row.getInt("id");
        n["user_id"] = row.getInt("user_id");
        n["type"] = row.get("type");
        n["title"] = row.get("title");
        n["body"] = row.get("body");
        n["target_url"] = row.get("target_url");
        n["is_read"] = row.get("is_read") == "t";
        n["created_at"] = pgToIso(row.get("created_at"));
        items.push_back(std::move(n));
    }

    JsonValue result;
    result["notifications"] = std::move(items);
    result["has_more"] = static_cast<int>(rows.size()) == limit;
    if (!rows.empty()) {
        result["next_cursor"] = std::to_string(rows.back().getInt("id"));
    }

    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> NotificationService::getUnreadCount(int userId) {
    auto row = db_.queryOne(
        "SELECT COUNT(*) AS cnt FROM notifications "
        "WHERE user_id = $1 AND is_read = false",
        {std::to_string(userId)});

    JsonValue result;
    result["unread_count"] = row ? row->getInt("cnt") : 0;
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<void> NotificationService::markRead(int userId, int notificationId) {
    auto rows = db_.query(
        "UPDATE notifications SET is_read = true "
        "WHERE id = $1 AND user_id = $2 AND is_read = false "
        "RETURNING id",
        {std::to_string(notificationId), std::to_string(userId)});

    if (rows.empty()) {
        return SvcResult<void>::err(ServiceError::notFound("Notification not found"));
    }

    pushUnreadCount(userId);
    return SvcResult<void>::ok();
}

SvcResult<void> NotificationService::markChannelRead(int userId, int channelId) {
    // chat_message notifications are keyed by target_url = "/chat/<channelId>"
    // (see notifyChannelMessage). Clear the user's unread ones for this channel.
    std::string targetUrl = "/chat/" + std::to_string(channelId);
    auto rows = db_.query(
        "UPDATE notifications SET is_read = true "
        "WHERE user_id = $1 AND type = 'chat_message' AND target_url = $2 AND is_read = false "
        "RETURNING id",
        {std::to_string(userId), targetUrl});

    if (!rows.empty()) {
        pushUnreadCount(userId);  // live-update the badge, matching markRead/markAllRead
    }
    return SvcResult<void>::ok();
}

SvcResult<JsonValue> NotificationService::markAllRead(int userId) {
    auto rows = db_.query(
        "UPDATE notifications SET is_read = true "
        "WHERE user_id = $1 AND is_read = false "
        "RETURNING id",
        {std::to_string(userId)});

    JsonValue result;
    result["marked"] = static_cast<int>(rows.size());

    pushUnreadCount(userId);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> NotificationService::getPreferences(int userId) {
    auto rows = db_.query(
        "SELECT event_type, enabled FROM notification_preferences "
        "WHERE user_id = $1 ORDER BY event_type",
        {std::to_string(userId)});

    JsonValue items = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue p;
        p["event_type"] = row.get("event_type");
        p["enabled"] = row.get("enabled") == "t";
        items.push_back(std::move(p));
    }

    JsonValue result;
    result["preferences"] = std::move(items);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> NotificationService::updatePreferences(int userId, const JsonValue& prefs) {
    if (!prefs.contains("preferences") || !prefs["preferences"].is_array()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Missing 'preferences' array"));
    }

    for (const auto& item : prefs["preferences"]) {
        if (!item.contains("event_type") || !item["event_type"].is_string() ||
            !item.contains("enabled") || !item["enabled"].is_boolean()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Each preference must have event_type (string) and enabled (bool)"));
        }

        std::string eventType = item["event_type"].get<std::string>();
        bool enabled = item["enabled"].get<bool>();

        db_.execute(
            "INSERT INTO notification_preferences (user_id, event_type, enabled) "
            "VALUES ($1, $2, $3) "
            "ON CONFLICT (user_id, event_type) DO UPDATE SET enabled = $3",
            {std::to_string(userId), eventType, enabled ? "true" : "false"});
    }

    return getPreferences(userId);
}

// ─── Event Helpers ───────────────────────────────────────────

void NotificationService::notifyChannelMessage(int channelId, int senderId,
                                                const std::string& senderName,
                                                const std::string& channelName,
                                                const std::string& preview) {
    auto members = db_.query(
        "SELECT user_id FROM channel_members WHERE channel_id = $1",
        {std::to_string(channelId)});

    std::string targetUrl = "/chat/" + std::to_string(channelId);

    for (const auto& row : members) {
        int memberId = row.getInt("user_id");
        if (memberId == senderId) continue;

        // Skip users actively viewing this channel — they see messages in real-time
        if (isUserViewingChannelFn_ && isUserViewingChannelFn_(memberId, channelId)) continue;

        // Coalesce: check for a recent unread notification for this channel
        auto existing = db_.queryOne(
            "SELECT id FROM notifications "
            "WHERE user_id = $1 AND type = 'chat_message' AND target_url = $2 "
            "  AND is_read = false AND created_at > NOW() - INTERVAL '5 minutes' "
            "ORDER BY created_at DESC LIMIT 1",
            {std::to_string(memberId), targetUrl});

        if (existing) {
            // Count recent unread notifications for this channel to build coalesced title
            auto countRow = db_.queryOne(
                "SELECT COUNT(*) AS cnt FROM notifications "
                "WHERE user_id = $1 AND type = 'chat_message' AND target_url = $2 "
                "  AND is_read = false AND created_at > NOW() - INTERVAL '5 minutes'",
                {std::to_string(memberId), targetUrl});
            int msgCount = countRow ? countRow->getInt("cnt") + 1 : 2;

            std::string title = std::to_string(msgCount) + " new messages in #" + channelName;
            std::string body = senderName + ": " + (preview.size() > 80 ? StringUtil::utf8Prefix(preview, 80) + "..." : preview);

            db_.execute(
                "UPDATE notifications SET title = $1, body = $2, created_at = NOW() WHERE id = $3",
                {title, body, std::to_string(existing->getInt("id"))});

            pushUpdatedNotification(memberId, existing->getInt("id"));
        } else {
            // First message — create new notification
            std::string title = senderName + " in #" + channelName;
            std::string body = preview.size() > 100 ? StringUtil::utf8Prefix(preview, 100) + "..." : preview;
            create(memberId, "chat_message", title, body, targetUrl);
        }
    }
}

void NotificationService::notifyFolderShared(int sharerUserId, const std::string& sharerName,
                                              int targetUserId, int folderId,
                                              const std::string& folderName) {
    std::string title = sharerName + " shared a folder with you";
    std::string body = "\"" + folderName + "\" is now accessible to you";
    std::string targetUrl = "/files/" + std::to_string(folderId);

    create(targetUserId, "file_shared", title, body, targetUrl);
}

// ─── Presence ────────────────────────────────────────────────

void NotificationService::updateLastActive(int userId) {
    db_.execute(
        "UPDATE users SET last_active = NOW() WHERE id = $1",
        {std::to_string(userId)});
}

// ─── Push Helpers ────────────────────────────────────────────

void NotificationService::pushUpdatedNotification(int userId, int notificationId) {
    auto row = db_.queryOne(
        "SELECT id, user_id, type, title, body, target_url, is_read, created_at "
        "FROM notifications WHERE id = $1",
        {std::to_string(notificationId)});
    if (!row) return;

    JsonValue notification;
    notification["id"] = row->getInt("id");
    notification["user_id"] = row->getInt("user_id");
    notification["type"] = row->get("type");
    notification["title"] = row->get("title");
    notification["body"] = row->get("body");
    notification["target_url"] = row->get("target_url");
    notification["is_read"] = false;
    notification["created_at"] = pgToIso(row->get("created_at"));

    // Push the updated notification — unread count hasn't changed
    pushNotification(userId, notification);
}

void NotificationService::pushNotification(int userId, const JsonValue& notification) {
    // 1. Try WS. WebSocketManager::sendToUser is a no-op if user has no
    //    active connections, so unconditional dispatch is safe.
    if (sendToUserFn_) {
        JsonValue msg;
        msg["type"] = "notification:new";
        msg["notification"] = notification;
        sendToUserFn_(userId, Json::serialize(msg));
    }

    // 2. Push fan-out for offline recipients only.
    if (!pushService_) return;
    if (isUserOnlineFn_ && isUserOnlineFn_(userId)) return;

    // Reap completed futures to keep the pending queue bounded.
    {
        std::lock_guard<std::mutex> lg(pendingMutex_);
        pendingPushSends_.erase(
            std::remove_if(pendingPushSends_.begin(), pendingPushSends_.end(),
                [](std::future<void>& f) {
                    return !f.valid() ||
                           f.wait_for(std::chrono::seconds(0)) == std::future_status::ready;
                }),
            pendingPushSends_.end());
    }

    std::string title = notification.value("title", std::string());
    std::string body  = notification.value("body", std::string());
    JsonValue data = JsonValue::object();
    data["target_url"] = notification.value("target_url", std::string());
    data["notification_id"] = notification.value("id", 0);
    data["type"] = notification.value("type", std::string());

    auto fut = pushService_->send(userId, title, body, data);
    {
        std::lock_guard<std::mutex> lg(pendingMutex_);
        pendingPushSends_.push_back(std::move(fut));
    }
}

void NotificationService::pushUnreadCount(int userId) {
    if (!sendToUserFn_) return;

    auto countResult = getUnreadCount(userId);
    if (countResult.isErr()) return;

    JsonValue msg;
    msg["type"] = "notification:count";
    msg["unread_count"] = countResult.value()["unread_count"];
    sendToUserFn_(userId, Json::serialize(msg));
}

} // namespace forge
