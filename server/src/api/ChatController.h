#pragma once

#include "../core/Middleware.h"

#include <functional>
#include <optional>
#include <string>

namespace forge {

class ChatService;
class NotificationService;

class ChatController {
public:
    explicit ChatController(ChatService& chatService);

    // Optional: when set, REST message sends also fan out notifications +
    // push to offline members, mirroring the WebSocket send path.
    void setNotificationService(NotificationService* svc);

    // Broadcast callback: (channelId, json, excludeUserId)
    using WsBroadcastFn = std::function<void(int channelId, const std::string& json, int excludeUserId)>;
    void setWebSocketBroadcast(WsBroadcastFn fn);

    // Channel subscription callbacks: (userId, channelId)
    using WsChannelSubFn = std::function<void(int userId, int channelId)>;
    void setWebSocketSubscribe(WsChannelSubFn fn);
    void setWebSocketUnsubscribe(WsChannelSubFn fn);

    // Direct-to-user callback: (userId, rawJson). Used by deleteChannel to
    // push chat:channel:archive to every member since they were likely
    // unsubscribed from the channel's broadcast list immediately after.
    using WsSendToUserFn = std::function<void(int userId, const std::string& json)>;
    void setWebSocketSendToUser(WsSendToUserFn fn);

    void createChannel(RequestContext& ctx);      // POST /api/v1/chat/channels
    void listChannels(RequestContext& ctx);       // GET  /api/v1/chat/channels
    void listPublicChannels(RequestContext& ctx); // GET  /api/v1/chat/channels/discover
    void getChannel(RequestContext& ctx);         // GET  /api/v1/chat/channels/:id
    void updateChannel(RequestContext& ctx);      // PUT  /api/v1/chat/channels/:id
    void deleteChannel(RequestContext& ctx);      // DEL  /api/v1/chat/channels/:id

    void listMessages(RequestContext& ctx);       // GET  /api/v1/chat/channels/:id/messages
    void sendMessage(RequestContext& ctx);        // POST /api/v1/chat/channels/:id/messages
    void editMessage(RequestContext& ctx);        // PUT  /api/v1/chat/channels/:id/messages/:msgId
    void deleteMessage(RequestContext& ctx);      // DEL  /api/v1/chat/channels/:id/messages/:msgId

    void joinChannel(RequestContext& ctx);        // POST /api/v1/chat/channels/:id/join
    void leaveChannel(RequestContext& ctx);       // POST /api/v1/chat/channels/:id/leave
    void listMembers(RequestContext& ctx);        // GET  /api/v1/chat/channels/:id/members
    void addMember(RequestContext& ctx);          // POST /api/v1/chat/channels/:id/members
    void removeMember(RequestContext& ctx);       // DEL  /api/v1/chat/channels/:id/members/:userId

    void markRead(RequestContext& ctx);           // POST /api/v1/chat/channels/:id/read

private:
    ChatService& chatService_;
    NotificationService* notificationService_ = nullptr;
    WsBroadcastFn wsBroadcast_;
    WsChannelSubFn wsSubscribe_;
    WsChannelSubFn wsUnsubscribe_;
    WsSendToUserFn wsSendToUser_;
};

} // namespace forge
