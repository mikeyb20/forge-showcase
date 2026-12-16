# WebSocket Protocol Specification

> **Canonical reference:** For the implemented message types see the "WebSocket" section of [`api_reference.md`](api_reference.md). This document describes the original protocol design; where they diverge, `api_reference.md` matches what the server actually sends.
>
> **Spec-vs-code deltas as of 2026-04-18:**
> - `connection:ready` and `sync:request` described below were never implemented. Gap-filling on reconnect is done via REST (`GET /api/v1/chat/channels/:id/messages?before=...`) rather than a dedicated sync frame.
> - The server uses the **Firefox 137 variant of the WebSocket magic GUID** (`258EAFA5-E914-47DA-95CA-C5AB0DC85B11`), not the RFC 6455 value — required for the `websockets` v15 library used by Firefox 137+.
> - Initial frames (`presence:list`, `notification:count`) are deferred to the next event-loop tick after the 101 response — don't piggyback on the same TCP segment.
> - Frontend validates every inbound message with `packages/forge-sdk/src/ws/validation.ts` (re-exported from `@forge/sdk`) before dispatch; malformed payloads are logged via `logger.warn('ws', ...)` and dropped, not crashed on.

## Connection

### Endpoint

```
ws://host/ws        (wss://host/ws behind the TLS proxy)
Sec-WebSocket-Protocol: forge.v1, forge.auth.<access_token>
```

The access token rides in the subprotocol list, not the URL, so proxy access logs never hold it (public-domain hardening, 2026-12-13). The SDK builds the list with `wsAuthProtocols(token)`; the server answers `Sec-WebSocket-Protocol: forge.v1` and never echoes the token.

### Handshake

> **See also:** [archive/learning_roadmap.md](archive/learning_roadmap.md) Phase 9 for WebSocket study prerequisites.

Client sends a standard HTTP upgrade request. The server checks, in order:

1. **Origin.** No `Origin` header (not a browser) passes. Otherwise it must be in `allowed_origins` / `allowed_origin`, or name the host the request was sent to (`Host`, or the first `X-Forwarded-Host`; default ports ignored), so the phone app and LAN addresses work. Anything else gets `403` before the token is read.
2. **Token.** `forge.auth.<token>` in `Sec-WebSocket-Protocol`, which must also offer `forge.v1` (else `400`). Old phone builds send `?token=<access_token>` instead; that is accepted while `ws_query_token=true` (the default) and logged at info. Set `ws_query_token=false` once every phone runs a build from 2026-12-13 or later.
3. **JWT.** An invalid or expired token, or an API token, gets `401 Unauthorized` (no upgrade).

On successful upgrade:

1. Server registers the connection in the WebSocketManager
2. Server associates the connection with the authenticated user_id
3. Server subscribes the connection to the user's channels
4. Server updates the user's presence to "online" and broadcasts to other clients
5. Server **defers** initial frames (`presence:list`, `notification:count`) — they are sent on the next event loop tick (via `checkTimeouts()` → `sendInitialFrames()`), not in the same TCP segment as the 101 response. This prevents data loss when clients close quickly (e.g., React double-mount in dev mode).

### Authentication Expiry

