#pragma once

#include "../util/Constants.h"
#include "../util/Json.h"
#include "RateLimiter.h"

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace forge {

struct Connection;
struct RequestContext;
class AuthService;
class ChatService;
class NotificationService;
class SystemStatsService;

// ─── Accept Key ──────────────────────────────────────────────

std::string computeWebSocketAcceptKey(const std::string& clientKey);

// ─── Frame Parser ────────────────────────────────────────────

class WebSocketFrameParser {
public:
    enum class State {
        ReadHeader,
        ReadExtendedLen16,
        ReadExtendedLen64,
        ReadMaskKey,
        ReadPayload,
        Complete,
        Error
    };

    // Feed bytes, return number consumed. May need multiple feeds for one frame.
    size_t feed(const char* data, size_t len);

    void reset();

    State state() const { return state_; }
    bool isComplete() const { return state_ == State::Complete; }
    bool isError() const { return state_ == State::Error; }

    bool fin() const { return fin_; }
    uint8_t opcode() const { return opcode_; }
    const std::string& payload() const { return payload_; }

private:
    State state_ = State::ReadHeader;
    bool fin_ = false;
    uint8_t opcode_ = 0;
    bool masked_ = false;
    uint64_t payloadLen_ = 0;
    uint8_t maskKey_[4] = {};
    std::string payload_;
    size_t payloadRead_ = 0;
    // For multi-byte reads (header, extended length, mask key)
    uint8_t headerBuf_[2] = {};
    size_t headerBufPos_ = 0;
    uint8_t lenBuf_[8] = {};
    size_t lenBufPos_ = 0;
    size_t lenBufNeeded_ = 0;
    size_t maskBufPos_ = 0;

    static constexpr uint64_t MAX_FRAME_SIZE = constants::MAX_WEBSOCKET_FRAME_SIZE;
};

// ─── Frame Builders (server → client, unmasked) ─────────────

namespace ws {
    std::string buildTextFrame(const std::string& payload);
    std::string buildBinaryFrame(const std::string& payload);
    std::string buildCloseFrame(uint16_t code = 1000);
    std::string buildPingFrame(const std::string& data = "");
    std::string buildPongFrame(const std::string& data = "");
}

// ─── WebSocket State (per-connection) ────────────────────────

struct WebSocketState {
    int userId = 0;
    std::string userRole;
    std::string username;
    WebSocketFrameParser frameParser;
    std::string fragmentBuffer;
    uint8_t fragmentOpcode = 0;
    std::chrono::steady_clock::time_point lastPongReceived;
    // Last proof that the page's JS is alive: set at upgrade and on every valid
    // client text message (presence:heartbeat every 30 s from the SDK client).
    // Protocol PONGs do NOT refresh it: a proxy or the browser's network stack
    // can keep answering pings for a connection whose page is already gone.
    std::chrono::steady_clock::time_point lastAppHeartbeat;
    bool closeSent = false;
    bool closeReceived = false;
    bool needsInitialFrames = false;
    bool needsPresenceList = true;  // Send presence:list on first heartbeat as fallback
    int activeChannelId = 0;  // 0 = no channel focused
    // Expiry (unix seconds) of the access token the socket was opened with (audit A-17).
    int64_t tokenExpiresAt = 0;
    bool authExpiredSent = false;
    std::unique_ptr<RateLimiter> messageLimiter;  // per-connection token bucket for chat:* frames
};

// ─── WebSocket Manager ──────────────────────────────────────

class WebSocketManager {
public:
    using ConnectionResolver = std::function<Connection*(int fd)>;
    using EpollArmWriter = std::function<void(int fd)>;
    using ConnectionCloser = std::function<void(int fd)>;

    WebSocketManager(ConnectionResolver resolver, EpollArmWriter armWrite,
                     ConnectionCloser closer, AuthService& authService);

    // Called from Server
    void handleUpgrade(RequestContext& ctx);
    void onData(Connection& conn, const char* data, size_t len);
    void sendInitialFrames(Connection& conn, int fd);
    void removeConnection(int fd);
    void sendPings();
    std::vector<int> getStaleConnections(std::chrono::seconds timeout) const;
    // Connections with no app-level message (presence:heartbeat or any other
    // valid client message) for longer than `timeout`. Catches leftover sockets
    // that still answer protocol pings after the page navigated away.
    std::vector<int> getAppHeartbeatStaleConnections(std::chrono::seconds timeout) const;

    // Send to specific connection
    void sendFrame(int fd, const std::string& frame);
    void sendClose(int fd, uint16_t code);

    // Per-connection chat:* message rate limit (applied to each new connection).
    void setMessageRateLimitConfig(int maxTokens, int refillRate);

    // Audit A-17: a socket lives no longer than the access token it was opened with
    // (plus AUTH_GRACE), so logout, demotion or deletion reach it within one token
    // lifetime. Sends close CLOSE_AUTH_EXPIRED to newly expired sockets; returns the
    // ones that already got it AUTH_CLOSE_WAIT ago and still haven't closed, for the
    // caller to drop. The SDK refreshes its token on that close code and reconnects.
    static constexpr uint16_t CLOSE_AUTH_EXPIRED = 4001;
    static constexpr int64_t AUTH_GRACE_SECONDS = 60;
    static constexpr int64_t AUTH_CLOSE_WAIT_SECONDS = 30;
    std::vector<int> expireAuth(int64_t nowUnixSeconds);
    // T1: "sign out everywhere" for userId (0 = every user). Sends CLOSE_AUTH_EXPIRED
    // to each of their sockets now (the SDK then refreshes, which fails, and signs out)
    // and lets expireAuth drop any that don't close within AUTH_CLOSE_WAIT_SECONDS.
    // Event-loop only: AuthService posts it there. Returns sockets asked to close.
    int closeUserConnections(int userId, int64_t nowUnixSeconds);

    // Public-Forge N2/N3. The client offers two subprotocols: PROTOCOL and
    // AUTH_PROTOCOL_PREFIX + <access token>; the server answers with PROTOCOL, so the
    // token never sits in a URL (proxy access logs keep URLs, not this header).
    static constexpr const char* PROTOCOL = "forge.v1";
    static constexpr const char* AUTH_PROTOCOL_PREFIX = "forge.auth.";
    // Browser origins allowed to open the socket, besides the server's own host.
    void setAllowedOrigins(std::vector<std::string> origins);
    // Accept the old /ws?token= form (phone builds from before 2026-12-13).
    // Default true; set ws_query_token=false once every phone runs a newer build.
    void setAllowQueryToken(bool allow);
    // Origin rule: no Origin (not a browser) passes; otherwise it must be in
    // `allowed` or name the same host the request was sent to (Host, or
    // X-Forwarded-Host from a proxy), so the phone app and LAN addresses work.
    static bool originAllowed(const std::string& origin, const std::string& host,
                              const std::string& forwardedHost,
                              const std::vector<std::string>& allowed);

    // Service integration
    void setChatService(ChatService* chatService);
    void setNotificationService(NotificationService* ns);
    void setSystemStatsService(SystemStatsService* ss);
    void broadcastStats();
    // Targeted activity:new delivery (privacy rule): only the acting user's own
    // connections and connections whose token role is "admin" receive it.
    // Event-loop-only, like every other method touching the tracking maps.
    void broadcastActivity(int actorUserId, const std::string& jsonMsg);

    // User-level messaging and presence
    void sendToUser(int userId, const std::string& jsonMsg);
    bool isUserOnline(int userId) const;
    bool isUserViewingChannel(int userId, int channelId) const;
    std::vector<int> getOnlineUserIds() const;

    // Subscription management
    void subscribe(int fd, int channelId);
    void unsubscribe(int fd, int channelId);
    void subscribeUser(int userId, int channelId);
    void unsubscribeUser(int userId, int channelId);
    void sendToChannel(int channelId, const std::string& jsonMsg, int excludeFd = -1);
    void sendToChannelExcludeUser(int channelId, const std::string& jsonMsg, int excludeUserId);

private:
    void processFrame(Connection& conn);
    void handleControlFrame(Connection& conn, uint8_t opcode, bool fin, const std::string& payload);
    void onMessage(Connection& conn, const std::string& message);
    void handleClose(Connection& conn, const std::string& payload);
    void handleChatSend(Connection& conn, const JsonValue& json);
    void handleChatTyping(Connection& conn, const JsonValue& json);
    void handleChatRead(Connection& conn, const JsonValue& json);
    void handleChatFocus(Connection& conn, const JsonValue& json);
    bool requireChatService(Connection& conn);
    void initializeConnection(Connection& conn, int fd, int userId);
    void closeWithProtocolError(Connection& conn, const char* reason);
    void sendWsError(int fd, const std::string& message, const std::string& code);

    ConnectionResolver resolveConnection_;
    EpollArmWriter armWrite_;
    ConnectionCloser closeConnection_;
    AuthService& authService_;
    ChatService* chatService_ = nullptr;
    NotificationService* notificationService_ = nullptr;
    RateLimiter::Config msgRateLimitConfig_{
        constants::WS_RATE_LIMIT_MAX, constants::WS_RATE_LIMIT_REFILL, 60};
    std::vector<std::string> allowedOrigins_{"http://localhost:3000"};
    bool allowQueryToken_ = true;

    void broadcastPresence(int userId, const std::string& status);
    void sendPresenceList(int fd);

    // Tracking maps (single-threaded, no mutex)
    std::unordered_map<int, int> fdToUser_;
    std::unordered_map<int, std::unordered_set<int>> userConnections_;
    std::unordered_map<int, std::unordered_set<int>> channelSubs_;
    std::unordered_set<int> statsSubscribers_;
    SystemStatsService* statsService_ = nullptr;

    std::chrono::steady_clock::time_point lastPingSent_;

public:
    static constexpr std::chrono::seconds PING_INTERVAL{30};
    static constexpr std::chrono::seconds STALE_TIMEOUT{120};
    // 3 missed beats at Chrome's hidden-tab timer floor (~1/min); 6 at the
    // SDK's normal 30 s heartbeat (DEFAULT_HEARTBEAT_MS in forge-sdk ws/client.ts).
    static constexpr std::chrono::seconds APP_HEARTBEAT_TIMEOUT{180};
    // A connection's chat focus only counts while its page is sending app
    // messages: 2 missed SDK heartbeats (30 s) plus slack. Shorter than the
    // reap timeout so a ghost socket stops suppressing chat notifications
    // within ~75 s, while a throttled hidden tab is not closed outright.
    static constexpr std::chrono::seconds FOCUS_HEARTBEAT_TIMEOUT{75};
};

} // namespace forge
