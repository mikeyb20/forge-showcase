#include "ChatService.h"
#include "NotificationService.h"
#include "../api/ActivityController.h"
#include "../db/SqlTime.h"
#include "../util/Logger.h"

namespace forge {

namespace {

std::optional<std::string> validateChannelName(const std::string& name) {
    if (name.empty() || name.size() > 128) {
        return "Channel name must be 1-128 characters";
    }
    return std::nullopt;
}

std::optional<std::string> validateMessageContent(const std::string& content) {
    if (content.empty() || content.size() > 10000) {
        return "Message content must be 1-10000 characters";
    }
    return std::nullopt;
}

bool isOwnerOrAdmin(int ownerId, int userId, const std::string& userRole) {
    return userId == ownerId || userRole == "admin";
}

// created_by is NULL once the creator's account is deleted (migration 021).
// 0 matches no user, so such a channel is managed by admins only.
int channelCreatorId(const Row& row) {
    return row.isNull("created_by") ? 0 : row.getInt("created_by");
}

const std::string CHANNEL_WITH_METADATA_SELECT =
    "SELECT c.id, c.name, c.type, c.created_by, c.created_at, c.is_public, "
    "  (SELECT COUNT(*) FROM channel_members cm2 WHERE cm2.channel_id = c.id) AS member_count, "
    "  (SELECT COUNT(*) FROM messages m "
    "   WHERE m.channel_id = c.id AND m.deleted_at IS NULL "
    "   AND m.sender_id != $1 "
    "   AND m.id > COALESCE("
    "     (SELECT last_read_message_id FROM message_reads mr "
    "      WHERE mr.channel_id = c.id AND mr.user_id = $1), 0)) AS unread_count, "
    "  (SELECT MAX(m2.created_at) FROM messages m2 "
    "   WHERE m2.channel_id = c.id AND m2.deleted_at IS NULL) AS last_message_at ";

} // anonymous namespace

ChatService::ChatService(Database& db, ActivityController* activityController)
    : db_(db), activityController_(activityController) {
    // Backfill missing read watermarks for existing channel members.
    // Members without a watermark row see all messages as unread (COALESCE to 0).
    // Set their watermark to the latest message so they start at 0 unread.
    db_.execute(
        "INSERT INTO message_reads (channel_id, user_id, last_read_message_id) "
        "SELECT cm.channel_id, cm.user_id, "
        "  (SELECT MAX(id) FROM messages WHERE channel_id = cm.channel_id) "
        "FROM channel_members cm "
        "WHERE NOT EXISTS ("
        "  SELECT 1 FROM message_reads mr "
        "  WHERE mr.channel_id = cm.channel_id AND mr.user_id = cm.user_id) "
        "AND EXISTS ("
        "  SELECT 1 FROM messages WHERE channel_id = cm.channel_id) "
        "ON CONFLICT (channel_id, user_id) DO NOTHING");
}

void ChatService::initializeReadWatermark(int channelId, int userId) {
    auto row = db_.queryOne(
        "SELECT MAX(id) AS max_id FROM messages WHERE channel_id = $1",
        {std::to_string(channelId)});
    if (!row || row->isNull("max_id")) return;  // no messages yet — unread naturally 0
    db_.execute(
        "INSERT INTO message_reads (channel_id, user_id, last_read_message_id) "
        "VALUES ($1, $2, $3) ON CONFLICT (channel_id, user_id) DO NOTHING",
        {std::to_string(channelId), std::to_string(userId), row->get("max_id")});
}

// ─── Helpers ────────────────────────────────────────────────

JsonValue ChatService::channelToJson(const Row& row) {
    JsonValue ch;
    ch["id"] = row.getInt("id");
    ch["name"] = row.getAsJson("name");
    ch["type"] = row.get("type");
    ch["created_by"] = row.getIntAsJson("created_by");
    ch["created_at"] = pgToIso(row.get("created_at"));
    if (row.columns.count("is_public")) {
        ch["is_public"] = row.getBool("is_public");
    }
    return ch;
}

JsonValue ChatService::channelWithMetadataToJson(const Row& row) {
    auto ch = channelToJson(row);
    ch["unread_count"] = row.getInt("unread_count");
    ch["last_message_at"] = pgToIsoJson(row, "last_message_at");
    if (row.columns.count("member_count")) {
        ch["member_count"] = row.getInt("member_count");
    }
    if (row.columns.count("is_member")) {
        ch["is_member"] = row.getBool("is_member");
    }
    return ch;
}

JsonValue ChatService::messageToJson(const Row& row) {
    JsonValue msg;
    msg["id"] = row.getInt("id");
    msg["channel_id"] = row.getInt("channel_id");
    msg["sender_id"] = row.getInt("sender_id");
    msg["content"] = row.get("content");
    msg["created_at"] = pgToIso(row.get("created_at"));
    msg["edited_at"] = pgToIsoJson(row, "edited_at");
    // Sender fields are present only in queries that JOIN with the users table
    // (sendMessage, getMessages, editMessage). Absent in non-JOIN results.
    if (row.columns.count("sender_name")) {
        msg["sender_name"] = row.get("sender_name");
    }
    if (row.columns.count("sender_display_name")) {
        msg["sender_display_name"] = row.getAsJson("sender_display_name");
    }
    if (row.columns.count("sender_avatar")) {
        msg["sender_avatar"] = row.getAsJson("sender_avatar");
    }
    // Attachment is present only in queries that LEFT JOIN files
    // (sendMessage, getMessages, editMessage). Column absent ⇒ omit entirely.
    if (row.columns.count("attachment_file_id")) {
        if (row.isNull("attachment_file_id")) {
            msg["attachment"] = nullptr;
        } else {
            JsonValue att;
            att["file_id"] = row.getInt("attachment_file_id");
            att["filename"] = row.get("attachment_filename");
            att["mime_type"] = row.get("attachment_mime");
            att["size_bytes"] = row.getInt64("attachment_size");
            msg["attachment"] = std::move(att);
        }
    }
    return msg;
}

// ─── Channel CRUD ───────────────────────────────────────────

SvcResult<JsonValue> ChatService::createChannel(int creatorId, const std::string& name, bool isPublic) {
    if (auto err = validateChannelName(name)) return SvcResult<JsonValue>::err(ServiceError::badRequest(*err));

    auto existing = db_.queryOne(
        "SELECT id FROM chat_channels WHERE name = $1 AND archived_at IS NULL",
        {name});
    if (existing) {
        return SvcResult<JsonValue>::err(ServiceError::conflict("Channel name already exists"));
    }

    auto txResult = db_.beginTransaction();
    if (!txResult) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to begin transaction"));
    }
    auto tx = txResult.takeValue();

