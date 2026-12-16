# WebSocket Reference

## Upgrade Handshake

### Client Request
```
GET /ws?token=JWT_ACCESS_TOKEN HTTP/1.1
Host: localhost:8080
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==
Sec-WebSocket-Version: 13
```

### Server Response (101 Switching Protocols)
```
HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=
```

### Accept Key Computation

```cpp
std::string computeWebSocketAcceptKey(const std::string& clientKey) {
    // Concatenate client key with variant GUID
    // Firefox 137+ and websockets v15 use "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    // (note the 'C' before 5AB0 — differs from the original RFC 6455 GUID)
    static const std::string MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    std::string input = clientKey + MAGIC_GUID;

    // SHA-1 hash
    unsigned char hash[20];
    // Using a SHA-1 implementation (libsodium doesn't include SHA-1,
    // use OpenSSL or a standalone implementation)
    SHA1(reinterpret_cast<const unsigned char*>(input.c_str()), input.size(), hash);

    // Base64 encode (standard, not URL-safe)
    return base64Encode(hash, 20);
}
```

## Upgrade Handler

```cpp
void WebSocketHandler::handleUpgrade(RequestContext& ctx) {
    // 1. Validate upgrade headers
    if (ctx.request.getHeader("upgrade") != "websocket" ||
        ctx.request.getHeader("sec-websocket-version") != "13") {
        ctx.respond(HttpResponse::badRequest("Invalid WebSocket upgrade request"));
        return;
    }

    auto clientKey = ctx.request.getHeader("sec-websocket-key");
    if (clientKey.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing Sec-WebSocket-Key"));
        return;
    }

    // 2. Authenticate via query parameter token
    auto token = ctx.request.queryParams["token"];
    if (token.empty()) {
        ctx.respond(HttpResponse::unauthorized("Missing auth token"));
        return;
    }

    auto claims = authService_.validateJwt(token);
    if (!claims) {
        ctx.respond(HttpResponse::unauthorized(claims.error()));
        return;
    }

    // 3. Build 101 response
    std::string acceptKey = computeWebSocketAcceptKey(clientKey);

    std::string response =
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Accept: " + acceptKey + "\r\n"
        "\r\n";

    // 4. Send response directly (not through normal response pipeline)
    ctx.connection.writeRaw(response);

    // 5. Mark connection as WebSocket
    ctx.connection.isWebSocket = true;
    ctx.connection.userId = claims.value().userId;
    ctx.connection.userRole = claims.value().role;
    ctx.connection.state = ConnectionState::WebSocket;

    // 6. Register in WebSocket manager
    wsManager_.addConnection(claims.value().userId, ctx.connection);

    // 7. Defer initial frames — don't send them in the same TCP segment as the
    // 101 response. Set needsInitialFrames=true so the event loop's
    // checkTimeouts() calls sendInitialFrames() on the next tick.
    conn.wsState->needsInitialFrames = true;

    Logger::info("WebSocket connected", {
        {"user_id", claims.value().userId},
        {"fd", ctx.connection.fd}
    });
}
```

## WebSocket Frame Format

```
 0               1               2               3
 0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7 0 1 2 3 4 5 6 7
+-+-+-+-+-------+-+-------------+-------------------------------+
|F|R|R|R| opcode|M| Payload len |    Extended payload length    |
|I|S|S|S|  (4)  |A|     (7)     |           (16/64)             |
|N|V|V|V|       |S|             |   (if payload len==126/127)   |
| |1|2|3|       |K|             |                               |
+-+-+-+-+-------+-+-------------+-------------------------------+
|     Extended payload length continued, if payload len == 127  |
+-------------------------------+-------------------------------+
|                               |Masking-key, if MASK set to 1  |
+-------------------------------+-------------------------------+
| Masking-key (continued)       |          Payload Data         |
+-------------------------------+-------------------------------+
|                     Payload Data continued ...                |
+---------------------------------------------------------------+
```

