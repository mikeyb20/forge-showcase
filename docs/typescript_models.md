# TypeScript Models

Complete TypeScript interfaces for all database entities, API response types, and shared enums. These live in `packages/forge-sdk/src/types/` and are re-exported from `@forge/sdk`.

> **Canonical source:** This document is a design-time spec. The shipped types live in `packages/forge-sdk/src/types/` — if this doc and the actual `.ts` files disagree, trust the code.
>
> **Spec-vs-code deltas as of 2026-04-20:**
> - Types, API modules, and WebSocket validation were relocated from `frontend/src/` into `@forge/sdk` as part of Phase 13 (chunks 38–39). Frontend code consumes them via `import { ... } from '@forge/sdk'`.
> - Actual convention is mixed. Some shapes (notifications, message rows from the chat WS stream) expose snake_case fields as-is (`user_id`, `target_url`, `is_read`, `created_at`) because they're pass-throughs from server JSON. Others (users, channels) use a `Raw<T>` → `T` mapper pattern (`RawUser`/`mapRawUser` in `packages/forge-sdk/src/types/user.ts`) that camelCase-izes at the boundary.
> - The `ApiClient` does not auto-transform fields — mapping is explicit, per type, in `packages/forge-sdk/src/api/mappers.ts` and the per-type modules.
> - Runtime validation for WebSocket payloads is centralized in `packages/forge-sdk/src/ws/validation.ts`. See `Notification`, `OnlineUser`, and `RawWsMessage` there for the actual shapes accepted from the server.

**Convention (as implemented):** Database columns use `snake_case`. TypeScript uses a mix — server JSON is consumed as-is when it's already a close fit, or transformed via per-type mappers when it's not.

---

## Auth Domain

### User

```typescript
/** packages/forge-sdk/src/types/user.ts (re-exported from @forge/sdk) */

/** Registered user account. Maps to `users` table. */
interface User {
  /** Auto-increment primary key */
  id: number;
  /** Unique login name, 1-32 chars */
  username: string;
  /** Unique email address */
  email: string;
  /** Display name shown in UI, nullable — falls back to username */
  displayName: string | null;
  /** User bio / about text, supports plain text */
  bio: string | null;
  /** Relative path to avatar image, e.g. "/storage/1/2026/02/avatar.jpg" */
  avatarPath: string | null;
  /** User role */
  role: UserRole;
  /** UI theme preference */
  themePref: ThemePref;
  /** Bytes of storage currently used */
  storageUsedBytes: number;
  /** Storage quota in bytes (default 2 GiB = 2147483648 since migration 036; admins never count below 50 GiB) */
  storageQuotaBytes: number;
  /** ISO 8601 timestamp */
  createdAt: string;
  /** ISO 8601 timestamp, updated on activity */
  lastActive: string | null;
  /** ID of user who invited this user */
  invitedBy: number | null;
}

/** User role. Maps to users.role VARCHAR(16). */
enum UserRole {
  Admin = 'admin',
  Member = 'member',
}

/** Theme preference. Maps to users.theme_pref VARCHAR(16). */
enum ThemePref {
  Dark = 'dark',
  Light = 'light',
  System = 'system',
}
```

### InviteCode

```typescript
/** Invite code for user registration. Maps to `invite_codes` table. */
interface InviteCode {
  id: number;
  /** Unique 32-char invite string */
  code: string;
  /** User ID who generated this code */
  createdBy: number;
  /** User ID who used this code, null if unused */
  usedBy: number | null;
  /** ISO 8601, null means never expires */
  expiresAt: string | null;
  /** ISO 8601 */
  createdAt: string;
}
```

### Session

```typescript
/** Refresh token session. Maps to `sessions` table. Not exposed to frontend directly. */
interface Session {
  id: number;
  userId: number;
  /** bcrypt hash of the refresh token (never sent to client) */
  refreshTokenHash: string;
  /** ISO 8601 */
  expiresAt: string;
  /** ISO 8601 */
  createdAt: string;
}
```

---

## Files Domain

### Folder

```typescript
/** File system folder. Maps to `folders` table. */
interface Folder {
  id: number;
  /** User who owns this folder */
  ownerId: number;
  /** Folder display name */
  name: string;
  /** Parent folder ID, null for root-level folders */
  parentFolderId: number | null;
  /** ISO 8601 */
  createdAt: string;
}
```

### FolderPermission