    auto rows = tx.query(
        "INSERT INTO chat_channels (name, type, created_by, is_public) "
        "VALUES ($1, 'group', $2, $3) RETURNING *",
        {name, std::to_string(creatorId), isPublic ? "true" : "false"});
    if (rows.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to create channel"));
    }

    int channelId = rows[0].getInt("id");

    tx.execute(
        "INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
        {std::to_string(channelId), std::to_string(creatorId)});

    initializeReadWatermark(channelId, creatorId);

    auto commitResult = tx.commit();
    if (!commitResult) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to commit transaction"));
    }

    if (activityController_) {
        activityController_->logActivity(
            creatorId, "channel.created", "channel", channelId, "{}");
    }

    return SvcResult<JsonValue>::ok(channelToJson(rows[0]));
}

SvcResult<JsonValue> ChatService::listChannels(int userId) {
    // Asked on every chat open and badge refresh: prepared once per connection (item 21, 1h).
    auto rows = db_.queryPrepared(
        "chat_list_channels",
        CHANNEL_WITH_METADATA_SELECT +
        "FROM chat_channels c "
        "JOIN channel_members cm ON c.id = cm.channel_id "
        "WHERE cm.user_id = $1 AND c.archived_at IS NULL "
        "ORDER BY last_message_at DESC NULLS LAST, c.created_at DESC",
        {std::to_string(userId)});

    JsonValue channels = JsonValue::array();
    for (const auto& row : rows) {
        channels.push_back(channelWithMetadataToJson(row));
    }

    JsonValue result;
    result["channels"] = std::move(channels);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> ChatService::listPublicChannels(int userId) {
    auto rows = db_.queryPrepared(
        "chat_list_public_channels",
        CHANNEL_WITH_METADATA_SELECT +
        ", EXISTS(SELECT 1 FROM channel_members cm3 "
        "         WHERE cm3.channel_id = c.id AND cm3.user_id = $1) AS is_member "
        "FROM chat_channels c "
        "WHERE c.is_public = true AND c.archived_at IS NULL "
        "ORDER BY member_count DESC, c.created_at DESC",
        {std::to_string(userId)});

    JsonValue channels = JsonValue::array();
    for (const auto& row : rows) {
        channels.push_back(channelWithMetadataToJson(row));
    }

    JsonValue result;
    result["channels"] = std::move(channels);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> ChatService::getChannel(int userId, int channelId) {
    auto channel = db_.queryOne(
        "SELECT is_public FROM chat_channels WHERE id = $1 AND archived_at IS NULL",
        {std::to_string(channelId)});
    if (!channel) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Channel not found"));
    }

    if (!isMember(userId, channelId) && !channel->getBool("is_public")) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not a member of this channel"));
    }

    auto row = db_.queryOne(
        CHANNEL_WITH_METADATA_SELECT +
        "FROM chat_channels c "
        "WHERE c.id = $2 AND c.archived_at IS NULL",
        {std::to_string(userId), std::to_string(channelId)});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Channel not found"));
    }

    return SvcResult<JsonValue>::ok(channelWithMetadataToJson(*row));
}