### Opcodes

| Opcode | Name | Description |
|---|---|---|
| 0x0 | Continuation | Continuation of a fragmented message |
| 0x1 | Text | UTF-8 text frame |
| 0x2 | Binary | Binary data frame |
| 0x8 | Close | Connection close |
| 0x9 | Ping | Heartbeat request |
| 0xA | Pong | Heartbeat response |

### Key Rules
- **FIN bit:** 1 = final frame of message. 0 = more fragments follow.
- **MASK bit:** Client→server frames MUST be masked. Server→client frames MUST NOT be masked.
- **Payload length:**
  - 0-125: actual length in 7-bit field
  - 126: next 2 bytes are 16-bit big-endian length
  - 127: next 8 bytes are 64-bit big-endian length

### Masking Algorithm

```cpp
void applyMask(uint8_t* payload, size_t length, const uint8_t maskingKey[4]) {
    for (size_t i = 0; i < length; ++i) {
        payload[i] ^= maskingKey[i % 4];
    }
}
```

## Frame Parser

```cpp
class WebSocketFrameParser {
public:
    enum class State {
        ReadHeader,        // Reading first 2 bytes
        ReadExtendedLen16, // Reading 2-byte extended length
        ReadExtendedLen64, // Reading 8-byte extended length
        ReadMaskKey,       // Reading 4-byte masking key
        ReadPayload,       // Reading payload data
        Complete,          // Frame fully parsed
        Error              // Parse error
    };

    struct Frame {
        bool fin = true;
        uint8_t opcode = 0;
        bool masked = false;
        uint64_t payloadLength = 0;
        uint8_t maskingKey[4] = {};
        std::vector<uint8_t> payload;
    };

    // Feed bytes incrementally. Returns bytes consumed.
    size_t feed(const uint8_t* data, size_t length) {
        size_t consumed = 0;

        while (consumed < length && state_ != State::Complete && state_ != State::Error) {
            switch (state_) {
                case State::ReadHeader: {
                    if (headerPos_ < 2) {
                        headerBuf_[headerPos_++] = data[consumed++];
                        if (headerPos_ == 2) {
                            frame_.fin = (headerBuf_[0] & 0x80) != 0;
                            frame_.opcode = headerBuf_[0] & 0x0F;
                            frame_.masked = (headerBuf_[1] & 0x80) != 0;
                            uint8_t lenField = headerBuf_[1] & 0x7F;

                            if (lenField <= 125) {
                                frame_.payloadLength = lenField;
                                state_ = frame_.masked ? State::ReadMaskKey : State::ReadPayload;
                            } else if (lenField == 126) {
                                state_ = State::ReadExtendedLen16;
                                extLenPos_ = 0;
                            } else {
                                state_ = State::ReadExtendedLen64;
                                extLenPos_ = 0;
                            }
                        }
                    }
                    break;
                }

                case State::ReadExtendedLen16: {
                    extLenBuf_[extLenPos_++] = data[consumed++];
                    if (extLenPos_ == 2) {
                        frame_.payloadLength = (static_cast<uint16_t>(extLenBuf_[0]) << 8)
                                             | extLenBuf_[1];
                        state_ = frame_.masked ? State::ReadMaskKey : State::ReadPayload;
                    }
                    break;
                }

                case State::ReadExtendedLen64: {
                    extLenBuf_[extLenPos_++] = data[consumed++];
                    if (extLenPos_ == 8) {
                        frame_.payloadLength = 0;
                        for (int i = 0; i < 8; ++i) {
                            frame_.payloadLength = (frame_.payloadLength << 8) | extLenBuf_[i];
                        }
                        // Reject absurdly large frames
                        if (frame_.payloadLength > MAX_FRAME_SIZE) {
                            state_ = State::Error;
                            break;
                        }
                        state_ = frame_.masked ? State::ReadMaskKey : State::ReadPayload;
                    }
                    break;
                }

                case State::ReadMaskKey: {
                    frame_.maskingKey[maskPos_++] = data[consumed++];
                    if (maskPos_ == 4) {
                        state_ = State::ReadPayload;
                    }
                    break;
                }

                case State::ReadPayload: {
                    if (frame_.payloadLength == 0) {
                        state_ = State::Complete;
                        break;
                    }
                    size_t remaining = frame_.payloadLength - frame_.payload.size();
                    size_t available = length - consumed;
                    size_t toRead = std::min(remaining, available);
                    frame_.payload.insert(frame_.payload.end(),
                                          data + consumed, data + consumed + toRead);
                    consumed += toRead;
                    if (frame_.payload.size() == frame_.payloadLength) {
                        // Unmask payload
                        if (frame_.masked) {
                            applyMask(frame_.payload.data(), frame_.payload.size(),
                                      frame_.maskingKey);
                        }
                        state_ = State::Complete;
                    }
                    break;
                }

                default:
                    break;
            }
        }

        return consumed;
    }

    State state() const { return state_; }
    bool isComplete() const { return state_ == State::Complete; }
    bool isError() const { return state_ == State::Error; }
    const Frame& frame() const { return frame_; }

    void reset() {
        state_ = State::ReadHeader;
        frame_ = Frame{};
        headerPos_ = 0;
        extLenPos_ = 0;
        maskPos_ = 0;
    }

private:
    static constexpr uint64_t MAX_FRAME_SIZE = 16 * 1024 * 1024; // 16MB max frame

    State state_ = State::ReadHeader;
    Frame frame_;
    uint8_t headerBuf_[2] = {};
    size_t headerPos_ = 0;
    uint8_t extLenBuf_[8] = {};
    size_t extLenPos_ = 0;
    size_t maskPos_ = 0;
};
```

