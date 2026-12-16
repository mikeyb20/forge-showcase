# Chat & Notifications Reference

## Chat Message Flow

```
Client (sender)                 Server                          Client (receivers)
  │                               │                               │
  │ WS: chat:send                 │                               │
  │ {channelId, content}          │                               │
  │──────────────────────────────→│                               │
  │                               │── Validate: user is member    │
  │                               │── Validate: content not empty │
  │                               │── Persist message to DB       │
  │                               │── Log activity                │
  │                               │── Broadcast to channel        │
  │                               │──────────────────────────────→│
  │                               │   WS: chat:message            │
  │                               │   {channelId, message{...}}   │
  │                               │                               │
  │                               │── Check offline members       │
  │                               │── Create notifications        │
  │                               │   for offline members         │
  │                               │                               │
  │ WS: chat:ack                  │                               │
  │ {tempId, messageId}           │                               │
  │←──────────────────────────────│                               │
```

## Channel Types

```cpp
enum class ChannelType {
    Direct,   // 2 members, auto-created on first DM
    Group,    // Named channel, members invited
    General   // All users, auto-joined on signup
};
```

### Direct Channel

- Created automatically when user A sends first message to user B.
- Exactly 2 members. Cannot add/remove members.
- No name (frontend shows other user's name).

```cpp
Result<Channel> ChatService::getOrCreateDirectChannel(int userId1, int userId2) {
    // Check if direct channel already exists between these two users
    auto existing = db_.queryOne(
        "SELECT c.* FROM chat_channels c "
        "JOIN channel_members cm1 ON c.id = cm1.channel_id AND cm1.user_id = $1 "
        "JOIN channel_members cm2 ON c.id = cm2.channel_id AND cm2.user_id = $2 "
        "WHERE c.type = 'direct'",
        {std::to_string(userId1), std::to_string(userId2)}
    );

    if (existing) return Result<Channel>::ok(Channel::fromRow(*existing));

    // Create new direct channel
    return db_.transaction<Channel>([&](Database& tx) {
        auto row = tx.queryOne(
            "INSERT INTO chat_channels (type, created_by) VALUES ('direct', $1) RETURNING *",
            {std::to_string(userId1)}
        );

        int channelId = row->getInt("id");
        tx.execute("INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
                   {std::to_string(channelId), std::to_string(userId1)});
        tx.execute("INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
                   {std::to_string(channelId), std::to_string(userId2)});

        return Channel::fromRow(*row);
    });
}
```

### Group Channel

- Named by creator. Members invited.
- Creator is admin.

```cpp
Result<Channel> ChatService::createGroupChannel(int creatorId, const std::string& name,
                                                  const std::vector<int>& memberIds) {
    if (name.empty()) return Result<Channel>::err("Channel name required");
    if (name.size() > 100) return Result<Channel>::err("Channel name too long");

    return db_.transaction<Channel>([&](Database& tx) {
        auto row = tx.queryOne(
            "INSERT INTO chat_channels (name, type, created_by) VALUES ($1, 'group', $2) RETURNING *",
            {name, std::to_string(creatorId)}
        );

        int channelId = row->getInt("id");

        // Add creator as member
        tx.execute("INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
                   {std::to_string(channelId), std::to_string(creatorId)});

        // Add other members
        for (int memberId : memberIds) {
            tx.execute("INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
                       {std::to_string(channelId), std::to_string(memberId)});
        }

        return Channel::fromRow(*row);
    });
}
```

### General Channel

- Created once at server startup. All users auto-joined on signup.

```cpp
void ChatService::ensureGeneralChannel() {
    auto existing = db_.queryOne(
        "SELECT id FROM chat_channels WHERE type = 'general' LIMIT 1", {}
    );
    if (existing) return;

    auto row = db_.queryOne(
        "INSERT INTO chat_channels (name, type) VALUES ('General', 'general') RETURNING id", {}
    );
    int channelId = row->getInt("id");

    // Add all existing users
    auto users = db_.query("SELECT id FROM users", {});
    for (auto& user : users) {
        db_.execute("INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
                   {std::to_string(channelId), std::to_string(user.getInt("id"))});
    }
}
```

## Message Operations

### Send Message

```cpp
Result<Message> ChatService::sendMessage(int senderId, int channelId,
                                          const std::string& content,
                                          std::optional<int> attachmentFileId) {
    // Validate membership
    if (!isMember(senderId, channelId)) {
        return Result<Message>::err("Not a member of this channel");
    }

    // Validate content
    if (content.empty() && !attachmentFileId) {
        return Result<Message>::err("Message cannot be empty");
    }
    if (content.size() > 10000) {
        return Result<Message>::err("Message too long");
    }

    // Persist
    std::string attachmentParam = attachmentFileId
        ? std::to_string(*attachmentFileId) : "";

    auto row = db_.queryOne(
        "INSERT INTO messages (channel_id, sender_id, content, attachment_file_id) "
        "VALUES ($1, $2, $3, $4) RETURNING *",
        {std::to_string(channelId), std::to_string(senderId), content, attachmentParam}
    );

    if (!row) return Result<Message>::err("Failed to save message");

    auto message = Message::fromRow(*row);

    // Log activity
    logActivity(senderId, "message_send", "channel", channelId, {
        {"preview", content.substr(0, 50)}
    });

    return Result<Message>::ok(message);
}
```

### Message History (Cursor-Based Pagination)

```cpp
struct MessagePage {
    std::vector<Message> messages;
    std::optional<std::string> nextCursor;
};

Result<MessagePage> ChatService::getMessages(int userId, int channelId,
                                               std::optional<std::string> cursor,
                                               int limit) {
    if (!isMember(userId, channelId)) {
        return Result<MessagePage>::err("Not a member");
    }

    limit = std::min(limit, 100); // Cap at 100

    std::string query;
    std::vector<std::string> params;

    if (cursor) {
        // Cursor is the message ID — fetch messages older than cursor
        query = "SELECT m.*, u.username as sender_name, u.avatar_path as sender_avatar "
                "FROM messages m "
                "JOIN users u ON m.sender_id = u.id "
                "WHERE m.channel_id = $1 AND m.id < $2 AND m.deleted_at IS NULL "
                "ORDER BY m.id DESC LIMIT $3";
        params = {std::to_string(channelId), *cursor, std::to_string(limit + 1)};
    } else {
        // No cursor — fetch latest messages
        query = "SELECT m.*, u.username as sender_name, u.avatar_path as sender_avatar "
                "FROM messages m "
                "JOIN users u ON m.sender_id = u.id "
                "WHERE m.channel_id = $1 AND m.deleted_at IS NULL "
                "ORDER BY m.id DESC LIMIT $2";
        params = {std::to_string(channelId), std::to_string(limit + 1)};
    }

    auto rows = db_.query(query, params);

    MessagePage page;
    bool hasMore = rows.size() > static_cast<size_t>(limit);
    if (hasMore) rows.pop_back();

    for (auto& row : rows) {
        page.messages.push_back(Message::fromRow(row));
    }

    if (hasMore && !page.messages.empty()) {
        page.nextCursor = std::to_string(page.messages.back().id);
    }

    // Messages are in reverse order (DESC), reverse for chronological display
    std::reverse(page.messages.begin(), page.messages.end());

    return Result<MessagePage>::ok(page);
}
```

### Edit Message

```cpp
Result<void> ChatService::editMessage(int userId, int messageId, const std::string& newContent) {
    auto msg = db_.queryOne(
        "SELECT sender_id, channel_id FROM messages WHERE id = $1 AND deleted_at IS NULL",
        {std::to_string(messageId)}
    );

    if (!msg) return Result<void>::err("Message not found");
    if (msg->getInt("sender_id") != userId) return Result<void>::err("Can only edit own messages");

    db_.execute(
        "UPDATE messages SET content = $1, edited_at = NOW() WHERE id = $2",
        {newContent, std::to_string(messageId)}
    );

    // Broadcast edit to channel
    int channelId = msg->getInt("channel_id");
    nlohmann::json update = {
        {"type", "chat:edited"},
        {"channelId", channelId},
        {"messageId", messageId},
        {"content", newContent},
        {"editedAt", currentTimestamp()}
    };
    wsManager_.sendToChannel(channelId, update.dump());

    return Result<void>::ok();
}
```

### Soft Delete Message

```cpp
Result<void> ChatService::deleteMessage(int userId, int messageId, const std::string& userRole) {
    auto msg = db_.queryOne(
        "SELECT sender_id, channel_id FROM messages WHERE id = $1 AND deleted_at IS NULL",
        {std::to_string(messageId)}
    );

    if (!msg) return Result<void>::err("Message not found");

    // Only sender or admin can delete
    if (msg->getInt("sender_id") != userId && userRole != "admin") {
        return Result<void>::err("Cannot delete this message");
    }

    db_.execute("UPDATE messages SET deleted_at = NOW() WHERE id = $1",
                {std::to_string(messageId)});

    int channelId = msg->getInt("channel_id");
    nlohmann::json update = {
        {"type", "chat:deleted"},
        {"channelId", channelId},
        {"messageId", messageId}
    };
    wsManager_.sendToChannel(channelId, update.dump());

    return Result<void>::ok();
}
```

## Typing Indicators

### Server-Side Handler

```cpp
void WebSocketManager::handleChatTyping(Connection& conn, int userId, const nlohmann::json& msg) {
    int channelId = msg["channelId"].get<int>();

    // Verify membership
    if (!chatService_.isMember(userId, channelId)) return;

    // Get username for display
    auto username = getUsernameById(userId);

    // Broadcast to channel (excluding the typer)
    nlohmann::json broadcast = {
        {"type", "chat:typing"},
        {"channelId", channelId},
        {"userId", userId},
        {"username", username}
    };
    sendToChannel(channelId, broadcast.dump(), userId); // Exclude sender
}
```

### Client-Side Debounce

```typescript
function useTypingIndicator(channelId: number) {
  const { send } = useWebSocket();
  const timeoutRef = useRef<NodeJS.Timeout>();
  const [typingUsers, setTypingUsers] = useState<Map<number, string>>(new Map());

  // Send typing indicator (debounced to every 3 seconds)
  const sendTyping = useCallback(() => {
    if (timeoutRef.current) return; // Already sent recently
    send({ type: 'chat:typing', channelId });
    timeoutRef.current = setTimeout(() => {
      timeoutRef.current = undefined;
    }, 3000);
  }, [channelId, send]);

  // Listen for typing indicators from others
  useEffect(() => {
    return subscribe('chat:typing', (data) => {
      if (data.channelId !== channelId) return;
      setTypingUsers(prev => {
        const next = new Map(prev);
        next.set(data.userId, data.username);
        return next;
      });

      // Clear after 5 seconds of no updates
      setTimeout(() => {
        setTypingUsers(prev => {
          const next = new Map(prev);
          next.delete(data.userId);
          return next;
        });
      }, 5000);
    });
  }, [channelId]);

  return { sendTyping, typingUsers };
}
```

## Read Receipts

```cpp
void ChatService::markRead(int userId, int channelId, int messageId) {
    // Upsert read receipt
    db_.execute(
        "INSERT INTO message_reads (channel_id, user_id, last_read_message_id, read_at) "
        "VALUES ($1, $2, $3, NOW()) "
        "ON CONFLICT (channel_id, user_id) DO UPDATE SET last_read_message_id = $3, read_at = NOW()",
        {std::to_string(channelId), std::to_string(userId), std::to_string(messageId)}
    );

    // Broadcast read receipt to channel
    nlohmann::json update = {
        {"type", "chat:read"},
        {"channelId", channelId},
        {"userId", userId},
        {"messageId", messageId}
    };
    wsManager_.sendToChannel(channelId, update.dump(), userId);
}
```

Note: the `message_reads` table uses a composite unique constraint on `(channel_id, user_id)` with a `last_read_message_id` column — not per-message, but per-channel tracking of the last read position.

## Notification System

### Create Notification

```cpp
void NotificationService::create(int userId, const std::string& type,
                                   const std::string& title, const std::string& body,
                                   const std::string& targetUrl) {
    // Check user preferences
    auto prefEnabled = db_.queryScalar<bool>(
        "SELECT enabled FROM notification_preferences WHERE user_id = $1 AND event_type = $2",
        {std::to_string(userId), type}
    );
    if (prefEnabled.has_value() && !prefEnabled.value()) {
        return; // User disabled this notification type
    }

    // Persist notification
    auto row = db_.queryOne(
        "INSERT INTO notifications (user_id, type, title, body, target_url) "
        "VALUES ($1, $2, $3, $4, $5) RETURNING *",
        {std::to_string(userId), type, title, body, targetUrl}
    );

    if (!row) return;

    // Push via WebSocket if user is online
    if (wsManager_.isUserOnline(userId)) {
        nlohmann::json msg = {
            {"type", "notification"},
            {"notification", {
                {"id", row->getInt("id")},
                {"title", title},
                {"body", body},
                {"targetUrl", targetUrl},
                {"type", type},
                {"createdAt", row->get("created_at")}
            }}
        };
        wsManager_.sendToUser(userId, msg.dump());

        // Also send updated unread count
        sendUnreadCount(userId);
    }
}
```

### Notification Service Methods

```cpp
class NotificationService {
public:
    void create(int userId, const std::string& type, const std::string& title,
                const std::string& body, const std::string& targetUrl);

    int getUnreadCount(int userId) {
        auto count = db_.queryScalar<int>(
            "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = false",
            {std::to_string(userId)}
        );
        return count.value_or(0);
    }

    void markRead(int userId, int notificationId) {
        db_.execute(
            "UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2",
            {std::to_string(notificationId), std::to_string(userId)}
        );
        sendUnreadCount(userId);
    }

    void markAllRead(int userId) {
        db_.execute(
            "UPDATE notifications SET is_read = true WHERE user_id = $1 AND is_read = false",
            {std::to_string(userId)}
        );
        sendUnreadCount(userId);
    }

    std::vector<Notification> getNotifications(int userId, int limit, std::optional<int> cursor) {
        std::string query =
            "SELECT * FROM notifications WHERE user_id = $1";
        std::vector<std::string> params = {std::to_string(userId)};

        if (cursor) {
            query += " AND id < $" + std::to_string(params.size() + 1);
            params.push_back(std::to_string(*cursor));
        }

        query += " ORDER BY id DESC LIMIT $" + std::to_string(params.size() + 1);
        params.push_back(std::to_string(limit));

        auto rows = db_.query(query, params);
        std::vector<Notification> result;
        for (auto& row : rows) result.push_back(Notification::fromRow(row));
        return result;
    }

private:
    void sendUnreadCount(int userId) {
        int count = getUnreadCount(userId);
        nlohmann::json msg = {
            {"type", "notification:count"},
            {"unreadCount", count}
        };
        wsManager_.sendToUser(userId, msg.dump());
    }
};
```

### Notification Event Types

| Event Type | Trigger | Title Template | Target URL |
|---|---|---|---|
| `new_message` | Message in channel (user offline) | "New message from {sender}" | `/chat/{channelId}` |
| `file_shared` | Folder shared with user | "{user} shared '{folder}' with you" | `/files/{folderId}` |
| `user_joined` | New user signed up (admin only) | "{user} joined Forge" | `/users/{userId}` |
| `project_created` | New project posted | "{user} added project '{title}'" | `/projects/{projectId}` |
| `mention` | Mentioned in message (future) | "{user} mentioned you" | `/chat/{channelId}` |
| `system_alert` | Server event (admin only) | "Server {event}" | `/dashboard` |

### Creating Notifications on Events

```cpp
// In ChatService::sendMessage, after broadcasting to channel:
void ChatService::notifyOfflineMembers(int channelId, int senderId,
                                        const std::string& content) {
    auto members = db_.query(
        "SELECT user_id FROM channel_members WHERE channel_id = $1 AND user_id != $2",
        {std::to_string(channelId), std::to_string(senderId)}
    );

    auto senderName = getUsernameById(senderId);
    auto preview = content.substr(0, 80);

    for (auto& member : members) {
        int memberId = member.getInt("user_id");
        if (!wsManager_.isUserOnline(memberId)) {
            notificationService_.create(
                memberId,
                "new_message",
                "New message from " + senderName,
                preview,
                "/chat/" + std::to_string(channelId)
            );
        }
    }
}
```

## Link Previews (Open Graph)

### Server-Side Fetch

```cpp
struct LinkPreview {
    std::string url;
    std::string title;
    std::string description;
    std::string image;
    std::string siteName;
};

Result<LinkPreview> ChatService::fetchLinkPreview(const std::string& url) {
    // Check cache first (24-hour TTL)
    auto cached = linkPreviewCache_.get(url);
    if (cached) return Result<LinkPreview>::ok(*cached);

    // Fetch URL (with timeout and size limit)
    auto response = httpClient_.get(url, {
        .timeout = std::chrono::seconds(5),
        .maxBodySize = 1024 * 1024 // 1MB max
    });

    if (!response) return Result<LinkPreview>::err("Failed to fetch URL");

    // Parse Open Graph meta tags
    LinkPreview preview;
    preview.url = url;
    preview.title = extractMetaTag(response->body, "og:title");
    preview.description = extractMetaTag(response->body, "og:description");
    preview.image = extractMetaTag(response->body, "og:image");
    preview.siteName = extractMetaTag(response->body, "og:site_name");

    // Fallback to <title> if no og:title
    if (preview.title.empty()) {
        preview.title = extractHtmlTitle(response->body);
    }

    // Cache for 24 hours
    linkPreviewCache_.put(url, preview, std::chrono::hours(24));

    return Result<LinkPreview>::ok(preview);
}

std::string extractMetaTag(const std::string& html, const std::string& property) {
    // Simple regex-based extraction (no full HTML parser needed)
    // Match: <meta property="og:title" content="VALUE">
    // or:    <meta name="og:description" content="VALUE">
    std::regex pattern(
        R"(<meta\s+(?:property|name)=")" + property + R"("\s+content="([^"]*)")",
        std::regex::icase
    );
    std::smatch match;
    if (std::regex_search(html, match, pattern)) {
        return match[1].str();
    }
    return "";
}
```

### Async Link Preview Delivery

Link previews are fetched asynchronously (not blocking the message send):

```cpp
void ChatService::processLinksInMessage(int channelId, int messageId, const std::string& content) {
    auto urls = extractUrls(content);
    if (urls.empty()) return;

    // Dispatch to thread pool — don't block the event loop
    threadPool_.submit([this, channelId, messageId, urls]() {
        for (const auto& url : urls) {
            auto preview = fetchLinkPreview(url);
            if (!preview) continue;

            nlohmann::json msg = {
                {"type", "chat:linkpreview"},
                {"channelId", channelId},
                {"messageId", messageId},
                {"preview", {
                    {"url", preview->url},
                    {"title", preview->title},
                    {"description", preview->description},
                    {"image", preview->image}
                }}
            };

            wsManager_.sendToChannel(channelId, msg.dump());
        }
    });
}
```

## Activity Feed

### Activity Log Table

```sql
CREATE TABLE activity_log (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    action_type VARCHAR(50) NOT NULL,
    target_type VARCHAR(50) NOT NULL,
    target_id INTEGER,
    metadata_json JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_activity_user ON activity_log(user_id, created_at DESC);
CREATE INDEX idx_activity_created ON activity_log(created_at DESC);
```

### Action Types

| Action Type | Target Type | Metadata |
|---|---|---|
| `file_upload` | `file` | `{"filename": "...", "size": 1234}` |
| `file_share` | `folder` | `{"folderName": "...", "sharedWith": "username"}` |
| `file_delete` | `file` | `{"filename": "..."}` |
| `project_create` | `project` | `{"title": "..."}` |
| `project_update` | `project` | `{"title": "..."}` |
| `message_send` | `channel` | `{"preview": "First 50 chars..."}` |
| `user_join` | `user` | `{"username": "..."}` |
| `profile_update` | `user` | `{}` |
| `playlist_create` | `playlist` | `{"name": "..."}` |

### Logging Activity

```cpp
void logActivity(int userId, const std::string& actionType,
                 const std::string& targetType, int targetId,
                 const nlohmann::json& metadata = {}) {
    db_.execute(
        "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json) "
        "VALUES ($1, $2, $3, $4, $5)",
        {std::to_string(userId), actionType, targetType,
         std::to_string(targetId), metadata.dump()}
    );

    // Broadcast to activity subscribers
    auto username = getUsernameById(userId);
    nlohmann::json msg = {
        {"type", "activity:new"},
        {"activity", {
            {"userId", userId},
            {"username", username},
            {"actionType", actionType},
            {"targetType", targetType},
            {"targetId", targetId},
            {"metadata", metadata},
            {"createdAt", currentTimestamp()}
        }}
    };
    wsManager_.broadcast(msg.dump());
}
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| Messages appear out of order | No server-side ordering guarantee | Use message ID (auto-increment) for ordering; display by ID, not arrival time |
| Typing indicator never clears | Client only sends "typing" but no "stopped typing" | Client-side timeout: clear after 5s of no typing updates from that user |
| Notification for own messages | Not excluding sender from notification recipients | Check `senderId != memberId` before creating notification |
| Duplicate notifications | Creating notification for online users too | Only notify offline members (check `wsManager_.isUserOnline`) |
| Chat history missing messages | Using OFFSET pagination (skips new messages) | Use cursor-based pagination (message ID) |
| Read receipts lost on reconnect | Relying on WS delivery only | Fetch unread count via REST on reconnect |
| Messages missing after tab switch | WS messages dropped while tab backgrounded | ChatContext refetches on `visibilitychange` (5s debounce) |
| Messages missing after WS reconnect | Gap between disconnect and reconnect | ChatContext refetches active channel on `isConnected` transition (false→true) |
| Link preview hangs server | Fetching slow/huge external URLs | Set timeout (5s) and max body size (1MB) on HTTP fetch |
| Activity feed shows deleted content | Not filtering deleted messages/files from feed | Filter activity where target is deleted, or soft-delete activity entries |
| Channel membership bypass | Not checking membership before message send | Always call `isMember()` before any channel operation |
| Direct channel created multiple times | Race condition: two users message each other simultaneously | Use database constraint or lock on direct channel creation |