The JWT used during handshake has a short lifespan (15 min). A socket lives no longer than its token: 60 s (`AUTH_GRACE_SECONDS`) after the token expires the server sends a close frame with code **4001** (`CLOSE_AUTH_EXPIRED`), and drops the socket 30 s (`AUTH_CLOSE_WAIT_SECONDS`) later if the client has not closed it. The SDK client answers 4001 by refreshing its token and reconnecting right away, so a signed-out or disabled account loses live updates within about 16 minutes. "Sign out everywhere" (Settings, admin, a new password, an admin two-step reset) sends the same 4001 close to every socket of that account at once (all accounts for the admin's sign-out-every-user) and drops it 30 s later if the client hasn't closed; the SDK's refresh then fails and the app shows sign-in (T1). If the server needs to forcibly disconnect a user (account disabled, role change), it sends a `system:disconnect` message and closes the connection.

### Reconnection

> **See also:** [archive/architectural_concerns.md](archive/architectural_concerns.md) Section 7.1 for WebSocket connection lifecycle concerns and gap-filling strategies.

Client-side reconnection with exponential backoff:

```
Attempt 1: wait 1 second
Attempt 2: wait 2 seconds
Attempt 3: wait 4 seconds
Attempt 4: wait 8 seconds
Attempt 5+: wait 30 seconds (cap)
```

On reconnect, the client must:

1. Obtain a fresh access token (via refresh endpoint if needed)
2. Connect with the new token
3. After receiving `connection:ready`, send `sync:request` with the last known message IDs per channel to fetch anything missed during the disconnect

---

## Message Format

All messages are JSON text frames. No binary frames in v1.

### Client → Server

```json
{
    "type": "namespace:action",
    "id": "client-generated-uuid",
    "data": { ... }
}
```

- `type`: required, determines how the server processes the message
- `id`: optional, client-generated. If provided, the server includes it in any response/acknowledgement so the client can correlate
- `data`: required for most message types, contains the payload

### Server → Client

```json
{
    "type": "namespace:event",
    "id": "server-generated-uuid",
    "ref": "client-uuid-if-responding-to-one",
    "data": { ... }
}
```

- `type`: required, determines how the client processes the message
- `id`: server-generated unique ID for this message (used by clients for gap detection)
- `ref`: present only when this message is a response to a client message, contains the client's `id`
- `data`: payload

### Error Messages

When the server can't process a client message:

```json
{
    "type": "error",
    "ref": "client-uuid",
    "data": {
        "code": "error_code",
        "message": "Human-readable description"
    }
}
```

Error codes: `invalid_message`, `unauthorized`, `forbidden`, `not_found`, `rate_limited`, `internal_error`

---

## Connection Lifecycle

### connection:ready (Server → Client)

Sent immediately after successful handshake. Contains initial state the client needs.

```json
{
    "type": "connection:ready",
    "id": "msg-uuid",
    "data": {
        "user_id": 42,
        "channels": [
            { "id": 1, "name": "general", "type": "general", "last_message_id": 892 },
            { "id": 5, "name": null, "type": "direct", "other_user": "alice", "last_message_id": 340 }
        ],
        "unread_counts": {
            "1": 3,
            "5": 0
        },
        "online_users": [1, 3, 7]
    }
}
```

### sync:request (Client → Server)

Sent after reconnection to fetch messages missed during disconnect.

```json
{
    "type": "sync:request",
    "id": "client-uuid",
    "data": {
        "last_known": {
            "1": 889,
            "5": 340
        }
    }
}
```

`last_known` maps channel_id to the last message ID the client has for that channel.

### sync:response (Server → Client)

Returns missed messages. If there are too many (> 100 per channel), returns only the most recent 100 and sets `truncated: true` — the client should use the REST API for full history.

```json
{
    "type": "sync:response",
    "id": "msg-uuid",
    "ref": "client-uuid",
    "data": {
        "channels": {
            "1": {
                "messages": [ /* message objects, oldest first */ ],
                "truncated": false
            }
        }
    }
}
```

---

## Chat Messages

> **See also:** [archive/api_specification.md](archive/api_specification.md) Chat endpoints for the REST API fallback for sending and retrieving messages.

### chat:send (Client → Server)

Send a message to a channel.

```json
{
    "type": "chat:send",
    "id": "client-uuid",
    "data": {
        "channel_id": 1,
        "content": "Hello everyone!",
        "attachment_file_id": null
    }
}
```

Server persists the message to the database, assigns it a server-generated ID, and broadcasts to all channel members (including the sender).

### chat:message (Server → Client)

Broadcast to all members of a channel when a new message arrives.

```json
{
    "type": "chat:message",
    "id": "msg-uuid",
    "data": {
        "message_id": 893,
        "channel_id": 1,
        "sender_id": 42,
        "sender_username": "michael",
        "sender_avatar_url": "/api/v1/users/42/avatar",
        "content": "Hello everyone!",
        "attachment_file_id": null,
        "created_at": "2026-02-08T12:00:00Z"
    }
}
```

If this message was triggered by the sender's `chat:send`, the sender's copy includes `"ref": "client-uuid"` so the client can confirm delivery and remove optimistic UI.

### chat:typing (Client → Server)

User is typing in a channel.

```json
{
    "type": "chat:typing",
    "id": "client-uuid",
    "data": {
        "channel_id": 1
    }
}
```

**Throttling:** Server forwards typing indicators at most once per 3 seconds per user per channel. Client should also self-throttle to avoid sending on every keystroke — send once when typing starts, then no more than every 3 seconds while typing continues.

### chat:typing (Server → Client)

Broadcast to other channel members (not the sender).

```json
{
    "type": "chat:typing",
    "id": "msg-uuid",
    "data": {
        "channel_id": 1,
        "user_id": 42,
        "username": "michael"
    }
}
```

Client displays the indicator for 4 seconds, then hides it. If another typing message arrives, the timer resets.

### chat:read (Client → Server)

Mark messages as read up to a given message ID.

```json
{
    "type": "chat:read",
    "id": "client-uuid",
    "data": {
        "channel_id": 1,
        "message_id": 893
    }
}
```

### chat:read_receipt (Server → Client)

Broadcast to channel members when someone reads messages.

```json
{
    "type": "chat:read_receipt",
    "id": "msg-uuid",
    "data": {
        "channel_id": 1,
        "user_id": 7,
        "last_read_message_id": 893
    }
}
```

### chat:edited (Server → Client)

Broadcast when a message is edited (via REST API).

```json
{
    "type": "chat:edited",
    "id": "msg-uuid",
    "data": {
        "message_id": 890,
        "channel_id": 1,
        "content": "Updated message text",
        "edited_at": "2026-02-08T12:05:00Z"
    }
}
```

### chat:deleted (Server → Client)

Broadcast when a message is deleted (via REST API).

```json
{
    "type": "chat:deleted",
    "id": "msg-uuid",
    "data": {
        "message_id": 888,
        "channel_id": 1,
        "deleted_by": 42
    }
}
```

### chat:link_preview (Server → Client)

Sent asynchronously after a message containing a URL is posted. The server fetches Open Graph metadata in the background and sends the preview when ready.

```json
{
    "type": "chat:link_preview",
    "id": "msg-uuid",
    "data": {
        "message_id": 893,
        "channel_id": 1,
        "url": "https://example.com/article",
        "title": "Article Title",
        "description": "A summary of the article...",
        "image_url": "https://example.com/og-image.jpg",
        "site_name": "Example"
    }
}
```

Client attaches this preview card to the referenced message.

---

## Notifications

### notification:new (Server → Client)

Sent when a notification is generated for this user.

```json
{
    "type": "notification:new",
    "id": "msg-uuid",
    "data": {
        "notification_id": 201,
        "type": "file_shared",
        "title": "New file shared",
        "body": "Alice shared 'design.png' with you",
        "target_url": "/files/folder/15",
        "created_at": "2026-02-08T12:00:00Z"
    }
}
```

### notification:count (Server → Client)

Sent whenever the unread count changes (new notification arrives, or user marks notifications as read from another tab/device).

```json
{
    "type": "notification:count",
    "id": "msg-uuid",
    "data": {
        "unread_count": 5
    }
}
```

---

## Presence

### presence:heartbeat (Client → Server)

Sent every 30 seconds to indicate the client is still active. This is separate from WebSocket-level ping/pong — it indicates user activity (tab is focused, user has interacted recently).

```json
{
    "type": "presence:heartbeat",
    "data": {
        "status": "active"
    }
}
```

Status values: `active` (tab focused, recent interaction), `idle` (tab open but no interaction for 5+ minutes), `away` (tab hidden/minimized).

### presence:update (Server → Client)

Broadcast to all connected clients when a user's presence changes.

```json
{
    "type": "presence:update",
    "id": "msg-uuid",
    "data": {
        "user_id": 7,
        "username": "alice",
        "status": "online",
        "last_active": "2026-02-08T12:00:00Z"
    }
}
```

Status values: `online`, `idle`, `away`, `offline`.

`offline` is sent when a user's last WebSocket connection closes (after pong timeout or graceful disconnect).

### presence:request (Client → Server)

Explicitly request the full presence list. Sent automatically by the frontend in the WebSocket `onopen` handler to guarantee delivery regardless of timing with the server's deferred initial frames. The server responds with a `presence:list` message.

```json
{
    "type": "presence:request"
}
```

The server also sends `presence:list` on the first `presence:heartbeat` as a fallback, ensuring presence data reaches the client even if the initial request is missed.

### presence:list (Server → Client)

Full presence snapshot. Sent in three scenarios:
1. As part of the deferred initial frames after WebSocket upgrade
2. In response to a `presence:request` message
3. On the first `presence:heartbeat` received (fallback)

```json
{
    "type": "presence:list",
    "users": [
        { "userId": 1, "username": "michael" },
        { "userId": 3, "username": "alice" },
        { "userId": 7, "username": "bob" }
    ]
}
```

Only includes users who are not offline.

---

## Dashboard / Live Data

> **See also:** [archive/api_specification.md](archive/api_specification.md) `/api/v1/admin/stats` endpoint for the REST equivalent of system stats.

### stats:update (Server → Client)

Pushed every 5 seconds to clients who have the system stats widget active.

```json
{
    "type": "stats:update",
    "id": "msg-uuid",
    "data": {
        "cpu_percent": 23.5,
        "memory_percent": 61.2,
        "memory_used_mb": 1250,
        "memory_total_mb": 2048,
        "disk_percent": 45.0,
        "disk_used_gb": 112,
        "disk_total_gb": 250,
        "active_connections": 12,
        "websocket_connections": 4,
        "requests_per_second": 8.3,
        "uptime_seconds": 86400
    }
}
```

**Optimization:** Only sent to clients that have subscribed. Client sends `subscribe:stats` when the widget is visible and `unsubscribe:stats` when removed or user leaves the dashboard.

**Admins only.** `stats:subscribe` from a non-admin gets an `error` with code `FORBIDDEN` and no stats (server load, memory and disk are not shown to members or guests).

### subscribe:stats / unsubscribe:stats (Client → Server)

```json
{ "type": "subscribe:stats" }
{ "type": "unsubscribe:stats" }
```

No data payload needed.

### activity:new (Server → Client)

Sent when a notable action occurs. Delivery is targeted, mirroring `GET /api/v1/activity`: the event goes only to the acting user's own connections and to connections of `admin` users. A `member` never receives another user's activity. The role is the one in the access token used at upgrade, so a role change takes effect on reconnect.

```json
{
    "type": "activity:new",
    "id": "msg-uuid",
    "data": {
        "activity_id": 502,
        "user_id": 42,
        "username": "michael",
        "avatar_url": "/api/v1/users/42/avatar",
        "action_type": "file_upload",
        "description": "uploaded report.pdf to Documents",
        "target_url": "/files/42",
        "created_at": "2026-02-08T12:00:00Z"
    }
}
```

---

## Now Playing (Media)

### media:now_playing (Client → Server)

Sent when the user starts playing a track (and privacy toggle allows it).

```json
{
    "type": "media:now_playing",
    "id": "client-uuid",
    "data": {
        "file_id": 78,
        "title": "Song Title",
        "artist": "Artist Name",
        "playing": true
    }
}
```

Also sent with `"playing": false` when playback pauses or stops.

### media:now_playing (Server → Client)

Broadcast to other connected clients.

```json
{
    "type": "media:now_playing",
    "id": "msg-uuid",
    "data": {
        "user_id": 42,
        "username": "michael",
        "file_id": 78,
        "title": "Song Title",
        "artist": "Artist Name",
        "playing": true
    }
}
```

---

## System Messages

### system:maintenance (Server → Client)

Sent to all clients when an admin enables maintenance mode.

```json
{
    "type": "system:maintenance",
    "id": "msg-uuid",
    "data": {
        "enabled": true,
        "message": "Server will restart for maintenance in 5 minutes.",
        "estimated_duration_minutes": 10
    }
}
```

Client displays a banner with the message. When `enabled: false` is sent, the banner is removed.

### system:disconnect (Server → Client)

Sent before the server forcibly closes a connection.

```json
{
    "type": "system:disconnect",
    "id": "msg-uuid",
    "data": {
        "reason": "account_disabled",
        "message": "Your account has been disabled."
    }
}
```

Reason values: `account_disabled`, `session_revoked`, `server_shutdown`, `duplicate_connection`.

After sending, the server closes the WebSocket connection. The client should NOT automatically reconnect for `account_disabled` or `session_revoked`. It SHOULD reconnect for `server_shutdown`.

### ping / pong

WebSocket-level ping/pong (opcode 0x9 / 0xA), not application-level JSON.

Server sends a ping frame every 30 seconds (`PING_INTERVAL`). Client must respond with a pong frame. A connection with no pong or `presence:heartbeat` for 120 seconds (`STALE_TIMEOUT`) is considered dead and closed.

Most WebSocket client libraries handle pong responses automatically.

### App heartbeat timeout

Pongs alone do not keep a connection open. A connection that sends no valid client message (normally `presence:heartbeat`, which the SDK client sends every 30 s; any other well-formed message also counts) for 180 seconds (`APP_HEARTBEAT_TIMEOUT` in `server/src/core/WebSocket.h`) is closed through the same path as a pong timeout, so its presence, focused chat channel and subscriptions are dropped. This catches sockets left open after the page navigated away while a proxy (seen with `tailscale serve`) or the browser network stack keeps answering pings. 180 s is three missed beats at Chrome's hidden-tab timer floor of about one per minute; a backgrounded phone app may be dropped, which is fine because push covers it and the client reconnects when it returns to the foreground.

---

## Rate Limiting

> **See also:** [archive/api_specification.md](archive/api_specification.md) Rate Limits section for REST API rate limits, and [archive/architectural_concerns.md](archive/architectural_concerns.md) Section 3.5 for DoS mitigation strategy.

WebSocket messages are rate-limited per connection:

| Message Type | Limit |
|---|---|
| `chat:send` | 20 per minute |
| `chat:typing` | 20 per minute (server throttles to 1 per 3s per channel anyway) |
| `chat:read` | 30 per minute |
| `media:now_playing` | 10 per minute |
| `subscribe:*` / `unsubscribe:*` | 10 per minute |
| All messages combined | 60 per minute |

When a client exceeds the limit, the server sends an error message and drops the offending message:

```json
{
    "type": "error",
    "data": {
        "code": "rate_limited",
        "message": "Message rate limit exceeded. Slow down.",
        "retry_after_seconds": 10
    }
}
```

If a client repeatedly exceeds limits (3 rate limit errors in 1 minute), the server closes the connection.

---

## Message Type Summary

| Type | Direction | Trigger |
|---|---|---|
| `connection:ready` | S → C | Successful handshake |
| `sync:request` | C → S | Client reconnected, needs missed messages |
| `sync:response` | S → C | Response to sync:request |
| `chat:send` | C → S | User sends a message |
| `chat:message` | S → C | New message in a channel |
| `chat:typing` | C → S | User is typing |
| `chat:typing` | S → C | Another user is typing |
| `chat:read` | C → S | User read messages up to an ID |
| `chat:read_receipt` | S → C | Another user read messages |
| `chat:edited` | S → C | Message was edited (via REST) |
| `chat:deleted` | S → C | Message was deleted (via REST) |
| `chat:link_preview` | S → C | Link preview fetched for a message |
| `notification:new` | S → C | New notification for this user |
| `notification:count` | S → C | Unread count changed |
| `presence:heartbeat` | C → S | Client activity signal |
| `presence:request` | C → S | Request full presence list |
| `presence:update` | S → C | User status changed |
| `presence:list` | S → C | Full presence snapshot |
| `stats:update` | S → C | System stats push (subscribed clients) |
| `subscribe:stats` | C → S | Subscribe to stats updates |
| `unsubscribe:stats` | C → S | Unsubscribe from stats updates |
| `activity:new` | S → C | New activity event (acting user + admins only) |
| `media:now_playing` | C → S | User started/stopped playing media |
| `media:now_playing` | S → C | Another user's playback status |
| `system:maintenance` | S → C | Maintenance mode toggled |
| `system:disconnect` | S → C | Server about to close connection |
| `error` | S → C | Client message could not be processed |
| ping / pong | Both | WebSocket-level keepalive (binary frames) |

---

## Related Documents

| Document | Relationship |
|---|---|
| [archive/api_specification.md](archive/api_specification.md) | REST API spec; WebSocket section references this protocol |
| [overview.md](overview.md) | WebSocket Handler description and protocol summary |
| [error_handling.md](error_handling.md) | Error flow and response format |
| [archive/learning_roadmap.md](archive/learning_roadmap.md) | Phase 9 covers WebSocket learning prerequisites |
| [archive/architectural_concerns.md](archive/architectural_concerns.md) | Section 7 covers real-time system concerns |
| [library_evaluation.md](library_evaluation.md) | WebSocket framing build-vs-buy decision |