## Frame Builder (Server → Client)

Server-to-client frames are **NOT masked**.

```cpp
std::vector<uint8_t> buildWebSocketFrame(uint8_t opcode, const std::string& payload) {
    std::vector<uint8_t> frame;
    size_t payloadLen = payload.size();

    // First byte: FIN + opcode
    frame.push_back(0x80 | opcode); // FIN=1, opcode

    // Second byte: MASK=0 + payload length
    if (payloadLen <= 125) {
        frame.push_back(static_cast<uint8_t>(payloadLen));
    } else if (payloadLen <= 65535) {
        frame.push_back(126);
        frame.push_back(static_cast<uint8_t>((payloadLen >> 8) & 0xFF));
        frame.push_back(static_cast<uint8_t>(payloadLen & 0xFF));
    } else {
        frame.push_back(127);
        for (int i = 7; i >= 0; --i) {
            frame.push_back(static_cast<uint8_t>((payloadLen >> (i * 8)) & 0xFF));
        }
    }

    // Payload (no masking for server→client)
    frame.insert(frame.end(), payload.begin(), payload.end());

    return frame;
}

std::vector<uint8_t> buildTextFrame(const std::string& text) {
    return buildWebSocketFrame(0x1, text);
}

std::vector<uint8_t> buildCloseFrame(uint16_t statusCode = 1000) {
    std::string payload;
    payload.push_back(static_cast<char>((statusCode >> 8) & 0xFF));
    payload.push_back(static_cast<char>(statusCode & 0xFF));
    return buildWebSocketFrame(0x8, payload);
}

std::vector<uint8_t> buildPingFrame() {
    return buildWebSocketFrame(0x9, "");
}

std::vector<uint8_t> buildPongFrame(const std::string& data = "") {
    return buildWebSocketFrame(0xA, data);
}
```

## WebSocketManager