```typescript
/** Per-user permission on a folder. Maps to `folder_permissions` table. */
interface FolderPermission {
  id: number;
  folderId: number;
  userId: number;
  /** Access level granted */
  permissionLevel: PermissionLevel;
}

enum PermissionLevel {
  View = 'view',
  Edit = 'edit',
  Admin = 'admin',
}
```

### FileRecord

```typescript
/** Uploaded file metadata. Maps to `files` table. */
interface FileRecord {
  id: number;
  /** User who uploaded the file */
  ownerId: number;
  /** Containing folder, null if at root */
  folderId: number | null;
  /** Original filename as uploaded */
  filename: string;
  /** MIME type, e.g. "image/png", "audio/mpeg" */
  mimeType: string | null;
  /** File size in bytes */
  sizeBytes: number;
  /** Previous version's file ID, null if no version history */
  parentVersionId: number | null;
  /** ISO 8601 */
  createdAt: string;
}
```

---

## Media Domain

### MediaMetadata

```typescript
/** Extracted audio/video metadata. Maps to `media_metadata` table. */
interface MediaMetadata {
  id: number;
  /** References files.id (one-to-one) */
  fileId: number;
  /** Track/video title from ID3 tags or filename */
  title: string | null;
  /** Artist name */
  artist: string | null;
  /** Album name */
  album: string | null;
  /** Duration in seconds (float) */
  durationSeconds: number | null;
  /** Path to extracted cover art image */
  coverArtPath: string | null;
  /** Audio/video codec, e.g. "mp3", "aac", "h264" */
  codec: string | null;
  /** Bitrate in bits per second */
  bitrate: number | null;
  /** ISO 8601, when metadata was extracted */
  extractedAt: string | null;
}
```

### Playlist

```typescript
/** User-created playlist. Maps to `playlists` table. */
interface Playlist {
  id: number;
  ownerId: number;
  name: string;
  /** Whether other users can view this playlist */
  isShared: boolean;
  /** ISO 8601 */
  createdAt: string;
  /** ISO 8601 */
  updatedAt: string;
}
```

### PlaylistTrack

```typescript
/** Track in a playlist with ordering. Maps to `playlist_tracks` table. */
interface PlaylistTrack {
  id: number;
  playlistId: number;
  fileId: number;
  /** 0-based position in the playlist */
  position: number;
}
```

---

## Projects Domain

### Project

```typescript
/** Portfolio project. Maps to `projects` table. */
interface Project {
  id: number;
  ownerId: number;
  /** Project title */
  title: string;
  /** Markdown description */
  descriptionMd: string | null;
  /** Path to cover image */
  coverImagePath: string | null;
  /** GitHub repository URL */
  githubUrl: string | null;
  /** Live demo URL */
  demoUrl: string | null;
  /** Whether project is featured on portfolio */
  isFeatured: boolean;
  /** ISO 8601 */
  createdAt: string;
  /** ISO 8601 */
  updatedAt: string;
}
```

### ProjectTag

```typescript
/** Tag attached to a project. Maps to `project_tags` table. */
interface ProjectTag {
  projectId: number;
  /** Tag string, e.g. "react", "rust" */
  tag: string;
}
```

### ProjectFile

```typescript
/** File attached to a project. Maps to `project_files` table. */
interface ProjectFile {
  id: number;
  projectId: number;
  fileId: number;
  fileType: ProjectFileType;
  /** Display ordering (0-based) */
  displayOrder: number;
}

enum ProjectFileType {
  Screenshot = 'screenshot',
  Video = 'video',
  Binary = 'binary',
  Other = 'other',
}
```

---

## Chat Domain

### ChatChannel

```typescript
/** Chat channel (group or direct message). Maps to `chat_channels` table. */
interface ChatChannel {
  id: number;
  /** Channel name (null for direct messages) */
  name: string | null;
  /** Channel type */
  type: ChannelType;
  /** User who created the channel */
  createdBy: number | null;
  /** ISO 8601 */
  createdAt: string;
}

enum ChannelType {
  Direct = 'direct',
  Group = 'group',
  General = 'general',
}
```

### ChannelMember

```typescript
/** User membership in a channel. Maps to `channel_members` table. */
interface ChannelMember {
  channelId: number;
  userId: number;
  /** ISO 8601 */
  joinedAt: string;
}
```

### Message