SvcResult<JsonValue> ChatService::updateChannel(int userId, const std::string& userRole,
                                              int channelId, const std::string& name,
                                              std::optional<bool> isPublic) {
    if (auto err = validateChannelName(name)) return SvcResult<JsonValue>::err(ServiceError::badRequest(*err));

    auto channel = db_.queryOne(
        "SELECT created_by FROM chat_channels WHERE id = $1 AND archived_at IS NULL",
        {std::to_string(channelId)});
    if (!channel) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Channel not found"));
    }

    if (!isOwnerOrAdmin(channelCreatorId(*channel), userId, userRole)) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Only the channel creator or an admin can update this channel"));
    }

    auto dup = db_.queryOne(
        "SELECT id FROM chat_channels WHERE name = $1 AND id != $2 AND archived_at IS NULL",
        {name, std::to_string(channelId)});
    if (dup) {
        return SvcResult<JsonValue>::err(ServiceError::conflict("Channel name already exists"));
    }

    if (isPublic.has_value()) {
        db_.execute(
            "UPDATE chat_channels SET name = $1, is_public = $3 WHERE id = $2",
            {name, std::to_string(channelId), *isPublic ? "true" : "false"});
    } else {
        db_.execute(
            "UPDATE chat_channels SET name = $1 WHERE id = $2",
            {name, std::to_string(channelId)});
    }

    auto updated = db_.queryOne(
        "SELECT id, name, type, created_by, created_at, is_public FROM chat_channels WHERE id = $1",
        {std::to_string(channelId)});
    if (!updated) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to retrieve updated channel"));
    }

    return SvcResult<JsonValue>::ok(channelToJson(*updated));
}

SvcResult<std::vector<int>> ChatService::deleteChannel(int userId, const std::string& userRole, int channelId) {
    auto channel = db_.queryOne(
        "SELECT created_by FROM chat_channels WHERE id = $1 AND archived_at IS NULL",
        {std::to_string(channelId)});
    if (!channel) {
        return SvcResult<std::vector<int>>::err(ServiceError::notFound("Channel not found"));
    }

    if (!isOwnerOrAdmin(channelCreatorId(*channel), userId, userRole)) {
        return SvcResult<std::vector<int>>::err(
            ServiceError::forbidden("Only the channel creator or an admin can delete this channel"));
    }

    // Capture members BEFORE archiving so the controller can broadcast to
    // everyone who was subscribed at the moment of deletion.
    std::vector<int> memberIds = getChannelMemberIds(channelId);

    db_.execute("UPDATE chat_channels SET archived_at = NOW() WHERE id = $1",
                {std::to_string(channelId)});

    return SvcResult<std::vector<int>>::ok(std::move(memberIds));
}

// ─── Membership ─────────────────────────────────────────────

bool ChatService::isMember(int userId, int channelId) const {
    auto row = db_.queryOne(
        "SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2",
        {std::to_string(channelId), std::to_string(userId)});
    return row.has_value();
}

SvcResult<void> ChatService::joinChannel(int userId, int channelId) {
    auto channel = db_.queryOne(
        "SELECT id, is_public FROM chat_channels WHERE id = $1 AND archived_at IS NULL",
        {std::to_string(channelId)});
    if (!channel || !channel->getBool("is_public")) {
        return SvcResult<void>::err(ServiceError::notFound("Channel not found"));
    }

    if (isMember(userId, channelId)) {
        return SvcResult<void>::err(ServiceError::conflict("Already a member of this channel"));
    }

    db_.execute(
        "INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
        {std::to_string(channelId), std::to_string(userId)});

    initializeReadWatermark(channelId, userId);

    return SvcResult<void>::ok();
}