```cpp
class WebSocketManager {
public:
    // Connection tracking
    void addConnection(int userId, Connection& conn) {
        std::lock_guard<std::mutex> lock(mutex_);
        userConnections_[userId].insert(conn.fd);
        fdToUser_[conn.fd] = userId;

        // Broadcast presence update
        broadcastPresence(userId, "online");
    }

    void removeConnection(Connection& conn) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = fdToUser_.find(conn.fd);
        if (it == fdToUser_.end()) return;

        int userId = it->second;
        userConnections_[userId].erase(conn.fd);
        if (userConnections_[userId].empty()) {
            userConnections_.erase(userId);
            // User fully disconnected — update last_active
            broadcastPresence(userId, "offline");
        }

        fdToUser_.erase(it);

        // Remove from all channels
        for (auto& [channelId, fds] : channelSubscriptions_) {
            fds.erase(conn.fd);
        }
    }

    // Channel subscriptions
    void subscribe(int channelId, Connection& conn) {
        std::lock_guard<std::mutex> lock(mutex_);
        channelSubscriptions_[channelId].insert(conn.fd);
    }

    void unsubscribe(int channelId, Connection& conn) {
        std::lock_guard<std::mutex> lock(mutex_);
        channelSubscriptions_[channelId].erase(conn.fd);
    }

    // Send to specific user (all their connections)
    void sendToUser(int userId, const std::string& message) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = userConnections_.find(userId);
        if (it == userConnections_.end()) return;

        auto frame = buildTextFrame(message);
        for (int fd : it->second) {
            sendFrame(fd, frame);
        }
    }

    // Send to all members of a channel
    void sendToChannel(int channelId, const std::string& message, int excludeUserId = -1) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = channelSubscriptions_.find(channelId);
        if (it == channelSubscriptions_.end()) return;

        auto frame = buildTextFrame(message);
        for (int fd : it->second) {
            auto userIt = fdToUser_.find(fd);
            if (userIt != fdToUser_.end() && userIt->second != excludeUserId) {
                sendFrame(fd, frame);
            }
        }
    }

    // Broadcast to all connected users
    void broadcast(const std::string& message, int excludeUserId = -1) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto frame = buildTextFrame(message);
        for (auto& [fd, userId] : fdToUser_) {
            if (userId != excludeUserId) {
                sendFrame(fd, frame);
            }
        }
    }

    // Get online users
    std::vector<int> getOnlineUsers() {
        std::lock_guard<std::mutex> lock(mutex_);
        std::vector<int> users;
        for (auto& [userId, fds] : userConnections_) {
            if (!fds.empty()) users.push_back(userId);
        }
        return users;
    }

    bool isUserOnline(int userId) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = userConnections_.find(userId);
        return it != userConnections_.end() && !it->second.empty();
    }

private:
    std::mutex mutex_;

    // userId → set of connection FDs (user can have multiple tabs/devices)
    std::unordered_map<int, std::set<int>> userConnections_;

    // FD → userId (reverse lookup)
    std::unordered_map<int, int> fdToUser_;

    // channelId → set of subscribed FDs
    std::unordered_map<int, std::set<int>> channelSubscriptions_;

    void sendFrame(int fd, const std::vector<uint8_t>& frame);
    void broadcastPresence(int userId, const std::string& status);
};
```

## Complete Message Protocol

### Client → Server Messages

```jsonc
// Chat: send message
{"type": "chat:send", "channelId": 123, "content": "Hello everyone!"}

// Chat: send message with attachment
{"type": "chat:send", "channelId": 123, "content": "Check this out", "attachmentFileId": 456}

// Chat: typing indicator
{"type": "chat:typing", "channelId": 123}

// Chat: mark messages as read (up to messageId)
{"type": "chat:read", "channelId": 123, "messageId": 789}

// Chat: edit message
{"type": "chat:edit", "messageId": 789, "content": "Updated text"}

// Chat: delete message
{"type": "chat:delete", "messageId": 789}

// Presence: heartbeat (sent every 30s by client)
{"type": "presence:heartbeat"}

// Channel: subscribe to channel updates
{"type": "channel:subscribe", "channelId": 123}

// Channel: unsubscribe from channel updates
{"type": "channel:unsubscribe", "channelId": 123}

// Dashboard: subscribe to system stats
{"type": "stats:subscribe"}

// Dashboard: unsubscribe from system stats
{"type": "stats:unsubscribe"}

// Now playing: broadcast current track
{"type": "player:nowplaying", "track": {"title": "Song", "artist": "Artist"}}

// Now playing: stopped
{"type": "player:stopped"}
```