```typescript
/** Chat message. Maps to `messages` table. */
interface Message {
  id: number;
  channelId: number;
  senderId: number;
  /** Message text content */
  content: string;
  /** Optional file attachment */
  attachmentFileId: number | null;
  /** ISO 8601, set when message is edited */
  editedAt: string | null;
  /** ISO 8601, set when message is soft-deleted */
  deletedAt: string | null;
  /** ISO 8601 */
  createdAt: string;
}
```

### MessageRead

```typescript
/** Read receipt watermark. Maps to `message_reads` table (watermark model). */
interface MessageRead {
  channelId: number;
  userId: number;
  /** ID of the last message the user has read in this channel */
  lastReadMessageId: number;
}
```

---

## Dashboard Domain

### WidgetConfig

```typescript
/** Dashboard widget configuration. Maps to `widget_configs` table. */
interface WidgetConfig {
  id: number;
  userId: number;
  /** Widget type identifier */
  widgetType: WidgetType;
  /** Grid column position (0-based) */
  positionX: number;
  /** Grid row position (0-based) */
  positionY: number;
  /** Grid column span */
  width: number;
  /** Grid row span */
  height: number;
  /** Widget-specific configuration */
  configJson: Record<string, unknown>;
}

enum WidgetType {
  SystemStats = 'system_stats',
  Activity = 'activity',
  Weather = 'weather',
  RSS = 'rss',
  Calendar = 'calendar',
}
```

### RSSFeed

```typescript
/** User-subscribed RSS feed. Maps to `rss_feeds` table. */
interface RSSFeed {
  id: number;
  userId: number;
  /** Feed URL */
  url: string;
  /** Feed title (fetched from feed XML) */
  title: string | null;
  /** ISO 8601, when feed was last fetched */
  lastFetched: string | null;
}
```

---

## Activity & Notifications

### ActivityLog

```typescript
/** Activity log entry. Maps to `activity_log` table. */
interface ActivityLog {
  id: number;
  userId: number;
  /** Action performed */
  actionType: ActionType;
  /** Type of entity acted upon */
  targetType: string | null;
  /** ID of the target entity */
  targetId: number | null;
  /** Additional context */
  metadataJson: Record<string, unknown> | null;
  /** ISO 8601 */
  createdAt: string;
}

/** Known action types for the activity log. */
enum ActionType {
  FileUpload = 'file_upload',
  FileDelete = 'file_delete',
  FileShare = 'file_share',
  MessageSend = 'message_send',
  ProjectCreate = 'project_create',
  ProjectUpdate = 'project_update',
  UserLogin = 'user_login',
  UserSignup = 'user_signup',
  ChannelCreate = 'channel_create',
  PlaylistCreate = 'playlist_create',
}
```

### Notification

```typescript
/** User notification. Maps to `notifications` table. */
interface Notification {
  id: number;
  userId: number;
  /** Notification category */
  type: NotificationType;
  /** Short notification title */
  title: string;
  /** Optional longer body text */
  body: string | null;
  /** URL to navigate to when notification is clicked */
  targetUrl: string | null;
  /** Whether user has seen this notification */
  isRead: boolean;
  /** ISO 8601 */
  createdAt: string;
}

enum NotificationType {
  ChatMention = 'chat_mention',
  ChatMessage = 'chat_message',
  FileShared = 'file_shared',
  ProjectComment = 'project_comment',
  SystemAlert = 'system_alert',
  InviteUsed = 'invite_used',
}
```

### NotificationPreference

```typescript
/** Per-event notification preference. Maps to `notification_preferences` table. */
interface NotificationPreference {
  userId: number;
  /** Event type this preference applies to (matches NotificationType values) */
  eventType: string;
  /** Whether notifications of this type are enabled */
  enabled: boolean;
}
```

---

## System & Utility Tables

### SystemConfig

```typescript
/** Runtime key-value configuration. Maps to `system_config` table. */
interface SystemConfig {
  /** Config key, e.g. "registration_enabled" */
  key: string;
  /** Config value as string */
  value: string;
  /** ISO 8601 */
  updatedAt: string | null;
  /** User who last updated this config */
  updatedBy: number | null;
}
```

### Tag

```typescript
/** Global tag. Maps to `tags` table. */
interface Tag {
  id: number;
  /** Unique tag name, e.g. "react" */
  name: string;
}
```

### Tagging

```typescript
/** Polymorphic tag association. Maps to `taggings` table. */
interface Tagging {
  tagId: number;
  /** Entity type, e.g. "file", "project" */
  targetType: string;
  /** ID of the tagged entity */
  targetId: number;
}
```