SvcResult<void> ChatService::leaveChannel(int userId, int channelId) {
    if (!isMember(userId, channelId)) {
        return SvcResult<void>::err(ServiceError::forbidden("Not a member of this channel"));
    }

    db_.execute(
        "DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2",
        {std::to_string(channelId), std::to_string(userId)});

    return SvcResult<void>::ok();
}

SvcResult<JsonValue> ChatService::listMembers(int userId, int channelId) {
    if (!isMember(userId, channelId)) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not a member of this channel"));
    }

    auto rows = db_.query(
        "SELECT u.id, u.username, u.display_name, u.avatar_path, cm.joined_at "
        "FROM channel_members cm "
        "JOIN users u ON cm.user_id = u.id "
        "WHERE cm.channel_id = $1 "
        "ORDER BY cm.joined_at",
        {std::to_string(channelId)});

    JsonValue members = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue member;
        member["user_id"] = row.getInt("id");
        member["username"] = row.get("username");
        member["display_name"] = row.getAsJson("display_name");
        member["avatar_path"] = row.getAsJson("avatar_path");
        member["joined_at"] = row.get("joined_at");
        members.push_back(std::move(member));
    }

    JsonValue result;
    result["members"] = std::move(members);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<void> ChatService::addMember(int actorId, const std::string& actorRole,
                                     int channelId, int targetUserId) {
    auto channel = db_.queryOne(
        "SELECT created_by FROM chat_channels WHERE id = $1 AND archived_at IS NULL",
        {std::to_string(channelId)});
    if (!channel) {
        return SvcResult<void>::err(ServiceError::notFound("Channel not found"));
    }

    if (!isOwnerOrAdmin(channelCreatorId(*channel), actorId, actorRole)) {
        return SvcResult<void>::err(ServiceError::forbidden("Only the channel creator or an admin can add members"));
    }

    auto user = db_.queryOne(
        "SELECT id FROM users WHERE id = $1",
        {std::to_string(targetUserId)});
    if (!user) {
        return SvcResult<void>::err(ServiceError::notFound("User not found"));
    }

    if (isMember(targetUserId, channelId)) {
        return SvcResult<void>::err(ServiceError::conflict("User is already a member of this channel"));
    }

    db_.execute(
        "INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
        {std::to_string(channelId), std::to_string(targetUserId)});

    initializeReadWatermark(channelId, targetUserId);

    return SvcResult<void>::ok();
}

SvcResult<void> ChatService::removeMember(int actorId, const std::string& actorRole,
                                        int channelId, int targetUserId) {
    auto channel = db_.queryOne(
        "SELECT created_by FROM chat_channels WHERE id = $1 AND archived_at IS NULL",
        {std::to_string(channelId)});
    if (!channel) {
        return SvcResult<void>::err(ServiceError::notFound("Channel not found"));
    }

    if (!isOwnerOrAdmin(channelCreatorId(*channel), actorId, actorRole)) {
        return SvcResult<void>::err(ServiceError::forbidden("Only the channel creator or an admin can remove members"));
    }

    if (channelCreatorId(*channel) == targetUserId) {
        return SvcResult<void>::err(ServiceError::forbidden("Cannot remove the channel creator"));
    }

    if (!isMember(targetUserId, channelId)) {
        return SvcResult<void>::err(ServiceError::notFound("User is not a member of this channel"));
    }

    db_.execute(
        "DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2",
        {std::to_string(channelId), std::to_string(targetUserId)});

    return SvcResult<void>::ok();
}

// ─── Messages ───────────────────────────────────────────────

std::optional<ServiceError> ChatService::validateMessageInput(const std::string& content,
                                                             bool hasAttachment) {
    // Empty content is allowed only when an attachment is present.
    if (hasAttachment) {
        if (content.size() > 10000) {
            return ServiceError::badRequest("Message content must be 0-10000 characters");
        }
        return std::nullopt;
    }
    if (auto err = validateMessageContent(content)) {
        return ServiceError::badRequest(*err);
    }
    return std::nullopt;
}

std::optional<ServiceError> ChatService::checkAttachmentOwnership(
    int senderId, std::optional<int> attachmentFileId) {
    if (!attachmentFileId.has_value()) return std::nullopt;
    auto owned = db_.queryOne(
        "SELECT 1 FROM files WHERE id = $1 AND owner_id = $2",
        {std::to_string(*attachmentFileId), std::to_string(senderId)});
    if (!owned) {
        return ServiceError::badRequest("Attachment not found or not owned by you");
    }
    return std::nullopt;
}