### Server → Client Messages

```jsonc
// Chat: new message
{
  "type": "chat:message",
  "channelId": 123,
  "message": {
    "id": 789,
    "senderId": 1,
    "senderName": "alice",
    "content": "Hello everyone!",
    "attachmentFileId": null,
    "createdAt": "2024-01-15T10:30:00Z"
  }
}

// Chat: message edited
{
  "type": "chat:edited",
  "channelId": 123,
  "messageId": 789,
  "content": "Updated text",
  "editedAt": "2024-01-15T10:31:00Z"
}

// Chat: message deleted
{
  "type": "chat:deleted",
  "channelId": 123,
  "messageId": 789
}

// Chat: typing indicator
{
  "type": "chat:typing",
  "channelId": 123,
  "userId": 2,
  "username": "bob"
}

// Chat: read receipt
{
  "type": "chat:read",
  "channelId": 123,
  "userId": 2,
  "messageId": 789
}

// Chat: link preview
{
  "type": "chat:linkpreview",
  "channelId": 123,
  "messageId": 789,
  "preview": {
    "url": "https://example.com",
    "title": "Example",
    "description": "An example page",
    "image": "https://example.com/og.png"
  }
}

// Chat: message acknowledgment (sent back to sender)
{
  "type": "chat:ack",
  "tempId": "client-generated-uuid",
  "messageId": 789
}

// Notification
{
  "type": "notification",
  "notification": {
    "id": 100,
    "title": "New file shared",
    "body": "Alice shared 'design.png' with you",
    "targetUrl": "/files/456",
    "type": "file_shared",
    "createdAt": "2024-01-15T10:30:00Z"
  }
}

// Notification: unread count update
{
  "type": "notification:count",
  "unreadCount": 5
}

// System stats update (every 5 seconds)
{
  "type": "stats:update",
  "stats": {
    "cpu": 23.5,
    "memoryUsedMb": 1024,
    "memoryTotalMb": 4096,
    "diskUsedGb": 120.5,
    "diskTotalGb": 500,
    "activeConnections": 12,
    "wsConnections": 4,
    "requestsPerSecond": 150.2,
    "uptimeSeconds": 86400
  }
}

// Activity feed update
{
  "type": "activity:new",
  "activity": {
    "id": 500,
    "userId": 1,
    "username": "alice",
    "actionType": "file_upload",
    "targetType": "file",
    "targetId": 456,
    "metadata": {"filename": "report.pdf"},
    "createdAt": "2024-01-15T10:30:00Z"
  }
}

// Presence update
{
  "type": "presence:update",
  "userId": 2,
  "username": "bob",
  "status": "online"
}

// Now playing update
{
  "type": "player:nowplaying",
  "userId": 1,
  "username": "alice",
  "track": {
    "title": "Song Title",
    "artist": "Artist Name",
    "album": "Album Name"
  }
}

// Error (server-side validation failure)
{
  "type": "error",
  "message": "Not a member of this channel",
  "code": "CHANNEL_ACCESS_DENIED"
}
```

## Message Dispatch