### IdempotencyKey

```typescript
/** Idempotency tracking for mutation dedup. Maps to `idempotency_keys` table. Not exposed to frontend. */
interface IdempotencyKey {
  key: string;
  userId: number;
  responseStatus: number | null;
  responseBody: string | null;
  /** ISO 8601 */
  createdAt: string;
}
```

---

## API Response Wrappers

These types wrap entity data in API responses.

```typescript
/** packages/forge-sdk/src/types/ (re-exported from @forge/sdk) */

/** Standard paginated list response from any list endpoint. */
interface PaginatedResponse<T> {
  items: T[];
  hasMore: boolean;
  nextCursor: string | null;
}

/** Standard error response body. */
interface ApiErrorResponse {
  error: ErrorCode;
  message: string;
  requestId: string;
}

/** Known API error codes. */
enum ErrorCode {
  ValidationError = 'validation_error',
  NotFound = 'not_found',
  Unauthorized = 'unauthorized',
  Forbidden = 'forbidden',
  Conflict = 'conflict',
  RateLimited = 'rate_limited',
  QuotaExceeded = 'quota_exceeded',
  InternalError = 'internal_error',
  BadGateway = 'bad_gateway',
}

/** Auth endpoint response (login/signup). */
interface AuthResponse {
  accessToken: string;
  user: User;
}

/** Refresh token response. */
interface RefreshResponse {
  accessToken: string;
}

/** Folder contents response from GET /api/v1/folders/:id. */
interface FolderContentsResponse {
  folder: Folder;
  files: PaginatedResponse<FileRecord>;
  subfolders: Folder[];
  permission: 'view' | 'edit' | 'admin' | 'owner';
  breadcrumbs: Array<{ id: number; name: string }>;
}

/** Root folders response from GET /api/v1/folders. */
interface RootFoldersResponse {
  owned: Folder[];
  shared: Array<Folder & { permission: PermissionLevel }>;
}

/** Playlist with tracks response from GET /api/v1/playlists/:id. */
interface PlaylistWithTracks {
  id: number;
  name: string;
  isShared: boolean;
  ownerId: number;
  tracks: Array<{
    position: number;
    fileId: number;
    filename: string;
    title: string | null;
    artist: string | null;
    durationSeconds: number | null;
  }>;
}

/** Channel list item with derived fields. */
interface ChannelListItem {
  id: number;
  name: string | null;
  type: ChannelType;
  memberCount: number;
  lastMessageAt: string | null;
  unreadCount: number;
}

/** Channel detail with members. */
interface ChannelDetail {
  id: number;
  name: string | null;
  type: ChannelType;
  createdBy: number | null;
  members: Array<{
    id: number;
    username: string;
    displayName: string | null;
    avatarUrl: string | null;
  }>;
}

/** Message with sender info as returned by API. */
interface MessageWithSender extends Message {
  senderUsername: string;
}

/** System stats snapshot from GET /api/v1/dashboard/stats. */
interface SystemStats {
  cpuPercent: number;
  memoryPercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  diskPercent: number;
  diskUsedGb: number;
  diskTotalGb: number;
  uptimeSeconds: number;
  activeConnections: number;
  websocketConnections: number;
  requestsPerSecond: number;
}

/** Weather data from GET /api/v1/dashboard/weather. */
interface WeatherData {
  current: {
    temp: number;
    conditions: string;
    icon: string;
  };
  forecast: Array<{
    date: string;
    high: number;
    low: number;
    conditions: string;
    icon: string;
  }>;
}

/** Health check response from GET /api/v1/health. */
interface HealthResponse {
  status: 'ok' | 'degraded';
  uptimeSeconds: number;
  database: 'connected' | 'error';
  storageWritable: boolean;
  activeConnections: number;
  memoryRssMb: number;
}

/** Public user profile from GET /api/v1/public/users/:username. */
interface PublicProfile {
  username: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  projects: Array<{
    id: number;
    title: string;
    coverImageUrl: string | null;
    tags: string[];
  }>;
}

/** Search results from GET /api/v1/search. */
interface SearchResults {
  files: Array<{ id: number; filename: string; folderId: number | null; highlight: string }>;
  messages: Array<{ id: number; channelId: number; senderUsername: string; contentPreview: string }>;
  projects: Array<{ id: number; title: string; highlight: string }>;
  users: Array<{ id: number; username: string; displayName: string | null }>;
}

/** Share link response from POST /api/v1/files/:id/share. */
interface ShareLinkResponse {
  url: string;
  token: string;
  expiresAt: string;
}

/** File upload init response from POST /api/v1/files/upload/init. */
interface UploadInitResponse {
  uploadId: string;
  chunkSize: number;
}

/** Chunked upload status from GET /api/v1/files/upload/:uploadId/status. */
interface UploadStatusResponse {
  uploadId: string;
  filename: string;
  totalChunks: number;
  receivedChunks: number[];
}

/** GitHub README fetch response. */
interface ReadmeResponse {
  html: string;
  fetchedAt: string;
  cached: boolean;
}
```

