#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <functional>
#include <future>
#include <mutex>
#include <string>
#include <vector>

namespace forge {

class PushService;

class NotificationService {
public:
    explicit NotificationService(Database& db);

    using SendToUserFn = std::function<void(int userId, const std::string& jsonMsg)>;
    using IsUserOnlineFn = std::function<bool(int userId)>;
    using IsUserViewingChannelFn = std::function<bool(int userId, int channelId)>;
    void setSendToUser(SendToUserFn fn);
    void setIsUserOnline(IsUserOnlineFn fn);
    void setIsUserViewingChannel(IsUserViewingChannelFn fn);
    void setPushService(PushService* svc);

    // Core: check prefs -> insert row -> push via WS
    void create(int userId, const std::string& type, const std::string& title,
                const std::string& body, const std::string& targetUrl);

    // Worker-thread-safe delivery: checks prefs, inserts the notification row, and sends a push,
    // but does NOT touch WebSocket state (sendToUser/isUserOnline are event-loop-only — see
    // WebSocket.h:177). Use from SchedulerService handlers. Always pushes (no online-gate — a
    // reminder should reach the device regardless of an active web session).
    void createScheduled(int userId, const std::string& type, const std::string& title,
                         const std::string& body, const std::string& targetUrl);

    // REST methods
    SvcResult<JsonValue> getNotifications(int userId, int limit, const std::string& cursor, bool unreadOnly);
    SvcResult<JsonValue> getUnreadCount(int userId);
    SvcResult<void> markRead(int userId, int notificationId);
    SvcResult<JsonValue> markAllRead(int userId);
    // Marks this user's unread chat_message notifications for a channel read
    // (called when the channel itself is marked read). Pushes the updated count.
    SvcResult<void> markChannelRead(int userId, int channelId);
    SvcResult<JsonValue> getPreferences(int userId);
    SvcResult<JsonValue> updatePreferences(int userId, const JsonValue& prefs);

    // Event helpers (called from other services)
    void notifyChannelMessage(int channelId, int senderId, const std::string& senderName,
                              const std::string& channelName, const std::string& preview);
    void notifyFolderShared(int sharerUserId, const std::string& sharerName,
                            int targetUserId, int folderId, const std::string& folderName);

    // Presence helper
    void updateLastActive(int userId);

private:
    void pushNotification(int userId, const JsonValue& notification);
    void pushUnreadCount(int userId);
    void pushUpdatedNotification(int userId, int notificationId);

    Database& db_;
    SendToUserFn sendToUserFn_;
    IsUserOnlineFn isUserOnlineFn_;
    IsUserViewingChannelFn isUserViewingChannelFn_;
    PushService* pushService_ = nullptr;
    std::vector<std::future<void>> pendingPushSends_;
    std::mutex pendingMutex_;
};

} // namespace forge