```cpp
void WebSocketManager::onMessage(Connection& conn, const std::string& rawMessage) {
    nlohmann::json msg;
    try {
        msg = nlohmann::json::parse(rawMessage);
    } catch (...) {
        sendError(conn, "Invalid JSON", "PARSE_ERROR");
        return;
    }

    if (!msg.contains("type") || !msg["type"].is_string()) {
        sendError(conn, "Missing 'type' field", "MISSING_TYPE");
        return;
    }

    auto type = msg["type"].get<std::string>();
    int userId = fdToUser_[conn.fd];

    if (type == "chat:send")           handleChatSend(conn, userId, msg);
    else if (type == "chat:typing")    handleChatTyping(conn, userId, msg);
    else if (type == "chat:read")      handleChatRead(conn, userId, msg);
    else if (type == "chat:edit")      handleChatEdit(conn, userId, msg);
    else if (type == "chat:delete")    handleChatDelete(conn, userId, msg);
    else if (type == "channel:subscribe")   handleChannelSubscribe(conn, userId, msg);
    else if (type == "channel:unsubscribe") handleChannelUnsubscribe(conn, userId, msg);
    else if (type == "presence:heartbeat")  handleHeartbeat(conn, userId);
    else if (type == "presence:request")   handlePresenceRequest(conn);
    else if (type == "chat:focus")         handleChatFocus(conn, userId, msg);
    else if (type == "stats:subscribe")    handleStatsSubscribe(conn);
    else if (type == "stats:unsubscribe")   handleStatsUnsubscribe(conn);
    else if (type == "player:nowplaying")   handleNowPlaying(conn, userId, msg);
    else if (type == "player:stopped")      handlePlayerStopped(conn, userId);
    else {
        sendError(conn, "Unknown message type: " + type, "UNKNOWN_TYPE");
    }
}

void WebSocketManager::sendError(Connection& conn, const std::string& message,
                                   const std::string& code) {
    nlohmann::json error = {
        {"type", "error"},
        {"message", message},
        {"code", code}
    };
    auto frame = buildTextFrame(error.dump());
    sendFrame(conn.fd, frame);
}
```

## Heartbeat

### Server-Side Ping

```cpp
// Run on a timer every 30 seconds
void WebSocketManager::sendPings() {
    auto now = std::chrono::steady_clock::now();
    auto pingFrame = buildPingFrame();

    // Collect fds first to avoid iterator invalidation if sendFrame
    // triggers closeConnection (which modifies fdToUser_)
    std::vector<int> fds;
    fds.reserve(fdToUser_.size());
    for (auto& [fd, userId] : fdToUser_) {
        fds.push_back(fd);
    }

    for (int fd : fds) {
        if (!fdToUser_.count(fd)) continue; // closed during iteration
        sendFrame(fd, pingFrame);
    }
}
```

### Client-Side Handling

When server receives a Pong frame:
```cpp
void WebSocketManager::onPong(Connection& conn) {
    conn.wsState.lastPongReceived = std::chrono::steady_clock::now();
}
```

When server receives a Ping from client (unusual but valid):
```cpp
void WebSocketManager::onPing(Connection& conn, const std::string& data) {
    auto pongFrame = buildPongFrame(data); // Echo the ping data
    sendFrame(conn.fd, pongFrame);
}
```

## Frontend useWebSocket Hook

