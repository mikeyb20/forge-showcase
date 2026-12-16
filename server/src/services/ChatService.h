#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"

#include <optional>
#include <string>
#include <vector>

namespace forge {

class ActivityController;
class NotificationService;

class ChatService {
public:
    ChatService(Database& db, ActivityController* activityController);

    // Optional: when set, marking a channel read also clears that channel's
    // chat_message notifications for the user (see markRead).
    void setNotificationService(NotificationService* ns) { notificationService_ = ns; }

    // Channel CRUD
    SvcResult<JsonValue> createChannel(int creatorId, const std::string& name, bool isPublic = false);
    SvcResult<JsonValue> listChannels(int userId);
    SvcResult<JsonValue> listPublicChannels(int userId);
    SvcResult<JsonValue> getChannel(int userId, int channelId);
    SvcResult<JsonValue> updateChannel(int userId, const std::string& userRole,
                                    int channelId, const std::string& name,
                                    std::optional<bool> isPublic = std::nullopt);
    // Archive (soft-delete) a channel. Returns the user IDs of every member at
    // the time of archive so the controller can broadcast chat:channel:archive
    // to each one over WebSocket.
    SvcResult<std::vector<int>> deleteChannel(int userId, const std::string& userRole, int channelId);

    // Membership
    SvcResult<void> joinChannel(int userId, int channelId);
    SvcResult<void> leaveChannel(int userId, int channelId);
    SvcResult<JsonValue> listMembers(int userId, int channelId);
    SvcResult<void> addMember(int actorId, const std::string& actorRole, int channelId, int targetUserId);
    SvcResult<void> removeMember(int actorId, const std::string& actorRole, int channelId, int targetUserId);
    bool isMember(int userId, int channelId) const;

    // Messages
    SvcResult<JsonValue> sendMessage(int senderId, int channelId, const std::string& content,
                                     std::optional<int> attachmentFileId = std::nullopt);
    SvcResult<JsonValue> getMessages(int userId, int channelId, int beforeId, int limit);
    SvcResult<JsonValue> editMessage(int userId, int messageId, const std::string& newContent);
    SvcResult<void> deleteMessage(int userId, const std::string& userRole, int messageId);

    // Read receipts
    SvcResult<void> markRead(int userId, int channelId, int messageId);
    int getUnreadCount(int userId, int channelId);

    // Helpers for WebSocket
    std::vector<int> getUserChannelIds(int userId);
    std::string getUsername(int userId);
    std::string getChannelName(int channelId);

private:
    void initializeReadWatermark(int channelId, int userId);

    // Internal: used by deleteChannel to capture the member list before archiving.
    std::vector<int> getChannelMemberIds(int channelId);

    JsonValue channelToJson(const Row& row);
    JsonValue channelWithMetadataToJson(const Row& row);
    JsonValue messageToJson(const Row& row);

    // sendMessage guard helpers (extracted to keep sendMessage focused).
    // Each returns std::nullopt when the input is valid, else the error to return.
    std::optional<ServiceError> validateMessageInput(const std::string& content, bool hasAttachment);
    std::optional<ServiceError> checkAttachmentOwnership(int senderId,
                                                         std::optional<int> attachmentFileId);

    Database& db_;
    ActivityController* activityController_;
    NotificationService* notificationService_ = nullptr;
};

} // namespace forge