SvcResult<JsonValue> ChatService::sendMessage(int senderId, int channelId,
                                            const std::string& content,
                                            std::optional<int> attachmentFileId) {
    if (auto err = validateMessageInput(content, attachmentFileId.has_value())) {
        return SvcResult<JsonValue>::err(*err);
    }

    auto channel = db_.queryOne(
        "SELECT 1 FROM chat_channels WHERE id = $1 AND archived_at IS NULL",
        {std::to_string(channelId)});
    if (!channel) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Channel not found"));
    }

    if (!isMember(senderId, channelId)) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not a member of this channel"));
    }

    if (auto err = checkAttachmentOwnership(senderId, attachmentFileId)) {
        return SvcResult<JsonValue>::err(*err);
    }

    // Branch the INSERT column list so we never bind a NULL attachment param.
    std::vector<std::string> params = {
        std::to_string(channelId), std::to_string(senderId), content};
    std::string insertCte;
    if (attachmentFileId.has_value()) {
        insertCte =
            "WITH inserted AS (INSERT INTO messages "
            "(channel_id, sender_id, content, attachment_file_id) "
            "VALUES ($1, $2, $3, $4) RETURNING *) ";
        params.push_back(std::to_string(*attachmentFileId));
    } else {
        insertCte =
            "WITH inserted AS (INSERT INTO messages "
            "(channel_id, sender_id, content) VALUES ($1, $2, $3) RETURNING *) ";
    }

    auto rows = db_.query(
        insertCte +
        "SELECT i.id, i.channel_id, i.sender_id, i.content, i.edited_at, i.created_at, "
        "  i.attachment_file_id, af.filename AS attachment_filename, "
        "  af.mime_type AS attachment_mime, af.size_bytes AS attachment_size, "
        "  u.username AS sender_name, u.display_name AS sender_display_name, "
        "  u.avatar_path AS sender_avatar "
        "FROM inserted i JOIN users u ON i.sender_id = u.id "
        "LEFT JOIN files af ON af.id = i.attachment_file_id",
        params);

    if (rows.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to send message"));
    }

    if (activityController_) {
        activityController_->logActivity(
            senderId, "message.sent", "channel", channelId, "{}");
    }

    return SvcResult<JsonValue>::ok(messageToJson(rows[0]));
}

SvcResult<JsonValue> ChatService::getMessages(int userId, int channelId,
                                            int beforeId, int limit) {
    if (!isMember(userId, channelId)) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not a member of this channel"));
    }

    if (limit <= 0 || limit > 100) limit = 50;

    std::string sql =
        "SELECT m.id, m.channel_id, m.sender_id, m.content, m.edited_at, m.created_at, "
        "  m.attachment_file_id, af.filename AS attachment_filename, "
        "  af.mime_type AS attachment_mime, af.size_bytes AS attachment_size, "
        "  u.username AS sender_name, u.display_name AS sender_display_name, "
        "  u.avatar_path AS sender_avatar "
        "FROM messages m "
        "JOIN users u ON m.sender_id = u.id "
        "LEFT JOIN files af ON af.id = m.attachment_file_id "
        "WHERE m.channel_id = $1 AND m.deleted_at IS NULL";

    std::vector<std::string> params = {std::to_string(channelId)};

    if (beforeId > 0) {
        sql += " AND m.id < $2";
        params.push_back(std::to_string(beforeId));
    }

    sql += " ORDER BY m.id DESC LIMIT $" +
           std::to_string(params.size() + 1);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);

    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue messages = JsonValue::array();
    for (auto it = rows.rbegin(); it != rows.rend(); ++it) {
        messages.push_back(messageToJson(*it));
    }

    JsonValue result;
    result["messages"] = std::move(messages);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        result["next_cursor"] = rows.back().getInt("id");
    }
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> ChatService::editMessage(int userId, int messageId,
                                            const std::string& newContent) {
    if (auto err = validateMessageContent(newContent)) return SvcResult<JsonValue>::err(ServiceError::badRequest(*err));

    auto msg = db_.queryOne(
        "SELECT sender_id, channel_id FROM messages WHERE id = $1 AND deleted_at IS NULL",
        {std::to_string(messageId)});
    if (!msg) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Message not found"));
    }

    if (msg->getInt("sender_id") != userId) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("You can only edit your own messages"));
    }

    db_.execute(
        "UPDATE messages SET content = $1, edited_at = NOW() WHERE id = $2",
        {newContent, std::to_string(messageId)});

    auto updated = db_.queryOne(
        "SELECT m.id, m.channel_id, m.sender_id, m.content, m.edited_at, m.created_at, "
        "  m.attachment_file_id, af.filename AS attachment_filename, "
        "  af.mime_type AS attachment_mime, af.size_bytes AS attachment_size, "
        "  u.username AS sender_name, u.display_name AS sender_display_name, "
        "  u.avatar_path AS sender_avatar "
        "FROM messages m JOIN users u ON m.sender_id = u.id "
        "LEFT JOIN files af ON af.id = m.attachment_file_id WHERE m.id = $1",
        {std::to_string(messageId)});
    if (!updated) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to retrieve updated message"));
    }

    return SvcResult<JsonValue>::ok(messageToJson(*updated));
}