```typescript
type MessageHandler = (data: any) => void;

interface UseWebSocketReturn {
  isConnected: boolean;
  subscribe: (type: string, handler: MessageHandler) => () => void;
  send: (message: object) => void;
}

function useWebSocket(): UseWebSocketReturn {
  const [isConnected, setIsConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const handlersRef = useRef<Map<string, Set<MessageHandler>>>(new Map());
  const reconnectAttemptRef = useRef(0);
  const maxReconnectDelay = 30000; // 30s max

  useEffect(() => {
    let disposed = false;

    function connect() {
      if (disposed) return;

      const currentToken = apiClient.getAccessToken();
      if (!currentToken) {
        // No token — try refreshing before giving up
        apiClient.refreshAccessToken().then((ok) => {
          if (ok && !disposed) connect();
        });
        return;
      }

      // If we've failed multiple times, the token may be expired — refresh it
      if (reconnectAttemptRef.current > 0 && reconnectAttemptRef.current % 3 === 0) {
        apiClient.refreshAccessToken().then((ok) => {
          if (!ok || disposed) return;
          const freshToken = apiClient.getAccessToken();
          if (freshToken && freshToken !== currentToken) {
            reconnectAttemptRef.current = 0;
            connect();
          }
        });
      }

      // Always connect through same origin — in dev mode Vite proxies /ws to :8080,
      // in production the server handles /ws directly.
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(
        `${protocol}//${window.location.host}/ws?token=${currentToken}`,
      );
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        // Request presence list immediately — handlers in PresenceContext
        // are already registered (on mount, before WS connects).
        ws.send(JSON.stringify({ type: 'presence:request' }));
        setIsConnected(true);
        reconnectAttemptRef.current = 0;
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          const type = data.type;
          const handlers = handlersRef.current.get(type);
          if (handlers) {
            handlers.forEach(handler => handler(data));
          }
        } catch (err) {
          console.error('WebSocket message parse error:', err);
        }
      };

      ws.onclose = (event) => {
        if (wsRef.current !== ws) return;
        setIsConnected(false);
        wsRef.current = null;

        if (event.code !== 1000 && !disposed) {
          const delay = Math.min(
            1000 * Math.pow(2, reconnectAttemptRef.current),
            maxReconnectDelay
          );
          reconnectAttemptRef.current++;
          setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
      };

      // Client heartbeat
      const heartbeatInterval = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'presence:heartbeat' }));
        }
      }, 30000);

      return () => clearInterval(heartbeatInterval);
    }

    const cleanup = connect();

    return () => {
      disposed = true;
      cleanup?.();
      wsRef.current?.close(1000);
    };
  }, []);

  const subscribe = useCallback((type: string, handler: MessageHandler) => {
    if (!handlersRef.current.has(type)) {
      handlersRef.current.set(type, new Set());
    }
    handlersRef.current.get(type)!.add(handler);

    // Return unsubscribe function
    return () => {
      handlersRef.current.get(type)?.delete(handler);
    };
  }, []);

  const send = useCallback((message: object) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(message));
    }
  }, []);

  return { isConnected, subscribe, send };
}
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| WebSocket messages arrive corrupted | Client→server frames not being unmasked | Always unmask client frames using the 4-byte masking key |
| Server-to-client messages rejected by browser | Server frames are masked (must NOT be) | Never mask server→client frames |
| Connection drops silently | No ping/pong heartbeat | Ping every 30s, close after 10s without pong |
| Reconnect storm after server restart | All clients reconnect simultaneously | Add jitter to exponential backoff |
| Message lost during reconnect | Messages sent while disconnected are dropped | Queue messages during disconnect, flush on reconnect; also use REST fallback |
| Client can read other channels' messages | No membership check before subscribe | Verify channel membership in `handleChannelSubscribe` |
| Frame parsing fails on large messages | Payload length > 125 not handled | Implement 16-bit (126) and 64-bit (127) length parsing |
| Memory blowup on large frames | No limit on frame payload size | Reject frames > 16MB, send close frame with 1009 (too large) |
| Accept key computation wrong | Using standard Base64 instead of the specific algorithm | Must use SHA-1 of (key + variant GUID), then standard Base64 (not URL-safe) |
| Auth bypass on WebSocket | Not validating token on upgrade | Always validate JWT from query param before completing upgrade |
| Initial frames lost on fast close | Sending presence:list/notification:count in same TCP segment as 101 response | Defer initial frames via `needsInitialFrames` flag; send on next event loop tick from `checkTimeouts()` |
| Iterator invalidation in sendPings | `sendFrame` may trigger `closeConnection` which modifies `fdToUser_` | Collect fds into a vector first, check existence before sending |
| WS won't connect after token expiry | Access token expired, no refresh attempted | WebSocket provider auto-refreshes token if missing or after every 3 reconnect failures |
