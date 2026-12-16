#include "ChatController.h"
#include "../core/HttpResponse.h"
#include "../core/Middleware.h"
#include "../services/ChatService.h"
#include "../services/NotificationService.h"
#include "../util/StringUtil.h"
#include "../util/Constants.h"
#include "../util/Json.h"
#include "../util/Logger.h"

namespace forge {

ChatController::ChatController(ChatService& chatService)
    : chatService_(chatService) {}

void ChatController::setNotificationService(NotificationService* svc) {
    notificationService_ = svc;
}

void ChatController::setWebSocketBroadcast(WsBroadcastFn fn) {
    wsBroadcast_ = std::move(fn);
}

void ChatController::setWebSocketSubscribe(WsChannelSubFn fn) {
    wsSubscribe_ = std::move(fn);
}

void ChatController::setWebSocketUnsubscribe(WsChannelSubFn fn) {
    wsUnsubscribe_ = std::move(fn);
}

void ChatController::setWebSocketSendToUser(WsSendToUserFn fn) {
    wsSendToUser_ = std::move(fn);
}

// ─── Channel Endpoints ──────────────────────────────────────

void ChatController::createChannel(RequestContext& ctx) {
    auto name = requireBodyString(ctx, "name");
    if (!name) return;
    if (!validateMaxLength(ctx, *name, "name", constants::MAX_CHANNEL_NAME_LENGTH)) return;
    bool isPublic = ctx.parsedBody &&
                    ctx.parsedBody->contains("is_public") &&
                    (*ctx.parsedBody)["is_public"].is_boolean() &&
                    (*ctx.parsedBody)["is_public"].get<bool>();
    auto result = chatService_.createChannel(ctx.userId, *name, isPublic);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (wsSubscribe_) {
        wsSubscribe_(ctx.userId, result.value()["id"].get<int>());
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void ChatController::listChannels(RequestContext& ctx) {
    auto result = chatService_.listChannels(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ChatController::listPublicChannels(RequestContext& ctx) {
    auto result = chatService_.listPublicChannels(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ChatController::getChannel(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto result = chatService_.getChannel(ctx.userId, *channelId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ChatController::updateChannel(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto name = requireBodyString(ctx, "name");
    if (!name) return;
    if (!validateMaxLength(ctx, *name, "name", constants::MAX_CHANNEL_NAME_LENGTH)) return;
    std::optional<bool> isPublic;
    if (ctx.parsedBody && ctx.parsedBody->contains("is_public") &&
        (*ctx.parsedBody)["is_public"].is_boolean()) {
        isPublic = (*ctx.parsedBody)["is_public"].get<bool>();
    }
    auto result = chatService_.updateChannel(ctx.userId, ctx.userRole, *channelId, *name, isPublic);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ChatController::deleteChannel(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto result = chatService_.deleteChannel(ctx.userId, ctx.userRole, *channelId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    // Notify every member directly (they might not be on the broadcast list
    // anymore after the archive) and then drop them from the WS subscription
    // so future broadcasts for this channel go nowhere.
    JsonValue event;
    event["type"] = "chat:channel:archive";
    event["channelId"] = *channelId;
    std::string payload = event.dump();
    for (int memberId : result.value()) {
        if (wsSendToUser_) wsSendToUser_(memberId, payload);
        if (wsUnsubscribe_) wsUnsubscribe_(memberId, *channelId);
    }

    ctx.respond(HttpResponse::noContent());
}

// ─── Message Endpoints ──────────────────────────────────────

void ChatController::listMessages(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    int beforeId = ctx.queryParamInt("before", 0);
    int limit = parseLimit(ctx);

    auto result = chatService_.getMessages(ctx.userId, *channelId, beforeId, limit);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ChatController::sendMessage(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto content = requireBodyString(ctx, "content");
    if (!content) return;
    if (!validateMaxLength(ctx, *content, "content", constants::MAX_MESSAGE_LENGTH)) return;
    std::optional<int> attachmentFileId = optionalBodyInt(ctx, "attachment_file_id");
    auto result = chatService_.sendMessage(ctx.userId, *channelId, *content, attachmentFileId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    // Broadcast via WebSocket so other users get real-time delivery
    if (wsBroadcast_) {
        JsonValue broadcast;
        broadcast["type"] = "chat:message";
        broadcast["channelId"] = *channelId;
        broadcast["message"] = result.value();
        wsBroadcast_(*channelId, Json::serialize(broadcast), ctx.userId);
    }

    // Notify offline channel members (DB rows + push fan-out), mirroring the
    // WebSocket send path. Without this, REST-only sends silently skip them.
    if (notificationService_) {
        std::string senderName = chatService_.getUsername(ctx.userId);
        std::string channelName = chatService_.getChannelName(*channelId);
        std::string preview = content->size() > 100 ? StringUtil::utf8Prefix(*content, 100) + "..." : *content;
        notificationService_->notifyChannelMessage(
            *channelId, ctx.userId, senderName, channelName, preview);
    }

    ctx.respond(HttpResponse::created(result.value().dump()));
}

void ChatController::editMessage(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto msgId = parsePathInt(ctx, "msgId");
    if (!msgId) return;

    auto content = requireBodyString(ctx, "content");
    if (!content) return;
    if (!validateMaxLength(ctx, *content, "content", constants::MAX_MESSAGE_LENGTH)) return;
    auto result = chatService_.editMessage(ctx.userId, *msgId, *content);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    // Broadcast edit to other channel members via WebSocket
    if (wsBroadcast_) {
        JsonValue broadcast;
        broadcast["type"] = "chat:edit";
        broadcast["channelId"] = *channelId;
        broadcast["messageId"] = *msgId;
        broadcast["message"] = result.value();
        wsBroadcast_(*channelId, Json::serialize(broadcast), ctx.userId);
    }

    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ChatController::deleteMessage(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto msgId = parsePathInt(ctx, "msgId");
    if (!msgId) return;

    auto result = chatService_.deleteMessage(ctx.userId, ctx.userRole, *msgId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    // Broadcast delete to other channel members via WebSocket
    if (wsBroadcast_) {
        JsonValue broadcast;
        broadcast["type"] = "chat:delete";
        broadcast["channelId"] = *channelId;
        broadcast["messageId"] = *msgId;
        wsBroadcast_(*channelId, Json::serialize(broadcast), ctx.userId);
    }

    ctx.respond(HttpResponse::noContent());
}

// ─── Membership Endpoints ───────────────────────────────────

void ChatController::joinChannel(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto result = chatService_.joinChannel(ctx.userId, *channelId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (wsSubscribe_) wsSubscribe_(ctx.userId, *channelId);
    ctx.respond(HttpResponse::ok(R"({"joined":true})"));
}

void ChatController::leaveChannel(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto result = chatService_.leaveChannel(ctx.userId, *channelId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (wsUnsubscribe_) wsUnsubscribe_(ctx.userId, *channelId);
    ctx.respond(HttpResponse::ok(R"({"left":true})"));
}

void ChatController::listMembers(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto result = chatService_.listMembers(ctx.userId, *channelId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ChatController::addMember(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto userId = requireBodyInt(ctx, "user_id");
    if (!userId) return;

    auto result = chatService_.addMember(ctx.userId, ctx.userRole, *channelId, *userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (wsSubscribe_) wsSubscribe_(*userId, *channelId);
    ctx.respond(HttpResponse::ok(R"({"added":true})"));
}

void ChatController::removeMember(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto targetUserId = parsePathInt(ctx, "userId");
    if (!targetUserId) return;

    auto result = chatService_.removeMember(ctx.userId, ctx.userRole, *channelId, *targetUserId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (wsUnsubscribe_) wsUnsubscribe_(*targetUserId, *channelId);
    ctx.respond(HttpResponse::noContent());
}

void ChatController::markRead(RequestContext& ctx) {
    auto channelId = parsePathInt(ctx, "id");
    if (!channelId) return;

    auto messageId = requireBodyInt(ctx, "messageId");
    if (!messageId) return;
    auto result = chatService_.markRead(ctx.userId, *channelId, *messageId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(R"({"marked":true})"));
}

} // namespace forge