---

## Frontend-Only Types

Types used only in the frontend, not corresponding to DB tables.

```typescript
/** packages/forge-sdk/src/types/ (continued, re-exported from @forge/sdk) */

/** Track as used by the PlayerContext — combines file + media metadata. */
/** Defined in packages/forge-sdk/src/types/media.ts */
interface Track {
  fileId: number;
  filename: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationSeconds: number | null;
  coverArtUrl: string | null;
  /** URL for streaming: /api/v1/media/{fileId}/stream?token=JWT */
  streamUrl: string;
}

/** Server response from GET /api/v1/media/:id/metadata (snake_case). */
/** Defined in packages/forge-sdk/src/types/media.ts */
interface MediaMetadataResponse {
  file_id: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_seconds: number | null;
  cover_art_url: string | null;
  codec: string | null;
  bitrate: number | null;
}

/** Upload progress state used by UploadModal. */
interface UploadFile {
  file: File;
  progress: number;
  status: 'pending' | 'uploading' | 'complete' | 'error';
  error?: string;
  /** Server response after successful upload */
  result?: FileRecord;
}

/** Optimistic chat message before server acknowledgment. */
interface OptimisticMessage extends Message {
  /** Client-generated UUID for dedup */
  tempId: string;
  /** True while awaiting server ack */
  isPending: boolean;
}
```

---

## Table-to-Interface Quick Reference

| # | Database Table | TypeScript Interface | Domain |
|---|----------------|---------------------|--------|
| 1 | `users` | `User` | Auth |
| 2 | `invite_codes` | `InviteCode` | Auth |
| 3 | `sessions` | `Session` | Auth |
| 4 | `folders` | `Folder` | Files |
| 5 | `folder_permissions` | `FolderPermission` | Files |
| 6 | `files` | `FileRecord` | Files |
| 7 | `media_metadata` | `MediaMetadata` | Media |
| 8 | `playlists` | `Playlist` | Media |
| 9 | `playlist_tracks` | `PlaylistTrack` | Media |
| 10 | `projects` | `Project` | Projects |
| 11 | `project_tags` | `ProjectTag` | Projects |
| 12 | `project_files` | `ProjectFile` | Projects |
| 13 | `chat_channels` | `ChatChannel` | Chat |
| 14 | `channel_members` | `ChannelMember` | Chat |
| 15 | `messages` | `Message` | Chat |
| 16 | `message_reads` | `MessageRead` (watermark) | Chat |
| 17 | `widget_configs` | `WidgetConfig` | Dashboard |
| 18 | `rss_feeds` | `RSSFeed` | Dashboard |
| 19 | ~~`calendar_events`~~ | _(retired in migration 019; see `events` / `EventRecord` in `@forge/sdk`)_ | Calendar |
| 20 | `activity_log` | `ActivityLog` | Activity |
| 21 | `notifications` | `Notification` | Notifications |
| 22 | `notification_preferences` | `NotificationPreference` | Notifications |
| 23 | `system_config` | `SystemConfig` | System |
| 24 | `tags` | `Tag` | System |
| 25 | `taggings` | `Tagging` | System |
| 26 | `idempotency_keys` | `IdempotencyKey` | System |
| 27 | `schema_migrations` | _(not modeled — internal)_ | System |

---

## Related Documents

| Document | Relationship |
|----------|-------------|
| [archive/api_specification.md](archive/api_specification.md) | API endpoints that return these types |
| [error_handling.md](error_handling.md) | `ApiErrorResponse` and error code handling |
| [ui_design_guide.md](ui_design_guide.md) | How these types render in the UI |
| `server/src/db/migrations/001_initial_schema.sql` | Source SQL schema these interfaces map from |