SvcResult<void> ChatService::deleteMessage(int userId, const std::string& userRole,
                                         int messageId) {
    auto msg = db_.queryOne(
        "SELECT sender_id FROM messages WHERE id = $1 AND deleted_at IS NULL",
        {std::to_string(messageId)});
    if (!msg) {
        return SvcResult<void>::err(ServiceError::notFound("Message not found"));
    }

    if (!isOwnerOrAdmin(msg->getInt("sender_id"), userId, userRole)) {
        return SvcResult<void>::err(ServiceError::forbidden("You can only delete your own messages"));
    }

    db_.execute(
        "UPDATE messages SET deleted_at = NOW() WHERE id = $1",
        {std::to_string(messageId)});

    return SvcResult<void>::ok();
}

// ─── Read Receipts ──────────────────────────────────────────

SvcResult<void> ChatService::markRead(int userId, int channelId, int messageId) {
    if (!isMember(userId, channelId)) {
        return SvcResult<void>::err(ServiceError::forbidden("Not a member of this channel"));
    }

    db_.execute(
        "INSERT INTO message_reads (channel_id, user_id, last_read_message_id) "
        "VALUES ($1, $2, $3) "
        "ON CONFLICT (channel_id, user_id) DO UPDATE "
        "SET last_read_message_id = GREATEST(message_reads.last_read_message_id, $3), "
        "    read_at = NOW()",
        {std::to_string(channelId), std::to_string(userId), std::to_string(messageId)});

    // Reading the channel also clears its chat_message notifications for this
    // user, so the notification badge doesn't linger after the messages are seen.
    if (notificationService_) {
        notificationService_->markChannelRead(userId, channelId);
    }

    return SvcResult<void>::ok();
}

int ChatService::getUnreadCount(int userId, int channelId) {
    auto row = db_.queryOne(
        "SELECT COUNT(*) AS cnt FROM messages "
        "WHERE channel_id = $1 AND deleted_at IS NULL "
        "AND sender_id != $2 "
        "AND id > COALESCE("
        "  (SELECT last_read_message_id FROM message_reads "
        "   WHERE channel_id = $1 AND user_id = $2), 0)",
        {std::to_string(channelId), std::to_string(userId)});
    if (!row) return 0;
    return row->getInt("cnt");
}

// ─── WebSocket Helpers ──────────────────────────────────────

std::vector<int> ChatService::getUserChannelIds(int userId) {
    auto rows = db_.query(
        "SELECT channel_id FROM channel_members WHERE user_id = $1",
        {std::to_string(userId)});

    std::vector<int> ids;
    ids.reserve(rows.size());
    for (const auto& row : rows) {
        ids.push_back(row.getInt("channel_id"));
    }
    return ids;
}

std::string ChatService::getUsername(int userId) {
    auto row = db_.queryOne(
        "SELECT username FROM users WHERE id = $1",
        {std::to_string(userId)});
    return row ? row->get("username") : "";
}

std::string ChatService::getChannelName(int channelId) {
    auto row = db_.queryOne(
        "SELECT name FROM chat_channels WHERE id = $1",
        {std::to_string(channelId)});
    return row ? row->get("name") : "";
}

std::vector<int> ChatService::getChannelMemberIds(int channelId) {
    auto rows = db_.query(
        "SELECT user_id FROM channel_members WHERE channel_id = $1",
        {std::to_string(channelId)});
    std::vector<int> ids;
    ids.reserve(rows.size());
    for (const auto& row : rows) {
        ids.push_back(row.getInt("user_id"));
    }
    return ids;
}

} // namespace forge
