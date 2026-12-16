#include "WebSocket.h"
#include "Connection.h"
#include "Middleware.h"
#include "HttpResponse.h"
#include "../auth/ApiTokenService.h"
#include "../auth/AuthService.h"
#include "../services/ChatService.h"
#include "../services/NotificationService.h"
#include "../services/SystemStatsService.h"
#include "../util/Crypto.h"
#include "../util/Json.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

#include <algorithm>
#include <cstring>

namespace forge {

// ─── Accept Key ──────────────────────────────────────────────

// RFC 6455 section 1.3 GUID, appended to Sec-WebSocket-Key before hashing.
// Every client (browsers, React Native, websockets) uses this same value.
static const std::string WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

std::string computeWebSocketAcceptKey(const std::string& clientKey) {
    std::string combined = clientKey + WS_MAGIC_GUID;
    std::string sha1Digest = Crypto::sha1Raw(combined);
    return Crypto::base64Encode(sha1Digest);
}

// ─── Frame Parser ────────────────────────────────────────────

size_t WebSocketFrameParser::feed(const char* data, size_t len) {
    size_t consumed = 0;

    while (consumed < len && state_ != State::Complete && state_ != State::Error) {
        switch (state_) {
            case State::ReadHeader: {
                // Accumulate 2 header bytes (may arrive one at a time)
                while (consumed < len && headerBufPos_ < 2) {
                    headerBuf_[headerBufPos_++] = static_cast<uint8_t>(data[consumed++]);
                }
                if (headerBufPos_ < 2) return consumed;

                uint8_t byte0 = headerBuf_[0];
                uint8_t byte1 = headerBuf_[1];

                fin_ = (byte0 & 0x80) != 0;
                uint8_t rsv = (byte0 >> 4) & 0x07;
                if (rsv != 0) {
                    state_ = State::Error;
                    return consumed;
                }
                opcode_ = byte0 & 0x0F;
                masked_ = (byte1 & 0x80) != 0;

                // Clients MUST mask frames
                if (!masked_) {
                    state_ = State::Error;
                    return consumed;
                }

                uint8_t lenField = byte1 & 0x7F;

                if (lenField <= 125) {
                    payloadLen_ = lenField;
                    if (payloadLen_ > MAX_FRAME_SIZE) {
                        state_ = State::Error;
                        return consumed;
                    }
                    maskBufPos_ = 0;
                    state_ = State::ReadMaskKey;
                } else if (lenField == 126) {
                    lenBufPos_ = 0;
                    lenBufNeeded_ = 2;
                    state_ = State::ReadExtendedLen16;
                } else {  // 127
                    lenBufPos_ = 0;
                    lenBufNeeded_ = 8;
                    state_ = State::ReadExtendedLen64;
                }
                break;
            }

            case State::ReadExtendedLen16: {
                while (consumed < len && lenBufPos_ < lenBufNeeded_) {
                    lenBuf_[lenBufPos_++] = static_cast<uint8_t>(data[consumed++]);
                }
                if (lenBufPos_ < lenBufNeeded_) return consumed;

                payloadLen_ = (static_cast<uint64_t>(lenBuf_[0]) << 8) |
                              static_cast<uint64_t>(lenBuf_[1]);
                if (payloadLen_ > MAX_FRAME_SIZE) {
                    state_ = State::Error;
                    return consumed;
                }
                maskBufPos_ = 0;
                state_ = State::ReadMaskKey;
                break;
            }

            case State::ReadExtendedLen64: {
                while (consumed < len && lenBufPos_ < lenBufNeeded_) {
                    lenBuf_[lenBufPos_++] = static_cast<uint8_t>(data[consumed++]);
                }
                if (lenBufPos_ < lenBufNeeded_) return consumed;

                payloadLen_ = 0;
                for (unsigned i = 0; i < 8; i++) {
                    payloadLen_ = (payloadLen_ << 8) | lenBuf_[i];
                }
                // MSB must be 0 per RFC 6455
                if ((payloadLen_ >> 63) != 0) {
                    state_ = State::Error;
                    return consumed;
                }
                if (payloadLen_ > MAX_FRAME_SIZE) {
                    state_ = State::Error;
                    return consumed;
                }
                maskBufPos_ = 0;
                state_ = State::ReadMaskKey;
                break;
            }

            case State::ReadMaskKey: {
                while (consumed < len && maskBufPos_ < 4) {
                    maskKey_[maskBufPos_++] = static_cast<uint8_t>(data[consumed++]);
                }
                if (maskBufPos_ < 4) return consumed;

                payloadRead_ = 0;
                payload_.clear();
                if (payloadLen_ > 0) {
                    payload_.reserve(static_cast<size_t>(payloadLen_));
                    state_ = State::ReadPayload;
                } else {
                    state_ = State::Complete;
                }
                break;
            }

            case State::ReadPayload: {
                size_t remaining = static_cast<size_t>(payloadLen_) - payloadRead_;
                size_t available = len - consumed;
                size_t toRead = std::min(remaining, available);

                // Unmask as we append
                size_t startOffset = payloadRead_;
                for (size_t i = 0; i < toRead; i++) {
                    char unmasked = data[consumed + i] ^
                                    static_cast<char>(maskKey_[(startOffset + i) % 4]);
                    payload_.push_back(unmasked);
                }
                consumed += toRead;
                payloadRead_ += toRead;

                if (payloadRead_ == static_cast<size_t>(payloadLen_)) {
                    state_ = State::Complete;
                }
                break;
            }

            case State::Complete:
            case State::Error:
                return consumed;
        }
    }

    return consumed;
}

void WebSocketFrameParser::reset() {
    state_ = State::ReadHeader;
    fin_ = false;
    opcode_ = 0;
    masked_ = false;
    payloadLen_ = 0;
    std::memset(maskKey_, 0, 4);
    payload_.clear();
    payloadRead_ = 0;
    headerBufPos_ = 0;
    std::memset(headerBuf_, 0, 2);
    std::memset(lenBuf_, 0, 8);
    lenBufPos_ = 0;
    lenBufNeeded_ = 0;
    maskBufPos_ = 0;
}

// ─── Frame Builders ──────────────────────────────────────────

namespace {

constexpr uint8_t OP_TEXT   = 0x1;
constexpr uint8_t OP_BINARY = 0x2;
constexpr uint8_t OP_CLOSE  = 0x8;
constexpr uint8_t OP_PING   = 0x9;
constexpr uint8_t OP_PONG   = 0xA;

std::string buildFrame(uint8_t opcode, const std::string& payload, bool fin = true) {
    std::string frame;

    uint8_t byte0 = opcode;
    if (fin) byte0 |= 0x80;

    frame.push_back(static_cast<char>(byte0));

    // Server frames are NOT masked (mask bit = 0)
    uint64_t len = payload.size();
    if (len <= 125) {
        frame.push_back(static_cast<char>(len));
    } else if (len <= 65535) {
        frame.push_back(static_cast<char>(126));
        frame.push_back(static_cast<char>((len >> 8) & 0xFF));
        frame.push_back(static_cast<char>(len & 0xFF));
    } else {
        frame.push_back(static_cast<char>(127));
        for (int i = 7; i >= 0; i--) {
            frame.push_back(static_cast<char>((len >> (i * 8)) & 0xFF));
        }
    }

    frame.append(payload);
    return frame;
}

} // anonymous namespace

namespace ws {

std::string buildTextFrame(const std::string& payload) {
    return buildFrame(OP_TEXT, payload);
}

std::string buildBinaryFrame(const std::string& payload) {
    return buildFrame(OP_BINARY, payload);
}

std::string buildCloseFrame(uint16_t code) {
    std::string payload;
    payload.push_back(static_cast<char>((code >> 8) & 0xFF));
    payload.push_back(static_cast<char>(code & 0xFF));
    return buildFrame(OP_CLOSE, payload);
}

std::string buildPingFrame(const std::string& data) {
    return buildFrame(OP_PING, data);
}

std::string buildPongFrame(const std::string& data) {
    return buildFrame(OP_PONG, data);
}

} // namespace ws

// ─── WebSocket Manager ──────────────────────────────────────

WebSocketManager::WebSocketManager(ConnectionResolver resolver, EpollArmWriter armWrite,
                                   ConnectionCloser closer, AuthService& authService)
    : resolveConnection_(std::move(resolver))
    , armWrite_(std::move(armWrite))
    , closeConnection_(std::move(closer))
    , authService_(authService)
    , lastPingSent_(std::chrono::steady_clock::now()) {}

void WebSocketManager::handleUpgrade(RequestContext& ctx) {
    const auto& request = ctx.request;
    Connection& conn = ctx.connection;

    // Validate required headers
    std::string upgradeHeader = StringUtil::toLower(request.getHeader("upgrade"));
    std::string connectionHeader = StringUtil::toLower(request.getHeader("connection"));
    std::string wsVersion = request.getHeader("sec-websocket-version");
    std::string wsKey = request.getHeader("sec-websocket-key");

    if (upgradeHeader != "websocket" || connectionHeader.find("upgrade") == std::string::npos) {
        ctx.respond(HttpResponse::badRequest("Missing or invalid Upgrade headers"));
        return;
    }
    if (wsVersion != "13") {
        ctx.respond(HttpResponse::badRequest("Unsupported WebSocket version"));
        return;
    }
    if (wsKey.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing Sec-WebSocket-Key"));
        return;
    }

    // Origin check (N3): a page on another site must not open a socket with the
    // visitor's credentials. Checked before the token is looked at.
    const std::string origin = request.getHeader("origin");
    if (!originAllowed(origin, request.getHeader("host"), request.getHeader("x-forwarded-host"),
                       allowedOrigins_)) {
        Logger::info("ws", "WebSocket refused: origin not allowed", {{"origin", origin}});
        ctx.respond(HttpResponse::forbidden("Origin not allowed"));
        return;
    }

    // Token (N2): from Sec-WebSocket-Protocol "forge.auth.<token>" next to "forge.v1";
    // the old ?token= form only while ws_query_token allows it.
    bool offeredProtocol = false;
    std::string token;
    {
        const std::string offered = request.getHeader("sec-websocket-protocol");
        const std::string prefix = AUTH_PROTOCOL_PREFIX;
        size_t start = 0;
        while (start <= offered.size()) {
            size_t comma = offered.find(',', start);
            std::string item = StringUtil::trim(offered.substr(
                start, comma == std::string::npos ? std::string::npos : comma - start));
            if (item == PROTOCOL) offeredProtocol = true;
            else if (item.size() > prefix.size() && item.compare(0, prefix.size(), prefix) == 0) {
                token = item.substr(prefix.size());
            }
            if (comma == std::string::npos) break;
            start = comma + 1;
        }
    }
    if (!token.empty() && !offeredProtocol) {
        // The answer must name a protocol the client offered, and never the token one.
        ctx.respond(HttpResponse::badRequest(std::string("Sec-WebSocket-Protocol must offer ") + PROTOCOL));
        return;
    }
    bool tokenFromQuery = false;
    if (token.empty()) {
        auto q = request.queryParams.find("token");
        if (q != request.queryParams.end() && !q->second.empty()) {
            if (!allowQueryToken_) {
                ctx.respond(HttpResponse::unauthorized(
                    "Send the token in Sec-WebSocket-Protocol, not the URL"));
                return;
            }
            token = q->second;
            tokenFromQuery = true;
        }
    }
    if (token.empty()) {
        ctx.respond(HttpResponse::unauthorized("Missing authentication token"));
        return;
    }

    // API tokens never open the WebSocket (Forge Hub AC-33); not tried as a JWT.
    if (ApiTokenService::looksLikeApiToken(token)) {
        Logger::info("tokens", "API token refused: WebSocket handshake",
                     {{"prefix", ApiTokenService::prefixOf(token)}});
        ctx.respond(HttpResponse::unauthorized("API tokens cannot open the WebSocket"));
        return;
    }

    // Validate JWT
    auto claims = authService_.validateAccessToken(token);
    if (!claims) {
        ctx.respond(HttpResponse::unauthorized("Invalid or expired token"));
        return;
    }
    if (tokenFromQuery) {
        Logger::info("ws", "WebSocket token sent in the URL (old client; set ws_query_token=false when all are updated)",
                     {{"user_id", claims->userId}});
    }

    // Compute accept key
    std::string acceptKey = computeWebSocketAcceptKey(wsKey);

    // Build 101 response manually (not via HttpResponse — we need a raw handshake)
    std::string response =
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Accept: " + acceptKey + "\r\n" +
        (offeredProtocol ? std::string("Sec-WebSocket-Protocol: ") + PROTOCOL + "\r\n" : std::string()) +
        "\r\n";

    conn.appendWrite(response);

    // Transition to WebSocket state
    conn.state = ConnectionState::WebSocket;
    conn.wsState = std::make_unique<WebSocketState>();
    conn.wsState->userId = claims->userId;
    conn.wsState->userRole = claims->role;
    conn.wsState->tokenExpiresAt = claims->expiresAt;
    conn.wsState->lastPongReceived = std::chrono::steady_clock::now();
    conn.wsState->lastAppHeartbeat = conn.wsState->lastPongReceived;
    conn.wsState->messageLimiter = std::make_unique<RateLimiter>(msgRateLimitConfig_);

    // Register in tracking maps
    int fd = conn.fdRaw();
    fdToUser_[fd] = claims->userId;
    userConnections_[claims->userId].insert(fd);

    Logger::info("ws", "WebSocket upgrade",
                 {{"fd", fd}, {"user_id", claims->userId}, {"role", claims->role}});

    initializeConnection(conn, fd, claims->userId);
}

void WebSocketManager::initializeConnection(Connection& conn, int fd, int userId) {
    // Populate username and auto-subscribe to chat channels
    if (chatService_) {
        conn.wsState->username = chatService_->getUsername(userId);
        auto channelIds = chatService_->getUserChannelIds(userId);
        for (int chId : channelIds) {
            subscribe(conn.fdRaw(), chId);
        }
    }

    // Presence: broadcast online if this is the user's first connection
    if (userConnections_[userId].size() == 1) {
        broadcastPresence(userId, "online");
    }

    // DEFER initial frames — don't send them in the same TCP segment as the 101
    // response. Store the userId so we can send them on the first data event.
    conn.wsState->needsInitialFrames = true;
}

void WebSocketManager::sendInitialFrames(Connection& conn, int fd) {
    int userId = conn.wsState->userId;
    conn.wsState->needsInitialFrames = false;

    // Send presence list to newly connected client
    sendPresenceList(fd);

    // Push initial unread notification count
    if (notificationService_) {
        auto countResult = notificationService_->getUnreadCount(userId);
        if (countResult.isOk()) {
            JsonValue msg;
            msg["type"] = "notification:count";
            msg["unread_count"] = countResult.value()["unread_count"];
            sendFrame(fd, ws::buildTextFrame(Json::serialize(msg)));
        }
    }

    // Push initial chat unread counts
    if (chatService_) {
        auto channelIds = chatService_->getUserChannelIds(userId);
        JsonValue counts;
        for (int chId : channelIds) {
            int unread = chatService_->getUnreadCount(userId, chId);
            if (unread > 0) {
                counts[std::to_string(chId)] = unread;
            }
        }
        JsonValue msg;
        msg["type"] = "chat:unread";
        msg["counts"] = std::move(counts);
        sendFrame(fd, ws::buildTextFrame(Json::serialize(msg)));
    }
}

void WebSocketManager::onData(Connection& conn, const char* data, size_t len) {
    if (!conn.wsState) return;

    auto& parser = conn.wsState->frameParser;
    size_t offset = 0;

    while (offset < len) {
        size_t consumed = parser.feed(data + offset, len - offset);
        offset += consumed;

        if (parser.isError()) {
            closeWithProtocolError(conn, "Frame parse error, closing");
            return;
        }

        if (parser.isComplete()) {
            int fd = conn.fdRaw();
            processFrame(conn);
            if (!resolveConnection_(fd)) return;  // connection was closed
            parser.reset();
        }

        if (consumed == 0) break;  // need more data
    }
}

void WebSocketManager::handleControlFrame(Connection& conn, uint8_t opcode,
                                           bool fin, const std::string& payload) {
    if (!fin) {
        closeWithProtocolError(conn, "Fragmented control frame, closing");
        return;
    }

    switch (opcode) {
        case OP_CLOSE:
            handleClose(conn, payload);
            return;
        case OP_PING:
            sendFrame(conn.fdRaw(), ws::buildPongFrame(payload));
            return;
        case OP_PONG:
            conn.wsState->lastPongReceived = std::chrono::steady_clock::now();
            Logger::info("ws", "Pong received", {{"fd", conn.fdRaw()}, {"user_id", conn.wsState->userId}});
            return;
        default:
            closeWithProtocolError(conn, "Unknown control opcode");
            return;
    }
}

void WebSocketManager::processFrame(Connection& conn) {
    auto& parser = conn.wsState->frameParser;
    uint8_t opcode = parser.opcode();
    bool fin = parser.fin();
    const std::string& payload = parser.payload();

    // Control frames (0x8-0xF) can appear between fragments
    bool isControl = (opcode & 0x8) != 0;

    if (isControl) {
        handleControlFrame(conn, opcode, fin, payload);
        return;
    }

    // Data frames: handle fragmentation
    if (opcode != 0) {
        // Non-continuation frame
        if (!conn.wsState->fragmentBuffer.empty()) {
            // New message while fragments pending — protocol error
            closeWithProtocolError(conn, "New data frame during fragmentation");
            return;
        }

        if (fin) {
            // Complete single-frame message
            onMessage(conn, payload);
        } else {
            // Start of fragmented message
            conn.wsState->fragmentOpcode = opcode;
            conn.wsState->fragmentBuffer = payload;
        }
    } else {
        // Continuation frame (opcode 0)
        if (conn.wsState->fragmentBuffer.empty() && conn.wsState->fragmentOpcode == 0) {
            // Continuation without a start frame — error
            closeWithProtocolError(conn, "Unexpected continuation frame");
            return;
        }

        if (conn.wsState->fragmentBuffer.size() + payload.size() > constants::MAX_WEBSOCKET_FRAME_SIZE) {
            sendClose(conn.fdRaw(), 1009);
            closeConnection_(conn.fdRaw());
            return;
        }
        conn.wsState->fragmentBuffer.append(payload);

        if (fin) {
            // Final fragment — deliver complete message
            onMessage(conn, conn.wsState->fragmentBuffer);
            conn.wsState->fragmentBuffer.clear();
            conn.wsState->fragmentOpcode = 0;
        }
    }
}

void WebSocketManager::onMessage(Connection& conn, const std::string& message) {
    JsonValue json;
    try {
        json = Json::parse(message);
    } catch (...) {
        sendWsError(conn.fdRaw(), "Invalid JSON", "INVALID_JSON");
        return;
    }

    std::string type;
    if (json.contains("type") && json["type"].is_string()) {
        type = json["type"].get<std::string>();
    } else {
        sendWsError(conn.fdRaw(), "Missing 'type' field", "MISSING_TYPE");
        return;
    }

    Logger::debug("ws", "Message received", {{"fd", conn.fdRaw()}, {"type", type}, {"user_id", conn.wsState->userId}});

    // Any well-formed client message proves the page's JS is still running
    // (only page code sends text frames; proxies and the browser's network
    // stack only answer control frames), so it counts as an app heartbeat.
    const auto now = std::chrono::steady_clock::now();
    conn.wsState->lastAppHeartbeat = now;

    if (type == "presence:heartbeat") {
        conn.wsState->lastPongReceived = now;
        Logger::info("ws", "Heartbeat received", {{"fd", conn.fdRaw()}, {"user_id", conn.wsState->userId}});
        // On the first heartbeat, send presence:list as a fallback in case the
        // initial deferred frame was missed (browser WS handler not ready yet).
        if (conn.wsState->needsPresenceList) {
            conn.wsState->needsPresenceList = false;
            sendPresenceList(conn.fdRaw());
        }
        return;
    }

    if (type == "presence:request") {
        Logger::debug("ws", "Presence list requested",
                      {{"fd", conn.fdRaw()}, {"user_id", conn.wsState->userId}});
        sendPresenceList(conn.fdRaw());
        return;
    }

    // Per-connection rate limit for chat actions. Presence/stats frames above
    // already returned and stay exempt (heartbeats must never be throttled).
    if (type == "chat:send" || type == "chat:typing" ||
        type == "chat:read" || type == "chat:focus") {
        if (conn.wsState->messageLimiter && !conn.wsState->messageLimiter->allow("msg")) {
            sendWsError(conn.fdRaw(), "Rate limit exceeded", "RATE_LIMITED");
            return;
        }
    }

    if (type == "chat:send") { handleChatSend(conn, json); return; }
    if (type == "chat:typing") { handleChatTyping(conn, json); return; }
    if (type == "chat:read") { handleChatRead(conn, json); return; }
    if (type == "chat:focus") { handleChatFocus(conn, json); return; }

    if (type == "stats:subscribe") {
        // Server stats are for admins only (audit, matching the dashboard rule).
        if (conn.wsState->userRole != "admin") {
            sendWsError(conn.fdRaw(), "Admin access required", "FORBIDDEN");
            return;
        }
        statsSubscribers_.insert(conn.fdRaw());
        // Send immediate snapshot
        if (statsService_) {
            auto snap = statsService_->collect();
            JsonValue msg;
            msg["type"] = "stats:update";
            msg["stats"] = SystemStatsService::toJson(snap);
            sendFrame(conn.fdRaw(), ws::buildTextFrame(Json::serialize(msg)));
        }
        return;
    }
    if (type == "stats:unsubscribe") {
        statsSubscribers_.erase(conn.fdRaw());
        return;
    }

    // Unknown type
    sendWsError(conn.fdRaw(), "Unknown message type", "UNKNOWN_TYPE");
}

bool WebSocketManager::requireChatService(Connection& conn) {
    if (!chatService_) {
        sendWsError(conn.fdRaw(), "Chat service not available", "SERVICE_UNAVAILABLE");
        return false;
    }
    return true;
}

// Read an optional integer field from a WS JSON payload: absent/null/wrong-type ⇒ nullopt.
static std::optional<int> optionalJsonInt(const JsonValue& j, const char* key) {
    if (j.contains(key) && j[key].is_number_integer()) return j[key].get<int>();
    return std::nullopt;
}

void WebSocketManager::handleChatSend(Connection& conn, const JsonValue& json) {
    if (!requireChatService(conn)) return;

    if (!json.contains("channelId") || !json["channelId"].is_number_integer() ||
        !json.contains("content") || !json["content"].is_string()) {
        sendWsError(conn.fdRaw(), "Missing channelId or content", "INVALID_PAYLOAD");
        return;
    }

    int channelId = json["channelId"].get<int>();
    std::string content = json["content"].get<std::string>();
    int userId = conn.wsState->userId;

    std::optional<int> attachmentFileId = optionalJsonInt(json, "attachment_file_id");

    auto result = chatService_->sendMessage(userId, channelId, content, attachmentFileId);
    if (result.isErr()) {
        sendWsError(conn.fdRaw(), result.error().message, "SEND_FAILED");
        return;
    }

    const auto& msg = result.value();   // reference into local `result`, not into conn — stays valid
    int fd = conn.fdRaw();
    std::string senderName = conn.wsState->username;

    // Ack to sender
    JsonValue ack;
    ack["type"] = "chat:ack";
    ack["channelId"] = channelId;
    ack["messageId"] = msg["id"];
    sendFrame(fd, ws::buildTextFrame(Json::serialize(ack)));
    // NOTE: sendFrame may have closed (and destroyed) `conn` on write-buffer overflow.
    // Do not touch `conn` past this point — use the locals captured above.

    // Broadcast to channel (excluding sender)
    JsonValue broadcast;
    broadcast["type"] = "chat:message";
    broadcast["channelId"] = channelId;
    broadcast["message"] = msg;
    sendToChannel(channelId, Json::serialize(broadcast), fd);

    // Notify offline channel members
    if (notificationService_ && chatService_) {
        std::string channelName = chatService_->getChannelName(channelId);
        std::string preview = content.size() > 100 ? content.substr(0, 100) + "..." : content;
        notificationService_->notifyChannelMessage(
            channelId, userId, senderName, channelName, preview);
    }
}

void WebSocketManager::handleChatTyping(Connection& conn, const JsonValue& json) {
    if (!requireChatService(conn)) return;

    if (!json.contains("channelId") || !json["channelId"].is_number_integer()) {
        sendWsError(conn.fdRaw(), "Missing or invalid channelId", "INVALID_PAYLOAD");
        return;
    }

    int channelId = json["channelId"].get<int>();
    int userId = conn.wsState->userId;

    if (!chatService_->isMember(userId, channelId)) {
        sendWsError(conn.fdRaw(), "Not a member of this channel", "FORBIDDEN");
        return;
    }

    JsonValue notification;
    notification["type"] = "chat:typing";
    notification["channelId"] = channelId;
    notification["userId"] = userId;
    notification["username"] = conn.wsState->username;
    sendToChannel(channelId, Json::serialize(notification), conn.fdRaw());
}

void WebSocketManager::handleChatRead(Connection& conn, const JsonValue& json) {
    if (!requireChatService(conn)) return;

    if (!json.contains("channelId") || !json["channelId"].is_number_integer() ||
        !json.contains("messageId") || !json["messageId"].is_number_integer()) {
        sendWsError(conn.fdRaw(), "Missing channelId or messageId", "INVALID_PAYLOAD");
        return;
    }

    int channelId = json["channelId"].get<int>();
    int messageId = json["messageId"].get<int>();
    int userId = conn.wsState->userId;

    chatService_->markRead(userId, channelId, messageId);
}

void WebSocketManager::handleChatFocus(Connection& conn, const JsonValue& json) {
    int channelId = 0;
    if (json.contains("channelId") && json["channelId"].is_number_integer()) {
        channelId = json["channelId"].get<int>();
    }
    conn.wsState->activeChannelId = channelId;
}

bool WebSocketManager::isUserViewingChannel(int userId, int channelId) const {
    auto it = userConnections_.find(userId);
    if (it == userConnections_.end()) return false;
    const auto now = std::chrono::steady_clock::now();
    for (int fd : it->second) {
        auto* conn = resolveConnection_(fd);
        if (!conn || !conn->wsState || conn->wsState->activeChannelId != channelId) continue;
        // Ignore focus held by a socket whose page stopped sending app
        // messages (ghost connection behind tailscale serve, or a hidden tab).
        if (now - conn->wsState->lastAppHeartbeat > FOCUS_HEARTBEAT_TIMEOUT) continue;
        return true;
    }
    return false;
}

void WebSocketManager::handleClose(Connection& conn, const std::string& payload) {
    conn.wsState->closeReceived = true;

    uint16_t code = 1000;
    if (payload.size() >= 2) {
        code = static_cast<uint16_t>(
            (static_cast<unsigned>(static_cast<uint8_t>(payload[0])) << 8) |
             static_cast<unsigned>(static_cast<uint8_t>(payload[1])));
    }

    Logger::debug("ws", "Close frame received", {{"fd", conn.fdRaw()}, {"code", code}});

    int fd = conn.fdRaw();
    if (!conn.wsState->closeSent) {
        conn.wsState->closeSent = true;     // set before sendFrame; conn still alive here
        sendFrame(fd, ws::buildCloseFrame(code));
    }
    closeConnection_(fd);                    // local fd; idempotent if already closed
}

void WebSocketManager::sendWsError(int fd, const std::string& message, const std::string& code) {
    JsonValue err;
    err["type"] = "error";
    err["message"] = message;
    err["code"] = code;
    sendFrame(fd, ws::buildTextFrame(Json::serialize(err)));
}

void WebSocketManager::closeWithProtocolError(Connection& conn, const char* reason) {
    int fd = conn.fdRaw();
    Logger::warn("ws", reason, {{"fd", fd}});
    conn.wsState->closeSent = true;          // set before sendFrame; conn still alive here
    sendFrame(fd, ws::buildCloseFrame(1002));
    closeConnection_(fd);
}

void WebSocketManager::removeConnection(int fd) {
    auto it = fdToUser_.find(fd);
    if (it != fdToUser_.end()) {
        int userId = it->second;
        Logger::info("ws", "Removing WS connection", {{"fd", fd}, {"user_id", userId}});
        bool wasLastConnection = false;
        auto uit = userConnections_.find(userId);
        if (uit != userConnections_.end()) {
            uit->second.erase(fd);
            if (uit->second.empty()) {
                wasLastConnection = true;
                userConnections_.erase(uit);
            }
        }
        fdToUser_.erase(it);

        if (wasLastConnection) {
            broadcastPresence(userId, "offline");
            if (notificationService_) {
                notificationService_->updateLastActive(userId);
            }
        }
    }

    statsSubscribers_.erase(fd);

    // Remove from all channel subscriptions
    for (auto& [channelId, fds] : channelSubs_) {
        fds.erase(fd);
    }

    // Clean up empty channel sets to prevent slow memory leak
    std::erase_if(channelSubs_, [](const auto& entry) {
        return entry.second.empty();
    });
}

void WebSocketManager::sendPings() {
    auto now = std::chrono::steady_clock::now();
    auto elapsed = std::chrono::duration_cast<std::chrono::seconds>(now - lastPingSent_);

    if (elapsed < PING_INTERVAL) return;

    lastPingSent_ = now;

    Logger::info("ws", "sendPings firing", {{"ws_connections", static_cast<int>(fdToUser_.size())}});

    // Collect fds first to avoid iterator invalidation if sendFrame triggers closeConnection
    std::vector<int> fds;
    fds.reserve(fdToUser_.size());
    for (auto& [fd, userId] : fdToUser_) {
        fds.push_back(fd);
    }

    std::string pingFrame = ws::buildPingFrame();
    int count = 0;
    for (int fd : fds) {
        if (fdToUser_.count(fd)) {
            sendFrame(fd, pingFrame);
            ++count;
        }
    }
    if (count > 0) {
        Logger::info("ws", "Sent pings", {{"count", count}});
    }
}

std::vector<int> WebSocketManager::getStaleConnections(std::chrono::seconds timeout) const {
    auto now = std::chrono::steady_clock::now();
    std::vector<int> stale;

    for (auto& [fd, userId] : fdToUser_) {
        auto* conn = resolveConnection_(fd);
        if (!conn || !conn->wsState) continue;

        auto elapsed = std::chrono::duration_cast<std::chrono::seconds>(
            now - conn->wsState->lastPongReceived);
        if (elapsed > timeout) {
            Logger::info("ws", "Stale connection detected",
                         {{"fd", fd}, {"user_id", userId},
                          {"elapsed_sec", static_cast<int>(elapsed.count())}});
            stale.push_back(fd);
        }
    }

    return stale;
}

std::vector<int> WebSocketManager::getAppHeartbeatStaleConnections(
        std::chrono::seconds timeout) const {
    auto now = std::chrono::steady_clock::now();
    std::vector<int> stale;

    for (auto& [fd, userId] : fdToUser_) {
        auto* conn = resolveConnection_(fd);
        if (!conn || !conn->wsState) continue;

        auto elapsed = std::chrono::duration_cast<std::chrono::seconds>(
            now - conn->wsState->lastAppHeartbeat);
        if (elapsed > timeout) {
            Logger::info("ws", "App heartbeat missing, connection stale",
                         {{"fd", fd}, {"user_id", userId},
                          {"elapsed_sec", static_cast<int>(elapsed.count())},
                          {"active_channel_id", conn->wsState->activeChannelId}});
            stale.push_back(fd);
        }
    }

    return stale;
}

void WebSocketManager::sendFrame(int fd, const std::string& frame) {
    auto* conn = resolveConnection_(fd);
    if (!conn || !conn->wsState) return;

    if (!conn->appendWrite(frame)) {
        Logger::warn("ws", "Write buffer overflow, closing connection", {{"fd", fd}});
        closeConnection_(fd);
        return;
    }
    armWrite_(fd);
}

void WebSocketManager::sendClose(int fd, uint16_t code) {
    auto* conn = resolveConnection_(fd);
    if (!conn || !conn->wsState || conn->wsState->closeSent) return;

    sendFrame(fd, ws::buildCloseFrame(code));
    conn->wsState->closeSent = true;
}

void WebSocketManager::subscribe(int fd, int channelId) {
    channelSubs_[channelId].insert(fd);
}

void WebSocketManager::unsubscribe(int fd, int channelId) {
    auto it = channelSubs_.find(channelId);
    if (it != channelSubs_.end()) {
        it->second.erase(fd);
        if (it->second.empty()) {
            channelSubs_.erase(it);
        }
    }
}

void WebSocketManager::sendToChannel(int channelId, const std::string& jsonMsg, int excludeFd) {
    auto it = channelSubs_.find(channelId);
    if (it == channelSubs_.end()) {
        Logger::info("ws", "sendToChannel: no subscribers",
                     {{"channel_id", channelId}});
        return;
    }

    std::string frame = ws::buildTextFrame(jsonMsg);
    int sent = 0;
    for (int fd : it->second) {
        if (fd == excludeFd) continue;
        sendFrame(fd, frame);
        ++sent;
    }
    Logger::info("ws", "sendToChannel broadcast",
                 {{"channel_id", channelId}, {"subscribers", static_cast<int>(it->second.size())},
                  {"exclude_fd", excludeFd}, {"sent", sent}});
}

void WebSocketManager::sendToChannelExcludeUser(int channelId, const std::string& jsonMsg, int excludeUserId) {
    auto it = channelSubs_.find(channelId);
    if (it == channelSubs_.end()) {
        Logger::info("ws", "sendToChannelExcludeUser: no subscribers",
                     {{"channel_id", channelId}, {"exclude_user", excludeUserId}});
        return;
    }

    // Collect fds belonging to the excluded user
    std::unordered_set<int> excludeFds;
    auto uit = userConnections_.find(excludeUserId);
    if (uit != userConnections_.end()) {
        excludeFds = uit->second;
    }

    std::string frame = ws::buildTextFrame(jsonMsg);
    int sent = 0;
    for (int fd : it->second) {
        if (excludeFds.count(fd)) continue;
        sendFrame(fd, frame);
        ++sent;
    }
    Logger::info("ws", "sendToChannelExcludeUser broadcast",
                 {{"channel_id", channelId}, {"exclude_user", excludeUserId},
                  {"subscribers", static_cast<int>(it->second.size())}, {"sent", sent}});
}

std::vector<int> WebSocketManager::expireAuth(int64_t now) {
    std::vector<int> expired;
    std::vector<int> drop;
    for (const auto& [fd, userId] : fdToUser_) {
        (void)userId;
        Connection* conn = resolveConnection_(fd);
        if (!conn || !conn->wsState || conn->wsState->tokenExpiresAt <= 0) continue;
        const int64_t deadline = conn->wsState->tokenExpiresAt + AUTH_GRACE_SECONDS;
        if (now < deadline) continue;
        if (!conn->wsState->authExpiredSent) expired.push_back(fd);
        else if (now >= deadline + AUTH_CLOSE_WAIT_SECONDS) drop.push_back(fd);
    }
    for (int fd : expired) {
        Connection* conn = resolveConnection_(fd);
        if (!conn || !conn->wsState) continue;
        conn->wsState->authExpiredSent = true;
        Logger::info("ws", "WebSocket token expired, asking the client to reconnect",
                     {{"fd", fd}, {"user_id", conn->wsState->userId}});
        sendClose(fd, CLOSE_AUTH_EXPIRED);
    }
    return drop;
}

int WebSocketManager::closeUserConnections(int userId, int64_t now) {
    std::vector<int> fds;
    if (userId == 0) {
        for (const auto& [fd, uid] : fdToUser_) fds.push_back(fd);
    } else if (auto it = userConnections_.find(userId); it != userConnections_.end()) {
        fds.assign(it->second.begin(), it->second.end());
    }
    int asked = 0;
    for (int fd : fds) {
        Connection* conn = resolveConnection_(fd);
        if (!conn || !conn->wsState) continue;
        auto& st = *conn->wsState;
        // Treat the token as already expired: expireAuth drops it if the client
        // never answers the close.
        st.tokenExpiresAt = std::min(st.tokenExpiresAt, now - AUTH_GRACE_SECONDS);
        if (st.tokenExpiresAt <= 0) st.tokenExpiresAt = 1;
        st.authExpiredSent = true;
        if (st.closeSent) continue;
        sendClose(fd, CLOSE_AUTH_EXPIRED);
        ++asked;
    }
    if (asked > 0) {
        Logger::info("ws", "Signed out everywhere: WebSockets asked to close",
                     {{"user_id", userId == 0 ? JsonValue("all") : JsonValue(userId)},
                      {"sockets", asked}});
    }
    return asked;
}

void WebSocketManager::setAllowedOrigins(std::vector<std::string> origins) {
    allowedOrigins_ = std::move(origins);
}

void WebSocketManager::setAllowQueryToken(bool allow) {
    allowQueryToken_ = allow;
}

namespace {
// "host:443" for https and "host:80" for http are the same place as "host".
std::string withoutDefaultPort(const std::string& authority, const std::string& scheme) {
    const std::string dflt = scheme == "https" ? ":443" : ":80";
    if (authority.size() > dflt.size() &&
        authority.compare(authority.size() - dflt.size(), dflt.size(), dflt) == 0) {
        return authority.substr(0, authority.size() - dflt.size());
    }
    return authority;
}
}  // namespace

bool WebSocketManager::originAllowed(const std::string& origin, const std::string& host,
                                     const std::string& forwardedHost,
                                     const std::vector<std::string>& allowed) {
    if (origin.empty()) return true;  // not a browser (phone builds without Origin, scripts)
    if (std::find(allowed.begin(), allowed.end(), origin) != allowed.end()) return true;
    const std::string lower = StringUtil::toLower(origin);
    std::string scheme;
    if (lower.rfind("https://", 0) == 0) scheme = "https";
    else if (lower.rfind("http://", 0) == 0) scheme = "http";
    else return false;  // "null", file://, app schemes
    std::string authority = lower.substr(scheme.size() + 3);
    if (authority.empty() || authority.find('/') != std::string::npos) return false;
    authority = withoutDefaultPort(authority, scheme);
    for (const std::string* h : {&host, &forwardedHost}) {
        // A proxy chain may list several X-Forwarded-Host values: the first is the client's.
        std::string candidate = StringUtil::toLower(StringUtil::trim(h->substr(0, h->find(','))));
        if (!candidate.empty() && withoutDefaultPort(candidate, scheme) == authority) return true;
    }
    return false;
}

void WebSocketManager::setMessageRateLimitConfig(int maxTokens, int refillRate) {
    msgRateLimitConfig_.maxTokens = maxTokens;
    msgRateLimitConfig_.refillRate = refillRate;
}

void WebSocketManager::setChatService(ChatService* chatService) {
    chatService_ = chatService;
}

void WebSocketManager::subscribeUser(int userId, int channelId) {
    auto it = userConnections_.find(userId);
    if (it == userConnections_.end()) return;
    for (int fd : it->second) {
        subscribe(fd, channelId);
    }
}

void WebSocketManager::unsubscribeUser(int userId, int channelId) {
    auto it = userConnections_.find(userId);
    if (it == userConnections_.end()) return;
    for (int fd : it->second) {
        unsubscribe(fd, channelId);
    }
}

void WebSocketManager::setNotificationService(NotificationService* ns) {
    notificationService_ = ns;
}

void WebSocketManager::sendToUser(int userId, const std::string& jsonMsg) {
    auto it = userConnections_.find(userId);
    if (it == userConnections_.end()) return;

    std::string frame = ws::buildTextFrame(jsonMsg);
    for (int fd : it->second) {
        sendFrame(fd, frame);
    }
}

bool WebSocketManager::isUserOnline(int userId) const {
    auto it = userConnections_.find(userId);
    return it != userConnections_.end() && !it->second.empty();
}

std::vector<int> WebSocketManager::getOnlineUserIds() const {
    std::vector<int> ids;
    ids.reserve(userConnections_.size());
    for (const auto& [userId, fds] : userConnections_) {
        if (!fds.empty()) {
            ids.push_back(userId);
        }
    }
    return ids;
}

void WebSocketManager::broadcastPresence(int userId, const std::string& status) {
    // Look up username from any of the user's connections, or from chat service
    std::string username;
    auto uit = userConnections_.find(userId);
    if (uit != userConnections_.end() && !uit->second.empty()) {
        int anyFd = *uit->second.begin();
        auto* conn = resolveConnection_(anyFd);
        if (conn && conn->wsState) {
            username = conn->wsState->username;
        }
    }
    if (username.empty() && chatService_) {
        username = chatService_->getUsername(userId);
    }

    JsonValue msg;
    msg["type"] = "presence:update";
    msg["userId"] = userId;
    msg["username"] = username;
    msg["status"] = status;
    std::string serialized = Json::serialize(msg);
    std::string frame = ws::buildTextFrame(serialized);
    Logger::debug("ws", "Broadcasting presence", {{"user_id", userId}, {"status", status}});

    // Send to all connected fds (excluding the user themselves for online,
    // or to everyone for offline since the user has no connections left)
    for (const auto& [fd, uid] : fdToUser_) {
        if (uid == userId) continue;
        sendFrame(fd, frame);
    }
}

void WebSocketManager::setSystemStatsService(SystemStatsService* ss) {
    statsService_ = ss;
}

void WebSocketManager::broadcastStats() {
    if (statsSubscribers_.empty() || !statsService_) return;

    auto snap = statsService_->collect();
    JsonValue msg;
    msg["type"] = "stats:update";
    msg["stats"] = SystemStatsService::toJson(snap);
    std::string frame = ws::buildTextFrame(Json::serialize(msg));

    for (int fd : statsSubscribers_) {
        sendFrame(fd, frame);
    }
}

void WebSocketManager::broadcastActivity(int actorUserId, const std::string& jsonMsg) {
    if (fdToUser_.empty()) return;

    // Privacy rule: a member sees only their own activity; an admin sees everyone's.
    // Mirrors GET /api/v1/activity. The role is the one captured from the access-token
    // claims at upgrade (WebSocketState::userRole), so no DB query per event. A role
    // change therefore takes effect for live delivery only when the client reconnects
    // (the REST endpoint has the same lag until the access token is refreshed).
    // Unknown/unresolvable connections fail closed (not delivered).
    std::string frame = ws::buildTextFrame(jsonMsg);
    for (const auto& [fd, userId] : fdToUser_) {
        if (userId != actorUserId) {
            auto* conn = resolveConnection_(fd);
            if (!conn || !conn->wsState || conn->wsState->userRole != "admin") continue;
        }
        sendFrame(fd, frame);
    }
}

void WebSocketManager::sendPresenceList(int fd) {
    JsonValue users = JsonValue::array();
    for (const auto& [userId, fds] : userConnections_) {
        if (fds.empty()) continue;
        // Get username from one of their connections
        int anyFd = *fds.begin();
        auto* conn = resolveConnection_(anyFd);
        std::string username;
        if (conn && conn->wsState) {
            username = conn->wsState->username;
        }
        JsonValue u;
        u["userId"] = userId;
        u["username"] = username;
        users.push_back(std::move(u));
    }

    int userCount = static_cast<int>(users.size());
    JsonValue msg;
    msg["type"] = "presence:list";
    msg["users"] = std::move(users);
    Logger::debug("ws", "Sending presence list", {{"fd", fd}, {"count", userCount}});
    sendFrame(fd, ws::buildTextFrame(Json::serialize(msg)));
}

} // namespace forge
