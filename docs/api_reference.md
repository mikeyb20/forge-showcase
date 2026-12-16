# Forge API Reference

**Generated:** 2026-05-04
**Base URL:** `http://localhost:8080`
**WebSocket:** `ws://localhost:8080/ws` with `Sec-WebSocket-Protocol: forge.v1, forge.auth.<jwt>`

## Conventions

- **Auth:** Endpoints marked *Auth: Yes* require `Authorization: Bearer <access_token>`.
- **Admin:** Endpoints marked *Admin* additionally require the token's user to have role `admin`.
- **Query token fallback:** Endpoints that serve binary media (file download, media stream and cover, thumbnail, project cover) also accept `?token=<media_token>` for `<audio>`/`<img>` tags. The media token comes with every login and refresh (`media_token`), lives as long as the access token, works only in the query string, only on GET/HEAD and only on exactly these five routes: `/files/:id/download`, `/files/:id/thumbnail`, `/media/:id/stream`, `/media/:id/cover`, `/projects/:id/cover` (audit T2; everywhere else it is a 401), and is refused as a Bearer header, so a leaked link can't call the API. A full access token in `?token=` still works while `query_access_token=true` (the default, for phone builds from before 2026-12-13).
- **Pagination:** List endpoints support `cursor` or `cursor_created_at` + `cursor_id`, with `limit` (default 20, max 100).
- **Error mapping:** Services return typed `ServiceError` codes mapped by `Middleware::mapServiceError`:
  NotFound → **404**, Forbidden → **403**, BadRequest → **400**, Conflict → **409**,
  TooManyRequests → **429**, BadGateway → **502**, ServiceUnavailable → **503**, Internal → **500**.
- **Rate limiting:** Auth endpoints are rate-limited (token-bucket); exhaustion returns **429** with `Retry-After`.

---

## Health

### GET /api/health
Health check for monitoring. No auth. Runs the same database probe as `/readyz` (one `SELECT 1` through the pool).

**Response 200:** `{"status":"ok","message":"Server is running","database":"connected"}`
**Response 503:** `{"status":"degraded","message":"Database unreachable","database":"error"}` while the database doesn't answer (E7). A server whose database is unreachable at start doesn't serve at all: it exits after `db_startup_retry_seconds` and systemd restarts it.

### GET /readyz
Readiness check for the watchdog. No auth, but only for direct requests from this machine: the socket peer must be loopback and the request must carry no `X-Forwarded-For`, `Forwarded`, `X-Real-IP` or `X-Forwarded-Host` header. Anything else (a proxy such as tailscale serve or Pangolin adds those headers) gets a plain 404. Cheap: one `SELECT 1`, one tiny temp file created and deleted in `storage_path`, and one read of `schema_migrations`. Sent with `Cache-Control: no-store`. It fails with 503 when the server cannot do its job; `/api/health` checks only the database.

Checks:
- `db`: a trivial query through the connection pool succeeds.
- `storage`: `storage_path` exists as a directory and a uniquely named temp file can be written and removed there. The directory is never created by the check.
- `migrations`: every migration file found in `migrations_path` at startup is recorded in `schema_migrations`. Also listed when the database is unreachable, since it cannot be verified.

**Response 200:** `{"status":"ready"}`
**Response 503:** `{"status":"not_ready","failed":["db"|"storage"|"migrations",...]}`. Failure details are logged (category `general`, messages starting `Readiness:`), never returned.

---

## Auth

**Refresh token in the body (audit A-2):** login, signup, two-step, refresh and password change put `refresh_token` in the JSON body only for apps: requests with no `Origin` and no `Sec-Fetch-Mode` header (the phone app, scripts). Browsers get it only as the HttpOnly cookie, so page script never sees it.

### POST /api/v1/auth/signup
Register a new account. Rate-limited. No auth.

**Body:** `{username, email, password, invite_code}` (all required). Username and email are stored trimmed; one that differs from another account's only in case is taken (E2). `password`: 12 to 256 characters (counted as characters, not bytes), not ending in a line break (E3).
**Response 200:** `{access_token, media_token, refresh_token, user:{...}}` + `Set-Cookie: refresh_token` (HttpOnly, Secure, SameSite=Strict)
**Errors:** 400 missing fields / invalid fields / invalid invite / password too short, too long or ending in a line break, 409 username taken / email already registered (ignoring case), 429 rate limited, 500 database failure

### POST /api/v1/auth/login
Log in. Rate-limited. No auth.

**Body:** `{username_or_email, password}`. The name is trimmed and matched ignoring case (E2); the password is compared exactly as typed.
**Response 200:** `{access_token, media_token, refresh_token, user:{...}}` + `Set-Cookie: refresh_token`
**Response 200, two-step login on:** `{two_step_required: true, two_step_token, expires_in: 300}` and no tokens. Send the ticket and a code to `POST /api/v1/auth/login/two-step`.
**Errors:** 400 missing fields, 401 invalid credentials, 429 rate limited, locked, or slowed (`Retry-After`): locked per account and client IP after 5 failures (`login_lockout_*`); past 50 failures on the account from every IP in 15 minutes, an account without two-step gets one try a minute (`login_ceiling_*`, S-05)

### POST /api/v1/auth/login/two-step
Step 2 of a two-step login. Rate-limited. No Bearer: the ticket is the credential (5 minutes).

**Body:** `{two_step_token, code}`. `code` is the 6-digit authenticator code (each one works once) or an unused recovery code (`XXXXX-XXXXX`, any case, dash optional; used up).
**Response 200:** same as login (`{access_token, media_token, refresh_token, user}` + cookie)
**Errors:** 400 missing fields, 401 wrong code or expired/invalid ticket (wrong codes count toward an account-wide code lockout, from every IP), 429 locked

### POST /api/v1/auth/refresh
Mint a new access token from the refresh cookie or body. Rate-limited. No auth.

**Body (optional):** `{refresh_token}` — falls back to `refresh_token` cookie
**Response 200:** `{access_token, media_token}` (+ `refresh_token` for apps) + new `Set-Cookie: refresh_token`
**Errors:** 401 missing/invalid refresh token

### POST /api/v1/auth/logout
Revoke current session. Auth: Yes.

**Body (optional):** `{refresh_token}` — falls back to cookie
**Response 200:** `{message:"Logged out"}` + cleared cookie. Ends the whole login (the refresh-token family), and its access tokens stop working at once (E5): access tokens carry the family id as the `fid` claim. Tokens from before that claim existed stay valid until they expire. The sign-out is kept in `session_revocations`, so a restart doesn't undo it.

### Two-step login settings (Auth: Yes)
`user.two_step_enabled` (true/false) is on every full user object.

- **GET /api/v1/users/me/two-step**: `{enabled, setup_pending, recovery_codes_left}`
- **POST /api/v1/users/me/two-step/setup** `{password}`: `{secret, otpauth_uri}` (`Cache-Control: no-store`). Shows the secret for the app (base32) and an `otpauth://` URI for a QR code. Two-step is not on yet. Errors: 400 wrong password (counts toward the lockout), 409 already on, 429 locked.
- **POST /api/v1/users/me/two-step/enable** `{code}`: turns it on and returns `{recovery_codes: [10 × "XXXXX-XXXXX"]}`, shown only this once. Errors: 400 no setup / wrong code, 409 already on.
- **POST /api/v1/users/me/two-step/disable** `{password, code}`: turns it off and forgets the secret and codes. Errors: 400 wrong password or code.
- **POST /api/v1/users/me/two-step/recovery-codes** `{code}`: new `{recovery_codes}`. The old ones stop working.

The secret is stored encrypted with a key derived from `jwt_secret`. Changing `jwt_secret` makes stored secrets unreadable (step 2 answers 500), and those users then need an admin reset.

### POST /api/v1/users/me/sessions/revoke-all
Sign out every session of mine, this one included. Auth: Yes.
**Response 200:** `{sessions_ended}` + cleared cookie. Access tokens, media tokens and game passes issued before now are refused at once, not after their life, and stay refused after a restart (`session_revocations`, S-10). Open WebSockets of the account get close code 4001 at once (T1).

---

## Users & Profiles

### GET /api/v1/users/me
Own profile. Auth: Yes.
**Response 200:** `{id, username, email, display_name, bio, role, avatar_path, theme_pref, created_at, updated_at}`

### PUT /api/v1/users/me
Update own profile. Auth: Yes.
**Body:** `{display_name?, bio?, email?, current_password?, theme_pref?}` (all optional). A changed `email` needs `current_password` (audit A-17); sending the current email again needs nothing.
**Response 200:** updated user
**Errors:** 400 invalid email / no valid fields / missing or wrong current password (wrong ones count toward the account lockout), 409 email already in use (ignoring case; the email is stored trimmed)

### PUT /api/v1/users/me/password
Change password. Auth: Yes.
**Body:** `{current_password, new_password}`
**Response 200:** `{message:"Password updated", access_token, media_token}` (+ `refresh_token` for apps) + new `Set-Cookie: refresh_token`. A new password ends every session of the account, other devices and media links included, at once (audit A-17); the reply is a fresh session for this device.
**Errors:** 400 new password shorter than 12 or longer than 256 characters or ending in a line break / wrong current password

### POST /api/v1/users/me/avatar
Upload avatar image (multipart/form-data). Auth: Yes.
**Body (multipart):** `avatar` (JPEG/PNG/GIF, ≤5 MB)
**Response 200:** `{avatar_path:"/storage/avatars/..."}`
**Errors:** 400 no file / invalid format / too large, 500 processing failure

### GET /api/v1/users/search
Search users by username/display name. Auth: Yes.
**Query:** `q` (≥2 chars)
**Response 200:** `[{id, username, display_name, avatar_path}]` (≤10 results, excludes self)

### GET /api/v1/users/:id
Profile by id. Auth: Yes (since the public-domain hardening; ids count up, so open access would list every user).
**Response 200:** `{id, username, display_name, bio, avatar_path, created_at}`
**Errors:** 404 user not found

### GET /api/v1/users/:id/activity
User's activity stream. A member may read only their own; an admin may read any user's. Auth: Yes.
**Query:** `limit, type, cursor_created_at, cursor_id`
**Response 200:** `{activities:[{id, user_id, action, entity_type, entity_id, metadata, created_at}], has_more, next_cursor_created_at, next_cursor_id}`
**Errors:** 403 not own user (and caller is not an admin)

### GET /api/v1/public/users/:username
Profile by username. Auth: Yes (any signed-in user; 401 for a real and a missing username alike).
**Response 200:** `{id, username, display_name, bio, avatar_path, created_at, featured_project_count}`
**Errors:** 404 user not found

### GET /api/v1/public/users/:username/projects
Public featured projects for a user (max 20, newest first). Auth: Yes (any signed-in user).
**Response 200:** `[{id, owner_id, title, description_md, cover_image_path, github_url, demo_url, area, status, is_featured, is_public, created_at, updated_at, tags:[...], owner_username}]`

### GET /api/v1/public/users/:username/showcase
All public projects for a user, for the showcase site. Auth: Yes (any signed-in user; a future showcase site reads it with its own login or API token). Ordered by `sort_order` then `id`.
**Query:** `limit` (1-100, default 50), `cursor` (`"sort_order,id"` from `next_cursor`)
**Response 200:** `{projects:[{id, title, description_md, github_url, demo_url, area, status, sort_order, is_featured, created_at, updated_at, tags:[...], owner_username}], has_more, next_cursor?}`
**Errors:** 400 invalid cursor, 404 user not found

### GET /storage/avatars/:filename
Serve avatar file. No auth. Supports `?token=`.
**Response 200:** binary (image/*)
**Errors:** 400 path traversal attempt, 404 not found

### GET /api/v1/admin/users
List all users. Auth + Admin.
**Query:** `limit, search, cursor_created_at, cursor_id`
**Response 200:** `{items:[...full users], has_more, next_cursor_created_at, next_cursor_id}`
`storage_quota_bytes` in every full user (here, `/users/me`, login) is the quota that applies: an admin's is never below 50 GiB, whatever the row says (T4).

### PUT /api/v1/admin/users/:id
Update any user (role, display_name, bio). Auth + Admin.
**Body:** `{role?, display_name?, bio?}`
**Response 200:** updated user
**Errors:** 400 no fields / self-role change, 404 not found

### DELETE /api/v1/admin/users/:id
Delete user. Auth + Admin. Once the delete commits, their files on disk go too (D-116): originals no other user's row shares, thumbnails, caches, unfinished chunked uploads, the avatar.
**Response 204**
**Errors:** 400 self-delete, 404 not found

### DELETE /api/v1/admin/users/:id/two-step
Turn off a user's two-step login (lost phone and recovery codes) and sign them out everywhere. Auth + Admin.
**Response 204**
**Errors:** 404 not found

### POST /api/v1/admin/users/:id/sessions/revoke
Sign out every session of one user. Auth + Admin.
**Response 200:** `{sessions_ended}`
**Errors:** 404 not found

### POST /api/v1/admin/sessions/revoke-all
Sign out every session of every user, the caller included (incident kill switch). Auth + Admin.
**Response 200:** `{sessions_ended}` + cleared cookie

---

## Activity

### GET /api/v1/activity
Activity feed, scoped by role: a `member` gets only their own activity; an `admin` gets every user's. The role is taken from the access token, so a role change applies once the token is refreshed. Auth: Yes.
**Query:** `limit, type, cursor_created_at, cursor_id`
**Response 200:** `{activities:[{...with user info}], has_more, next_cursor_created_at, next_cursor_id}`

---

## Files

### POST /api/v1/files/upload
Upload small file (multipart). Auth: Yes.
**Body (multipart):** `file` (binary), `folder_id?` (int)
**Response 201:** `{id, filename, size_bytes, mime_type, folder_id, created_at, ...}`
**File names (D-115):** kept as UTF-8 (accents, emoji, any script); `/`, `\`, NUL, control and bidi-override characters are dropped, a bare `.`/`..` becomes `unnamed`, at most 200 bytes. Same rule for chunked uploads and folder names.
**Errors:** 400 no file / MIME mismatch / quota exceeded / file name not valid UTF-8, 403 no edit permission on `folder_id`, 413 file over `max_upload_bytes`, 500 save failure

### GET /api/v1/files
List files. Auth: Yes.
**Query:** `limit, folder_id` (-1 for root, default 0), `sort` (`date` newest first, default; `name` A-Z, case-insensitive; `size` largest first), cursor: `cursor_created_at` + `cursor_id` for `date`, `cursor_value` + `cursor_id` for `name`/`size` (fix 63)
**Response 200:** `{items:[...], has_more, next_cursor?: {created_at, id, value?}}`. `value` (the sort key) is set for `name`/`size`; send it back as `cursor_value`. A non-numeric `size` cursor restarts at the first page.
**Errors:** 400 `sort` not date, name or size

### GET /api/v1/files/:id
File metadata. Auth: Yes.
**Response 200:** file object
**Errors:** 404 not found

### GET /api/v1/files/:id/download
Download file. Auth: Yes. Supports `Range` header + `?token=` query.
**Response 200 / 206 (range):** binary with `Content-Disposition: attachment; filename="<ASCII fallback>"`, plus `; filename*=UTF-8''<percent-encoded name>` when the name isn't plain ASCII (RFC 5987, E10)
**Errors:** 404 not found (missing, no access, or data missing on disk), 416 range not satisfiable, 500 lookup failed

### PATCH /api/v1/files/:id
Update file metadata (move between folders, rename). Auth: Yes.
**Body:** `{folder_id?, filename?}`
**Response 200:** updated file
**Errors:** 404 file/folder not found, 403 permission denied

### DELETE /api/v1/files/:id
Delete file. Auth: Yes.
**Response 204**
**Errors:** 404 not found, 403 not owner

### GET /api/v1/files/:id/versions
Version history for a file. Auth: Yes.
**Response 200:** `{versions:[{id, version_number, size_bytes, created_at, is_current}]}`
**Errors:** 404 file not found

### POST /api/v1/files/:id/restore
Restore a previous version as new head. Auth: Yes.
**Response 201:** restored file object
**Errors:** 404 not found

### POST /api/v1/files/:id/share
Create public share link (the owner only). Auth: Yes.
**Body (optional):** `{expires_in_hours?}` (default 24). Limits (lane L4): admins 1–720 (30 days);
everyone else 1–72 (3 days) and at most 10 live links at a time. Audio and video need
`guest_shareable` (set by an admin, below), admins included.
**Response 200:** `{token, file_id, expires_at}`
**Errors:** 400 expiry over the caller's limit / too many live links / audio or video not marked
shareable, 404 file not found

### DELETE /api/v1/files/:id/share
End every live share link of a file now (lane L4). Auth: Yes, the owner or an admin.
**Response 200:** `{file_id, revoked}`
**Errors:** 404 file not found (or not yours)

### GET /api/v1/files/shared/:token
Download via share link. No auth.
**Response 200:** binary
**Errors:** 404 link not found / expired, or audio/video whose `guest_shareable` was turned off

### PUT /api/v1/files/:id/guest-shareable
Mark a file as fine to share with non-admins (lane L4). Auth: admin.
**Body:** `{guest_shareable: bool}`
**Response 200:** the file object (with `guest_shareable`)
**Errors:** 400 body, 403 not an admin, 404 file not found

### PUT /api/v1/folders/:id/guest-shareable
Same for every audio/video file in the folder and its sub-folders. Auth: admin.
**Body:** `{guest_shareable: bool}`
**Response 200:** `{folder_id, guest_shareable, updated}`
**Errors:** 400 body, 403 not an admin, 404 folder not found

**Guest media rule (lane L4).** Audio and video (by MIME type `audio/*`, `video/*`, or extension
mp3, flac, ogg, oga, opus, m4a, aac, wav, wma, aiff, mp4, m4v, mkv, webm, avi, mov, wmv, mpg,
mpeg) owned by someone else reach a non-admin only when `guest_shareable` is true: folder
listings leave them out, metadata/download/stream/cover/visual answer 404, shared playlists
hide their tracks, and `POST /media/playlists/:id/tracks` only takes files the caller may play.
Owners and admins are not limited. Files carry `guest_shareable` in every file object.

### POST /api/v1/files/upload/init
Initiate chunked upload. Auth: Yes.
**Body:** `{filename, total_size, mime_type?, folder_id?}`
**Response 201:** `{upload_id, chunk_size}`
**Errors:** 400 missing fields / quota exceeded / size invalid / file name not valid UTF-8 / 16 unfinished uploads already open, 403 no edit permission on `folder_id`, 413 `total_size` over `max_upload_bytes`
**Quota (lane L4):** used bytes plus every unfinished upload's `total_size` must fit; complete checks again (400 quota exceeded, the upload stays open). New accounts get 2 GiB (migration 036); an admin never counts below 50 GiB.

### POST /api/v1/files/upload/:upload_id/chunk
Upload a chunk. Auth: Yes.
**Headers:** `x-chunk-index` (int, required)
**Body:** raw binary chunk
**Response 200:** `{received_chunks, next_chunk_index}`
**Errors:** 400 missing/invalid index / empty body, 404 upload not found (or started by another user)

### GET /api/v1/files/upload/:upload_id/status
Poll chunked-upload status. Auth: Yes.
**Response 200:** `{upload_id, progress, received_chunks:[int...], total_chunks, total_size}`
**Errors:** 404 upload not found

### POST /api/v1/files/upload/:upload_id/complete
Finalize chunked upload. Auth: Yes.
**Response 201:** completed file object
**Errors:** 400 missing chunks / not active, 403 edit permission on `folder_id` lost since init (upload stays active), 404 upload not found (or started by another user), 500 save failure

---

## Folders

### POST /api/v1/folders
Create folder. Auth: Yes.
**Body:** `{name, parent_folder_id?}`
**Response 201:** folder object
**Errors:** 400 empty name / name too long, 403 no edit permission on the parent (or the parent does not exist), 500 database failure

### GET /api/v1/folders
List root folders (owned + shared). Auth: Yes.
**Response 200:** `{owned:[...], shared:[{...folder, permission_level}]}`. Each folder carries `item_count` (direct subfolders + files) and `size_bytes` (all files in its subtree), fix 63.

### GET /api/v1/folders/:id
Folder detail + contents. Auth: Yes.
**Query:** `sort` (as `GET /api/v1/files`)
**Response 200:** folder with children/files; subfolders carry `item_count` and `size_bytes` (fix 63); `my_permission` is the caller's own level here (`view`, `edit` or `admin`; the web app hides Upload and New Folder below `edit`, T9)
**Errors:** 400 bad `sort`, 404 not found, 403 no access

### PUT /api/v1/folders/:id
Update folder (rename, move). Auth: Yes.
**Body:** `{name?, parent_folder_id?}`
**Response 200:** updated folder
**Errors:** 404 not found, 403 permission denied

### DELETE /api/v1/folders/:id
Delete folder. Auth: Yes.
**Response 204**
**Errors:** 404 not found, 403 not owner

### POST /api/v1/folders/:id/share
Share folder with a user. Auth: Yes. Requires admin permission on folder.
**Body:** `{user_id, permission}` (permission ∈ `view`/`edit`/`admin`)
**Response 200:** `{id, folder_id, user_id, username, permission_level}`
**Errors:** 400 missing/invalid fields, 403 permission denied, 404 user/folder not found, 500 database failure

### PUT /api/v1/folders/:id/permissions
Change share permission. Auth: Yes.
**Body:** `{user_id, permission}`
**Response 200:** updated share record
**Errors:** 400/403/404 as above

### DELETE /api/v1/folders/:id/share/:user_id
Remove share. Auth: Yes.
**Response 204**
**Errors:** 403 permission denied, 404 share/folder not found

### GET /api/v1/folders/:id/shares
List shares on a folder. Auth: Yes.
**Response 200:** `{owner_id, owner_username, shares:[{user_id, username, permission_level}]}`
**Errors:** 403 no access, 404 folder not found

---

## Media & Playlists

### GET /api/v1/media/:id/stream
Stream media inline (audio/video). Auth: Yes. Supports `Range` + `?token=`.
**Response 200 / 206:** binary with `Content-Disposition: inline`
**Errors:** 404 file not found

### GET /api/v1/media/:id/metadata
Media metadata (duration, bitrate, codec, dimensions). Auth: Yes.
**Response 200:** `{duration, bitrate, width?, height?, codec, title?, artist?, album?, ...}`
**Errors:** 404 metadata not found

### GET /api/v1/media/:id/cover
Cover art / thumbnail. Auth: Yes.
**Response 200:** binary image
**Errors:** 404 no cover, 500 read failure

### GET /api/v1/files/:id/thumbnail
256 px thumbnail of an uploaded image. Auth: Yes (or `?token=` for `<img>` tags).
**Response 200:** binary image
**Errors:** 404 no thumbnail (yet). Since fix-list item 21 (1e) thumbnails are made on a background worker after the upload answers, so a photo can 404 for a moment after its upload; the web and phone clients ask again after 1, 2 and 4 s (`useRetryingImage` in `@forge/sdk-react`). The photo is listed in `GET /api/v1/images` at once (width/height null until done). `GET /api/v1/images` answers `total` (all of the user's photos) on the first page only, i.e. when no cursor is sent (fix 64). A thumbnail the worker's queue had no room for is queued by its first 404.

### GET /api/v1/media/tracks
The caller's own audio files with tag metadata, newest first. Auth: Yes. Cursor-paginated by `(created_at, id)`.
**Query:** `limit?`, `cursor_created_at?` + `cursor_id?` (both or neither; from `next_cursor`)
**Response 200:** `{tracks:[{file_id, filename, size_bytes, mime_type, title, artist, album, duration_seconds, cover_art_url, created_at}], has_more, next_cursor?:{created_at, id}}`
**Errors:** 400 bad cursor

### GET /api/v1/media/:id/visual
Precomputed visualizer data for an audio file (16 bands × 20 fps, one byte per band). Auth: Yes; same access rule as streaming. The first request queues an ffmpeg decode in the background.
**Response 200:** `{file_id, version, fps, bands, frame_count, duration_seconds, frames}` (`frames` = base64, `frame_count × bands` bytes)
**Response 503:** `Visual track is being prepared` with `Retry-After: 2` (poll), or `Visualizer data unavailable` (decode failed or no ffmpeg; until restart)
**Errors:** 400 not an audio file, 404 file not found / no access

### GET /api/v1/playlists
List playlists. Auth: Yes.
**Response 200:** `[{id, name, owner_id, is_shared, track_count, created_at}]`

### POST /api/v1/playlists
Create playlist. Auth: Yes.
**Body:** `{name, is_shared?}`
**Response 201:** playlist object
**Errors:** 400 missing name

### GET /api/v1/playlists/:id
Playlist detail + tracks. Auth: Yes.
**Response 200:** `{id, name, is_shared, tracks:[{file_id, position, filename, duration, ...}]}`
**Errors:** 403 private playlist, 404 not found

### PUT /api/v1/playlists/:id
Update playlist (rename, reorder tracks). Auth: Yes. Owner only.
**Body:** `{name?, is_shared?, track_order?:[int]}`
**Response 200:** updated playlist
**Errors:** 403 not owner, 404 not found

### DELETE /api/v1/playlists/:id
Delete playlist. Auth: Yes. Owner only.
**Response 204**
**Errors:** 403 not owner, 404 not found

### POST /api/v1/playlists/:id/tracks
Add track. Auth: Yes.
**Body:** `{file_id, position?}`
**Response 200:** updated playlist
**Errors:** 400 missing file_id, 404 file/playlist not found, **409 track already in playlist**

### DELETE /api/v1/playlists/:id/tracks/:file_id
Remove track. Auth: Yes.
**Response 204**
**Errors:** 404 track not in playlist

---

## Chat

### POST /api/v1/chat/channels
Create channel. Auth: Yes.
**Body:** `{name, is_public?}`
**Response 201:** `{id, name, is_public, created_by, created_at}`
**Errors:** 400 name too long, 409 name taken

### GET /api/v1/chat/channels
List channels I'm a member of. Auth: Yes.
**Response 200:** `[{id, name, is_public, created_by, last_message_at, unread_count}]`

### GET /api/v1/chat/channels/discover
Public channels I'm not in yet. Auth: Yes.
**Response 200:** `[{id, name, created_by, created_at, member_count}]`

### GET /api/v1/chat/channels/:id
Channel detail. Auth: Yes.
**Response 200:** `{id, name, is_public, created_by, created_at}`
**Errors:** 403 not a member (private), 404 not found

### PUT /api/v1/chat/channels/:id
Update channel. Auth: Yes. Creator only.
**Body:** `{name, is_public?}`
**Response 200:** updated channel
**Errors:** 403 not creator

### DELETE /api/v1/chat/channels/:id
Delete channel. Auth: Yes. Creator only.
**Response 204**
**Errors:** 403 not creator

### GET /api/v1/chat/channels/:id/messages
List messages. Auth: Yes.
**Query:** `before?` (msgId cursor), `limit?`
**Response 200:** `[{id, channel_id, sender_id, sender_name, content, created_at, edited_at}]` (newest first after reverse)
**Errors:** 403 not a member

### POST /api/v1/chat/channels/:id/messages
Send message. Auth: Yes. Broadcasts `chat:message` via WS.
**Body:** `{content}`
**Response 201:** message object
**Errors:** 400 content too long, 403 not a member

### PUT /api/v1/chat/channels/:id/messages/:msgId
Edit message. Auth: Yes. Author only. Broadcasts `chat:edit` via WS.
**Body:** `{content}`
**Response 200:** updated message
**Errors:** 403 not author, 404 not found

### DELETE /api/v1/chat/channels/:id/messages/:msgId
Delete message. Auth: Yes. Author or channel creator. Broadcasts `chat:delete` via WS.
**Response 204**
**Errors:** 403 not allowed, 404 not found

### POST /api/v1/chat/channels/:id/join
Join a public channel. Auth: Yes.
**Response 200:** `{joined:true}`
**Errors:** 403 channel is private, 404 not found, 409 already a member

### POST /api/v1/chat/channels/:id/leave
Leave a channel. Auth: Yes.
**Response 200:** `{left:true}`

### GET /api/v1/chat/channels/:id/members
List members. Auth: Yes.
**Response 200:** `[{user_id, username, display_name, avatar_path, role}]`
**Errors:** 403 not a member

### POST /api/v1/chat/channels/:id/members
Add member. Auth: Yes. Creator only.
**Body:** `{user_id}`
**Response 200:** `{added:true}`
**Errors:** 400 missing user_id, 403 not creator, 409 already a member

### DELETE /api/v1/chat/channels/:id/members/:userId
Remove member. Auth: Yes. Creator only.
**Response 204**
**Errors:** 403 not creator, 404 not a member

### POST /api/v1/chat/channels/:id/read
Update read watermark. Auth: Yes.
**Body:** `{messageId}`
**Response 200:** `{marked:true}`
**Errors:** 400 missing messageId

---

## Notifications

### GET /api/v1/notifications
List notifications. Auth: Yes.
**Query:** `limit` (1–100, default 20), `cursor`, `unread_only` (bool)
**Response 200:** `{notifications:[{id, user_id, type, title, body, target_url, is_read, created_at}], has_more, next_cursor}`

### GET /api/v1/notifications/count
Unread count. Auth: Yes.
**Response 200:** `{unread_count:int}`

### PUT /api/v1/notifications/:id/read
Mark one read. Auth: Yes.
**Response 204**
**Errors:** 404 not found

### PUT /api/v1/notifications/read-all
Mark all read. Auth: Yes.
**Response 200:** `{marked:int}`

### GET /api/v1/notifications/preferences
User preferences. Auth: Yes.
**Response 200:** `{preferences:[{event_type, enabled}]}`

### PUT /api/v1/notifications/preferences
Update preferences. Auth: Yes.
**Body:** `{preferences:[{event_type, enabled}]}`
**Response 200:** updated preferences object
**Errors:** 400 missing preferences array / malformed entry

---

## Projects & Search

### GET /api/v1/projects
List projects. Auth: Yes.
**Query:** `cursor, limit (1–100), tag, owner_id, featured`
**Response 200:** `{items:[...], has_more, next_cursor}`

### POST /api/v1/projects
Create project. Auth: Yes. `is_public` defaults to **false**: a new project is private until asked.
**Body:** `{title?, description_md?, github_url?, demo_url?, is_public?, tags?, area?, status?, sort_order?}` (`status`: active, shipped, paused, retired; empty string clears `area`/`status`; `area` max 64; `sort_order` integer, ±1,000,000)
**Response 201:** project object
**Errors:** 400 field length exceeded

### GET /api/v1/projects/:id
Project detail. Auth: Yes.
**Response 200:** `{id, owner_id, owner_username, title, description_md, github_url, live_url, is_featured, is_public, tags:[...], files:[...], created_at, updated_at}`
**Errors:** 403/404

### PUT /api/v1/projects/:id
Update project. Auth: Yes. Owner only.
**Body:** `{title?, description_md?, github_url?, demo_url?, is_public?, tags?, area?, status?, sort_order?}` (`status`: active, shipped, paused, retired; empty string clears `area`/`status`; `area` max 64; `sort_order` integer, ±1,000,000)
**Response 200:** updated project
**Errors:** 400 validation, 403 not owner

### DELETE /api/v1/projects/:id
Delete project. Auth: Yes. Owner only.
**Response 204**
**Errors:** 403/404

### PUT /api/v1/projects/:id/featured
Toggle featured flag. Auth: Yes. Owner only.
**Response 200:** updated project

### GET /api/v1/projects/:id/cover
Serve cover image. Auth: Yes.
**Response 200:** binary image
**Errors:** 403/404/500

### PUT /api/v1/projects/:id/cover
Set cover image from existing file. Auth: Yes.
**Body:** `{file_id}`
**Response 200:** project object
**Errors:** 400 missing file_id

### POST /api/v1/projects/:id/files
Attach file (screenshot/asset). Auth: Yes.
**Body:** `{file_id, file_type?, display_order?}`
**Response 201:** attachment object
**Errors:** 400 missing file_id, **409 already attached**

### DELETE /api/v1/projects/:id/files/:file_id
Detach file. Auth: Yes.
**Response 204**

### GET /api/v1/projects/:id/readme
Fetch GitHub README (cached). Auth: Yes.
**Response 200:** `{markdown, cached}`
**Errors:** 400 no GitHub URL, 404 project / README / repository not found, 429 rate limited, 502 fetch failed

### GET /api/v1/projects/:id/github-stats
GitHub repo stats (cached). Auth: Yes.
**Response 200:** `{stars, language, description, cached}`
**Errors:** 400 no GitHub URL, 404 project / repository not found, 429 rate limited, 502 fetch failed

### GET /api/v1/projects/:id/activity
"Where it's at" for the project page (fix list 42). Auth: Yes, the project's owner only (even for a public project, since a private repo's commit messages would leak).
GitHub is asked on the background worker: until it has answered, **202** `{pending: true, retry_after_ms, state}` (the SDK asks again). Commits are cached 10 minutes; an expired copy is served with `commits_stale: true` while one refresh runs.
**Response 200:** `{repo: "owner/name"|null, commits: [{sha, message (first line), date|null, author|null, url}]|null, commits_error: string|null, commits_stale, note: {name, note, next_step, updated_at, status, maturity|null}|null, note_error: string|null}`. `repo` and the rest are null when the project has no GitHub link. `note` is the automation repo's `state/project-notes.json` entry for that repo name (any case), only for `automation_owner_username`. A GitHub failure fills `commits_error` and still returns the note. The token needs **Contents: Read-only** on the repo for commits.
**Errors:** 403 not the owner, 404 project not found, 503 busy

### GET /api/v1/search
Full-text search across files, messages, projects, users and notes. Auth: Yes. Matching ignores accents both ways (`cafe` finds `café`, `café` finds `cafe`): text and query go through the `forge_english` search setup, english with `unaccent` before the stemmer (migration 041, D-134).
**Query:** `q` (required), `type?` (`all`/`files`/`messages`/`projects`/`users`/`notes`), `limit?` (1-50, default 20)
- Note filters (F-07, AC-28), the same as `GET /notes`: `kind`, `state` (`inbox`/`filed`/`archived`), `project_id`, `include_archived=true`, `tag` (repeat; every one must be on the note, any case). Archived notes are hidden unless `state=archived` or `include_archived=true`. They apply to notes with `type=all` too.
- `cursor` (`type=notes` only, AC-29): `next_cursor` from the previous page. Pages are ordered by rank, then id, newest id first on ties, so every match shows once.
**Response 200:** `{files:[...], messages:[...], projects:[...], users:[...], notes:[...]}`; with `type=notes`: `{notes:[...], has_more, next_cursor?}`. A note hit is `{id, title, snippet, created_at, kind, state, url, project_id, tags}` (`url`: a bookmark's link, else null).
**Errors:** 400 missing q / q too long / bad filter value / invalid cursor

---

## Dashboard

### GET /api/v1/dashboard/widgets
Current widget layout. Auth: Yes.
**Response 200:** `{widgets:[{id, widget_type, position_x, position_y, width, height, config}]}`

### PUT /api/v1/dashboard/widgets
Save widget layout. Auth: Yes.
**Body:** `{widgets:[{widget_type, position_x, position_y, width, height, config}]}`
(widget_type ∈ weather, rss_feed, calendar, system_stats, recent_activity, storage_usage, now_playing, quick_notes, clock, fx_rate, todos, focus_projects, todays_brief; web dashboard only, the phone Home has no widgets)
**Response 200:** saved widgets
**Errors:** 400 invalid array / unknown widget_type / missing fields, 500 save failure

### GET /api/v1/dashboard/weather
Weather for a location, from Open-Meteo (no API key; geocoding cached 24 h, forecast `weather_cache_ttl_seconds`). Auth: Yes.
**Query:** `location` (required; free text, `"Toronto"` or `"Toronto, CA"`: a 2-letter part after the comma is a country code, anything else matches the region or country), `units` (`metric`/`imperial`, default metric)
**Response 200:** `{current:{temp, feels_like, humidity, conditions, icon, location}, forecast:[{date, temp_min, temp_max, conditions, icon}], cached, stale}` (`icon` is an OpenWeatherMap-style code such as `02n`; `stale: true` = past its cache time, the last good value while a refresh runs)
**Response 202 (fix-list item 18):** `{"pending": true, "retry_after_ms": 1000}`: nothing cached for this place and units yet. The lookup runs on the server's background worker, never on the request; ask again after `retry_after_ms`. The SDK's `dashboardApi.getWeather` does this up to 5 times. A cached value past its TTL is answered at once (`stale: true`) and refreshed in the background; a scheduler job (`upstream_warm`, every 10 min) refreshes entries due within 15 min.
**Errors:** 400 missing location, 404 location not found, 502 upstream error (after a failed background lookup with nothing cached, that error is the answer for 60 s)

### GET /api/v1/dashboard/fx
Daily exchange rate to CAD from the Bank of Canada Valet API (`fx_valet_url`; no key; cached 6 h per series; 4 s upstream timeout). Auth: Yes (any signed-in user).
**Query:** `series` (default `FXUSDCAD`; must match `^FX[A-Z]{3}CAD$`, the widget offers USD, EUR, GBP, JPY)
**Response 200:** `{series, base, quote:"CAD", rate, date, previous_rate|null, previous_date|null, change|null, source:"Bank of Canada", stale}` (`rate` is CAD per 1 `base` on `date`; `previous_*` is the Bank's prior publication day; `stale: true` = the Bank could not be reached and this is the last good value)
**Response 202 (item 18):** `{"pending": true, "retry_after_ms": 1000}` while the series is not cached yet; as for weather, the Bank is asked on the background worker and the client asks again.
**Errors:** 400 series not allowed, 404 the Bank has no such series, 502 upstream error with nothing cached

### GET /api/v1/dashboard/todos (removed)
Removed in M-32 (2026-12-08). It was the owner's read-only to-do list; to-dos now live at [`GET /api/v1/todos`](#to-dos-m-21), for every user. The path answers 404.

### GET /api/v1/dashboard/focus-projects
Focus projects, read-only: the `focus` list of `state/project-focus.json` with each repo's note from `state/project-notes.json` in `automation_repo` on `automation_branch` (GitHub via `github_api_token`; cached 10 min; 4 s timeout; only the user named by `automation_owner_username`). Auth: Yes. **Automation owner only.**
**Response 200:** `{projects:[{name, note, next_step, updated_at, status, maturity|null}], truncated, fetched_at, stale}` in focus order; a repo with no note gets empty strings. `stale: true` when either file is a last good copy.
**Response 202 (fix-list item 27):** `{"pending": true, "retry_after_ms": 1000, "state": "fetching"}`: nothing cached yet (the first read after a start). GitHub is read on the server's background worker, never on the request; ask again (the SDK does, up to 5 times). An expired copy is answered at once and refreshed in the background; the files are fetched at start and the `upstream_warm` job refreshes them before they expire.
**Errors:** 403 not the automation owner, 502 GitHub error with nothing cached (after the background read failed; asked again after 60 s), 503 `automation_repo` not set (or an `automation_*` setting invalid)

`/focus-projects` is not cursor-paginated: it returns a small, bounded config snapshot (a file of a few dozen entries), not a list query over a table. It is hard-capped at 100 entries; `truncated: true` says the cap cut it.

### GET /api/v1/dashboard/rss
List subscribed RSS feeds. Auth: Yes. Never waits on a feed (fix-list item 26): the stored items are answered at once, and a feed older than an hour is refreshed on the background worker (10 s timeout); its new items are saved and shown on the next read. A failed refresh keeps the stored items and is tried again after 5 min.
**Response 200:** `{feeds:[{id, url, title, items:[...]}]}`
**Errors:** 503 service unavailable

### POST /api/v1/dashboard/rss
Add feed. Auth: Yes. The feed is fetched once to check it, on the background worker (item 26).
**Body:** `{url}`
**Response 202:** `{"pending": true, "retry_after_ms": 1000, "state": "fetching"}` while the feed is fetched: send the same request again. The result waits 5 min for it. The SDK's `dashboardApi.addRSSFeed` does this for up to about 15 s.
**Response 201:** feed object
**Errors:** 400 invalid url / missing, 409 duplicate (answered before any fetch), 502 fetch failed (said once; the next try fetches again), 503 service unavailable or the worker queue is full

### DELETE /api/v1/dashboard/rss/:id
Unsubscribe. Auth: Yes.
**Response 204**
**Errors:** 404 not found, 503 service unavailable

### GET /api/v1/dashboard/stats
System stats (CPU/mem/disk). Auth: Yes, **admin only** (403 for members; security audit 2026-12).
**Query:** `history?=true` to include time-series
**Response 200:** `{cpu_percent, memory_percent, disk_percent, ..., uptime_seconds, timestamp, last_backup_at, history?:[...]}` (`last_backup_at`: ISO string from `backup_status_path`, or null; not included in history entries or `stats:update` WS messages)
**Errors:** 403 not an admin, 503 service unavailable

### GET /api/v1/dashboard/fx/batch
Several daily exchange rates to CAD in one call (D-47), for the Exchange rates widget. Reads the same per-series cache as `/dashboard/fx` (6 h; 60 s retry window after a failed refresh). Auth: Yes (any signed-in user).
**Query:** `series` comma-separated, e.g. `FXUSDCAD,FXEURCAD` (each must match `^FX[A-Z]{3}CAD$`; blanks and duplicates dropped, order kept; at most 24 distinct series)
**Response 200:** `{rates:[...]}`, one entry per distinct series in request order. Each entry is the `/dashboard/fx` shape, or `{series, error}` when that series could not be loaded (unknown at the Bank, upstream error with nothing cached). One failing series never fails the others.
Since fix-list item 18 the request makes no upstream call: every series is read from the cache (`stale: true` once expired, refreshed in the background), and if any series is not cached yet the whole answer is **202** `{"pending": true, "retry_after_ms": 1000}` while the background worker fetches it (one call per series, however many ask). The old 6 s request budget no longer applies to this route.
**Errors:** 400 `series` missing/empty, a series not allowed, or more than 24 series; 503 service unavailable

---

## Calendar Events

Owner-only. Times are stored as local wall-clock (`start_local`/`end_local`, `YYYY-MM-DDTHH:MM[:SS]`) plus an IANA `timezone`; `start_utc` is derived. The `/calendar` page, the dashboard calendar widget and the mobile Calendar tab all use these endpoints.

### GET /api/v1/events
List the caller's events by `start_utc`. Auth: Yes.
**Query:** `limit?` (1-100, default 50), `cursor?`
**Response 200:** `{events:[event], has_more, next_cursor?}`

### GET /api/v1/events/instances
Occurrences in a window, with recurrence expanded. Auth: Yes.
**Query:** `from`, `to` (ISO, required; window up to 366 days), `limit?` (1-1000, default 200)
**Response 200:** `{instances:[{event_id, start_utc, end_utc, title, description, all_day, rrule}], truncated}`
**Errors:** 400 missing/invalid window

### POST /api/v1/events
Create. Auth: Yes.
**Body:** `{title, start_local, end_local, description?, timezone? (default UTC), all_day?, rrule?}`
**Response 201:** `{id, owner_id, title, description, start_local, end_local, timezone, all_day, rrule, start_utc, created_at, updated_at}`
**Errors:** 400 invalid field / unknown timezone / end before start / bad rrule

### GET /api/v1/events/:id, PUT /api/v1/events/:id, DELETE /api/v1/events/:id
Read, update (any create field; `rrule: null` clears it) or delete one event. Auth: Yes. Owner only.
**Response:** 200 event / 200 event / 204
**Errors:** 400 invalid field, 404 not found

### GET /api/v1/events/:id/reminders, PUT /api/v1/events/:id/reminders
Read or replace the event's reminders (minutes before each occurrence). Auth: Yes. Owner only.
**Body (PUT):** `{offsets:[int]}` (up to 5, each 0-40320; `[]` clears)
**Response 200:** `{offsets:[int]}`

## Notes

Personal Markdown notes, private to their owner. Each note has a `kind` (`note`, `idea`,
`bookmark`, `howto`, `config`, `report`) and a `state` (`inbox`, `filed`, `archived`).
Notes made before migration 020 are `note` / `filed`. Reports are imported briefs
(`source` `automation:{kind}`); their `created_at` is 00:00 America/Toronto on the date
in the file name. Another user's note answers exactly like a missing one (404).

Tags belong to their owner and are shared by notes and projects: names are trimmed, 1-64
characters, at most 32 per item, and compared without case (the first spelling saved is kept).
A tag no note or project uses any more is removed.

**Note object:** `{id, owner_id, title, body_md, kind, state, url|null, source|null, project_id|null, tags:[name], created_at, updated_at}`

### GET /api/v1/notes
Own notes, newest first. Auth: Yes.
**Query:** `limit?` (1-100, default 20), `cursor?` (`next_cursor` from the previous page), `kind?` (one of the note kinds; `kind=report` is the Reports list, newest first by report date), `state?` (`inbox`, `filed`, `archived`), `project_id?`, `include_archived?` (`true`; with no `state`, archived notes are hidden unless this is set), `tag?` (repeatable; only notes with every given tag, any case; at most 32)
**Response 200:** `{notes:[note], has_more, next_cursor?}`
**Errors:** 400 bad cursor, unknown kind or state, non-numeric project_id, more than 32 tags

### GET /api/v1/notes/inbox/count
The caller's notes in state `inbox`. Auth: Yes.
**Response 200:** `{count}`

### POST /api/v1/notes
Create. Auth: Yes.
**Body:** `{title (1-255), body_md? (up to 100,000 bytes), kind? (default note), state? (default filed; capture paths send inbox), url? (http or https, at most 2,048 chars; required for bookmark), project_id? (one of the caller's projects), tags? ([name]), source? (`share` or `web`: where a signed-in capture came from; set once, PUT ignores it)}`
**Response 201:** note
**Errors:** 400 missing/invalid title, body too large, unknown kind or state, bookmark without a valid link, bad url, project not the caller's, tags not a list of valid names, any other source

### GET /api/v1/notes/:id, PUT /api/v1/notes/:id, DELETE /api/v1/notes/:id
Read, update or delete one note. Auth: Yes. Owner only. PUT takes any of `title`, `body_md`, `kind`, `state`, `url` (null clears; refused while the note is a bookmark) and `project_id` (null clears) and `tags` (replaces the set; `[]` removes all). Deleting a project keeps its notes and clears their link.
E14 conflict check: PUT may also send `base_updated_at`, the note's `updated_at` as the client loaded it. If the note was saved since (compared to the millisecond, the precision `updated_at` is sent in), nothing is written and the answer is **409** `{error: "Changed on another device", error_code: "note_conflict", note: <the note as it is now>}`. Saving again with that note's `updated_at` as the base overwrites it ("Keep mine"). Without `base_updated_at` the last save wins, as before (older phone apps). Take the next base from each 200 response.
**Response:** 200 note / 200 note / 204
**Errors:** 400 invalid field, nothing to update or a `base_updated_at` that isn't a timestamp, 404 not found or another user's note, 409 changed since `base_updated_at`

### GET /api/v1/tags
The caller's tags, A to Z ignoring case, with how many notes and projects use each. Auth: Yes.
**Query:** `limit?` (1-100, default 50), `cursor?` (`next_cursor` from the previous page)
**Response 200:** `{tags:[{id, name, count}], has_more, next_cursor?}`
**Errors:** 400 bad cursor

---

## Covers (fix list 54)

Placeholder covers for a project, album, playlist or folder without a real image: the hat
art, the item's initials and one of 12 brand shades. The colours live in the SDK
(`packages/forge-sdk/src/design/covers.ts`); the server saves only the shade index per
owner, type and key (migration 033). Keys come from the SDK's `coverKey`: the item's id for
projects, playlists and folders, and `al-` + a hash of artist + album for albums. A key is
1-64 characters of `[A-Za-z0-9_.:-]`. The server does not check that the item exists: each
user only ever reads and writes their own rows.

### GET /api/v1/covers?type=&keys=
Shades for up to 200 keys, key -> 0-11. A key seen for the first time is given the least-used
shade among the caller's items of that type (ties: the lowest index) and saved, in request
order and in one transaction, so a saved shade never changes on its own. Auth: Yes.
No cursor: it is a lookup of the keys the caller names, capped at 200, so there is nothing
to page; the SDK's `coversApi.shades` splits longer lists into calls of 200.
**Query:** `type` (`project|album|playlist|folder`), `keys` (comma-separated; repeated
`keys=` also works; duplicates count once)
**Response 200:** `{type, shades:{key: shade}}`
**Errors:** 400 bad type, no keys, a bad key, more than 200 keys

### PUT /api/v1/covers/:type/:key
The user's repick: save `shade` for one item (seen before or not). Auth: Yes.
**Body:** `{shade}` (whole number 0-11)
**Response 200:** `{type, key, shade}`
**Errors:** 400 bad type, bad key, shade missing / not a whole number / out of range

---

## UI preferences (fix list 59)

Per-user layout choices saved on the server (migration 034), so they follow the user to every
browser. One JSON value per user and key; only known keys are accepted. Today's only key is
`nav_menu`, the left menu's folders.

`nav_menu` value: `{folders: [{id, name, items: [path]}]}`. 1-20 folders; `id` 1-40 of
`[a-z0-9-]`, unique; `name` 1-40 characters after trimming; `items` are menu page paths
(`/`, `/notes`, `/calendar`, `/assistant`, `/files`, `/photos`, `/music`, `/library`,
`/projects`, `/calculator`, `/chat`, `/activity`). Unknown paths and repeats are dropped and
any page left out is added to the end of the last folder, so every page appears exactly once.
A folder may be empty. The SDK's `navMenu.ts` holds the same list and the default folders.

### GET /api/v1/me/ui-prefs/:key
The caller's saved value. Auth: Yes. No cursor: one keyed value.
**Response 200:** `{key, value, updated_at}`; `value` and `updated_at` are null when never saved
(the client then shows its default)
**Errors:** 404 unknown key

### PUT /api/v1/me/ui-prefs/:key
Save a value; "Reset to default" saves the default. Auth: Yes.
**Body:** `{value}`
**Response 200:** `{key, value, updated_at}` with the tidied value as saved
**Errors:** 400 body without `value` or a value of the wrong shape (named in the message),
404 unknown key

---

## Admin Config

### GET /api/v1/admin/config
System config map. Auth + Admin.
**Response 200:** `{config:{key:value,...}}`

### PUT /api/v1/admin/config
Update config keys. Auth + Admin.
**Body:** `{key1:value1, key2:value2}` (values must be strings). Only keys on the allow-list
(`DashboardService::editableConfigKeys()` = SDK `ADMIN_CONFIG_EDITABLE_KEYS`; empty today, D-119).
**Response 200:** updated config
**Errors:** 400 empty body / non-string value / key too long / a key off the allow-list,
including server state such as `assistant_claude_spend`, `assistant_llm_settings` and
`security_alert_state` (audit S-08); 403 for a `todo_sync_*` key (audit S-01: those change only
through the routes below). Any error means nothing is written.

### GET /api/v1/admin/todo-sync/review
Audit S-01. The automation repo's `scripts/todos.py` version waiting for an admin, if any.
Auth + Admin. Only while the server has `automation_clone_path` (404 otherwise).
**Response 200:** `{review: null | {sha256, commit|null, commit_url|null, seen_at}}`
(`sha256` is `"missing"` when the script is gone; that can't be approved).

### POST /api/v1/admin/todo-sync/approve
Approve the version shown by the route above. Auth + Admin, rate limited.
**Body:** `{sha256, password, code}` (`code`: a current two-step or recovery code)
**Response 204.** The sync runs again at once.
**Errors:** 400 missing field / wrong password / wrong code; 403 two-step login is off;
409 `sha256` is not the version waiting (it changed again: reload); 429 locked or busy.

`automation_import_status` (read-only in practice) holds the last briefs import:
`{last_run_at, ok, error|null, last_success_at|null, result?}`.

### POST /api/v1/admin/automation/check
Run one briefs import check now (Forge Hub F-10/F-11). Auth + Admin; API tokens are
never accepted. Runs in the request with a 3-second work budget and a 5-second GitHub
timeout (D-29), so the server is never held long; anything left continues on the
scheduler (20-second budget per run).
**Response 200:** `{created, updated, unchanged, skipped_too_large:[path], created_in_check, new_titles:[string], tree_unchanged, complete}` (`complete:false` = the rest is queued)
**Errors:** 409 a check is already running; 429 GitHub rate limit; 502 GitHub unreachable, token refused (401), no access (403/404) or bad reply, each with a message naming what to check; 500 owner username not a user; 503 import off (`automation_repo` empty or an `automation_*` setting invalid; the server log says which)

---

## Invites

### GET /api/v1/invites/validate
Validate an invite code. **No auth, rate-limited (auth bucket — same as `/api/v1/auth/{login,signup,refresh}`).** Used by mobile onboarding to pre-check an invite (and surface the server name) before routing to signup. Web admin doesn't call this.

**Query:** `code` (required, ≤ 64 chars)
**Response 200 (valid):** `{valid:true, server_name, expires_at}` — code exists, unused, not expired. `server_name` comes from the `server_name` config key (default `"Forge"`).
**Response 200 (invalid):** `{valid:false, reason:"used"|"expired"}` — code exists but is unusable.
**Response 404:** `{error:"Invite not found"}` — code does not exist.
**Errors:** 400 missing or oversized `code`; 429 if the auth bucket is exhausted (with `Retry-After`).

### POST /api/v1/invites
Create invite code. Auth + Admin.
**Body (optional):** `{expires_in_hours?}` (1–8760)
**Response 201:** `{id, code, created_at, expires_at}`
**Errors:** 500 creation failure

### GET /api/v1/invites
List invite codes. Auth + Admin.
**Query:** `limit, cursor_created_at, cursor_id`
**Response 200:** `{items:[{id, code, created_by, created_by_name, used_by, used_by_name, created_at, expires_at}], has_more, next_cursor_created_at, next_cursor_id}`

### DELETE /api/v1/invites/:id
Delete invite. Auth + Admin.
**Response 204**
**Errors:** 400 cannot delete used invite, 404 not found

---

## Devices

Push-notification device tokens. Mobile clients register on login (and after permission grant) and unregister at sign-out. The server reaps tokens on `DeviceNotRegistered` errors from the upstream provider.

### POST /api/v1/devices
Register or refresh a push token for the authenticated user. Auth.
Upserts on `(user_id, token)` so re-registering the same token rotates `provider`/`platform`.
**Body:** `{token:string (≤255), provider:"expo"|"fcm"|"apns", platform:"ios"|"android"|"web"}`
**Response 201:** `{id, created_at}`
**Errors:** 400 missing body / invalid token (empty or > 255) / invalid provider / invalid platform; 401 unauthenticated

### DELETE /api/v1/devices
Unregister a single token belonging to the authenticated user (called at sign-out and when permission is revoked). Auth.
**Body:** `{token:string}`
**Response 204**
**Errors:** 400 missing body / empty token; 404 token not found for this user

---

## WebSocket

**Endpoint:** `GET /ws` with `Sec-WebSocket-Protocol: forge.v1, forge.auth.<jwt>`; the server answers `Sec-WebSocket-Protocol: forge.v1`. A browser `Origin` must be in `allowed_origins` or match the request's host (else 403). The old `?token=<jwt>` form works only while `ws_query_token=true`. Details: [websocket_protocol.md](websocket_protocol.md#handshake).

On connect, the server auto-subscribes the client to all channels they're a member of and defers two initial frames (sent on the next event-loop tick):
- `presence:list` — snapshot of currently online users
- `notification:count` — unread count

The server sends periodic WebSocket pings (binary PING opcode) every 30 s; idle connections beyond 120 s are closed.

### Client → Server

| Type | Payload | Purpose |
|------|---------|---------|
| `chat:send` | `{channelId:int, content:string, tempId?:string}` | Send a message. Server acks with `chat:ack` then broadcasts `chat:message` to other members. |
| `chat:typing` | `{channelId:int}` | Broadcast typing indicator to channel. Client should throttle (~3 s). |
| `chat:read` | `{channelId:int, messageId:int}` | Update read watermark. |
| `chat:focus` | `{channelId:int \| null}` | Signal which channel is currently open. Suppresses notifications for that channel. |
| `presence:heartbeat` | `{}` | Keep-alive + `last_active` timestamp refresh. |
| `presence:request` | `{}` | Request a `presence:list` snapshot (used on reconnect). |
| `stats:subscribe` | `{}` | Subscribe to system stats broadcasts (admin only). |
| `stats:unsubscribe` | `{}` | Unsubscribe from stats. |

### Server → Client

| Type | Payload | When emitted |
|------|---------|--------------|
| `chat:ack` | `{channelId, messageId, tempId?}` | After `chat:send` succeeds — lets the sender resolve the optimistic message. |
| `chat:message` | `{channelId, message:{id, sender_id, sender_name, content, created_at, edited_at?}}` | New message (to other members). |
| `chat:edit` | `{channelId, message:{...}}` | A member edited a message. |
| `chat:delete` | `{channelId, messageId}` | A member deleted a message. |
| `chat:typing` | `{channelId, userId, username}` | Another user is typing. |
| `chat:unread` | `{channelId, unread_count}` | Per-channel unread count changed. |
| `notification:new` | `{notification:{id, user_id, type, title, body, target_url, is_read, created_at}}` | New or coalesced notification. |
| `notification:count` | `{unread_count:int}` | Total unread count changed. |
| `presence:list` | `{users:[{userId, username}]}` | Snapshot of online users. |
| `presence:update` | `{userId, username, status:"online"\|"offline"}` | Incremental presence change. |
| `stats:update` | `{cpu, memory, disk, ...}` | Periodic system stats (if subscribed, admin). |
| `error` | `{message, code?}` | Protocol / message error. |

### WebSocket close codes

| Code | Meaning |
|------|---------|
| 1000 | Normal closure |
| 1001 | Going away |
| 1002 | Protocol error (malformed frame) |
| 1008 | Policy violation (auth failure) |
| 1009 | Message too big (frame >16 MB) |
| 4001 | Login token expired: sent 60 s after the token used at the handshake runs out; the socket is dropped 30 s later if the client does not close it. The SDK client refreshes its token and reconnects at once. |

---

## Error Response Format

All JSON error responses share the same shape:

```json
{"error": "<human-readable message>"}
```

Status codes follow [ServiceError](../server/src/util/ServiceError.h) mapping. CORS headers are present on all responses including errors (CORS middleware runs before rate-limit).

---

## Add from GitHub

Phase 6 F-21 (D-46, D-51). An admin names one repo; Forge shows that repo and adds it as a project only when the admin presses Add. There is no route that lists repos, and the server never calls GitHub's list or search endpoints (AC-83). GitHub is reached with `github_api_token` (`FORGE_GITHUB_TOKEN` on homebox), 5 s timeout, on the background worker (item 28); a lookup's answer is kept 60 s.

### GET /api/v1/admin/github/repo?name=

Auth: Yes, **admin only** (403 otherwise). `name` is `name` or `owner/name`; a bare name takes the owner from config key `github_default_owner`. Calls `GET https://api.github.com/repos/{owner}/{name}` once.

Response `200`:
```json
{"full_name": "mikeyb20/forge", "name": "forge", "description": "Custom HTTP server", "private": true,
 "pushed_at": "2026-12-07T21:15:00Z", "html_url": "https://github.com/mikeyb20/forge", "already_imported": false}
```
**Response `202` (fix-list item 28):** `{"pending": true, "retry_after_ms": 1000, "state": "looking_up"}` while GitHub is asked on the server's background worker (never on the request); ask again with the same name. A finished lookup is kept 60 s, so the Add press that follows reuses it. The SDK's `githubImportApi.lookup(name, onProgress?)` retries and reports the state.

`description` and `pushed_at` may be `null`. `already_imported` is true when any project's `github_url` points at this repo (http or https, `www.`, case, trailing `/` or `.git` ignored).

Errors: `400` empty or malformed name, or a bare name with no `github_default_owner`; `404` no such repo, or the token cannot read it (the message names `FORGE_GITHUB_TOKEN`); `429` GitHub rate limit; `502` GitHub unreachable, token refused (401) or denied (403), with a message naming `FORGE_GITHUB_TOKEN (github_api_token)`.

### POST /api/v1/admin/github/repo/import

Auth: Yes, **admin only** (403 otherwise). Body `{"full_name": "owner/name"}` (as the preview shows it). Looks the repo up again, then creates exactly one project owned by the caller: title = repo name, `description_md` = repo description, `github_url` = `html_url`, `status` `active`, `is_public` false, `is_featured` false (AC-81).

Response `201`: the project, same shape as `POST /api/v1/projects`.

Response `202` (item 28): `{"pending": true, "retry_after_ms": 1000, "state": "fetching"}` when there is no lookup of this repo from the last 60 s and GitHub is being asked; send the same request again. Nothing is created until the answer is 201.

Errors: `400` missing `full_name` or not `owner/name`; `404` as for the lookup; `409` the repo already has a Forge project, nothing added (AC-82); `429`/`502` as for the lookup.


## Assistant usage and budgets (M-24)

### GET /api/v1/assistant/usage
- **Auth:** required (any signed-in user; was admin-only before M-24).
- **Response 200:** the caller's own month of Claude spend:
  `{"month": "2026-12", "spent_usd": 1.2, "budget_usd": 10, "provider": "claude"|"local", "model": "Claude Opus 5.5", "claude_configured": true}`.
  Admins also get `"total_usd"` (all users this month) and `"ceiling_usd"` (`assistant_claude_total_cap_usd`).
  `budget_usd` is `assistant_claude_admin_cap_usd` for admins, `assistant_claude_user_cap_usd` for everyone else.

### GET /api/v1/assistant/usage/summary?range=7d|30d|3m|12m
- **Auth:** required, admin only (403 for members). `range` defaults to `30d`; anything else is 400.
- **Response 200:**
  `{"range", "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "timezone", "days": [{"day", "requests", "cost_usd", "failures"}], "totals": {"requests", "cost_usd", "failures", "avg_duration_ms", "input_tokens", "output_tokens"}, "by_model": [{"provider", "model", "requests", "cost_usd"}], "by_skill": [{"skill", "requests", "cost_usd"}], "by_user": [{"user_id"|null, "username"|null, "requests", "cost_usd"}]}`.
  `days` has every day of the range (server local days), oldest first. A bounded aggregate, so no cursor: at most 366 days and one entry per model, skill or user. `user_id` is null for deleted users and rolled-up rows.
- Rows come from `assistant_usage` (one per assistant request, no question or answer text); see [assistant.md](assistant.md#cost-budgets-and-usage).

## LLM settings and feedback

See [assistant.md](assistant.md#routing-route-like-moe). Every assistant reply now carries
`"request_id"` (32 hex chars), also on confirm replies of the same request.

### GET /api/v1/assistant/settings
- **Auth:** required, admin only (403 otherwise).
- **Response 200:**
  `{"settings": S, "defaults_from_config": S, "claude_models": [{"id": "claude-opus-5-5", "label": "Claude Opus 5.5"}, ...], "efforts": ["low", "medium", "high", "xhigh", "max"], "groups": [{"name": "music", "description": "...", "skills": ["play_music", "music_control"]}, ...], "claude_configured": true, "budgets": {"admin_usd": 150, "user_usd": 10, "total_usd": 200}}`
  where `S` is
  `{"routing": true, "default": {"provider": "claude"|"local", "model": ""}, "router": {"provider", "model"} | null, "groups": {"music": {"provider": "local", "model": "qwen3-1.7b"}}, "local": {"url", "model", "label", "timeout_seconds", "max_tokens", "temperature", "top_p", "context_length", "system_prompt", "stop": []}, "claude": {"model", "max_tokens", "effort"}}`.
  `model: ""` means the provider's default (`claude.model` or `local.model`). `budgets` are read-only (server.conf). No API key anywhere.

### PUT /api/v1/assistant/settings
- **Auth:** required, admin only.
- **Body:** `S` (or `{"settings": S}`); keys left out keep their current values; `groups`, when sent, replaces the whole override map; an override equal to `default` is dropped.
- **Response 200:** same as GET, after saving. The new routing is live for the next request.
- **Errors:** `400` naming the first bad field (`local.temperature must be between 0 and 2`; ranges in [assistant.md](assistant.md#llm-settings-admin-page-assistantsettings)).

### GET /api/v1/assistant/local-models
- **Auth:** required, admin only (403 otherwise). 503 when the assistant is off.
- **Query:** `refresh=1` drops the cache and starts a new look.
- **Response 200:** `{"models": [{"id", "file", "on_disk", "served", "size_bytes", "status"}], "endpoint_url", "endpoint_reachable": true|false|null, "models_dir", "folder_error": null|"...", "pending": false, "age_seconds": 12}`.
  `id` is the name to send (the endpoint's id when served, else the file name without `.gguf`); `file` is `""` when the model isn't in the folder; `status` is llama-server router mode's `status.value` or null. `endpoint_reachable` is null when no endpoint is set. Served models come first, then folder-only ones, each sorted by id. Not paged: at most 200 files plus what the endpoint lists.
- **Never blocks:** the endpoint call (5 s timeout) and the folder scan run on a background thread with a 60 s cache. `pending: true` means a look is running (and `models` may be empty or from the last look): ask again shortly.

### POST /api/v1/assistant/feedback
- **Auth:** required (any signed-in user; login only like the other assistant routes).
- **Body:** `{"request_id": "<from the reply>", "rating": 1 | -1 | 0}` (0 clears).
- **Response 200:** `{"request_id", "rating"}`.
- **Errors:** `400` bad body or rating; `404` no such request id among the caller's own replies (another user's id looks missing).

### GET /api/v1/assistant/usage/summary: `by_group`
- Added: `"by_group": [{"group", "stage", "provider", "model", "requests", "failures", "avg_duration_ms", "cost_usd", "good", "bad"}]`, one entry per routed group and model (`group` is `""` for requests from before migration 026).
- Added (migration 029): `stage` is `"pick"` or `"router"`. Router calls get one line per router model with `group: ""`; its `requests` are router calls and `failures` router answers that named no known group. Elsewhere in the summary, `requests` and `failures` count turns (pick calls) only, while `cost_usd` and tokens include router calls; `by_model` counts calls per model and `by_skill` holds pick calls only.

## Assistant storage map (fix list 5)

The places the `where_is` skill points at (docs/assistant.md "Storage map"). Stored in `runtime_config` key `assistant_storage_map`. The list endpoint returns the whole map (at most 50 entries), so it needs no pagination.

### GET /api/v1/assistant/storage-map
- **Auth:** required, admin only (403 otherwise).
- **Response 200:** `{"entries": [{"name", "path", "note", "admin_only"}], "limits": {"max_entries": 50, "max_name": 60, "max_path": 200, "max_note": 200}, "browse_enabled": bool}`; `entries` is `[]` until saved. `browse_enabled` (fix list 25) is true when server.conf has approved folders for the picker below.

### GET /api/v1/assistant/storage-map/browse (fix list 25)
- **Auth:** required, admin only (403 otherwise).
- **Query:** `path` (optional; absolute, URL-encoded), `cursor` (optional; `next_cursor` of the previous page).
- **Response 200, no `path`:** the approved folders from server.conf `storage_browse_roots`: `{"path": "", "root": "", "parent": null, "folders": [{"name", "path"}], "next_cursor": null}`. No disk access.
- **Response 200, with `path`:** its sub-folders, sorted by name (byte order), 200 per page: `{"path", "root", "parent", "folders": [{"name", "path"}], "next_cursor": "<last name>" | null}`. `parent` is `""` at an approved folder (back to the list). Folders only: no files, no sizes, no dot-folders, no symlinks that lead out of every approved folder. `path` is shown under the approved folder it really sits in (a symlink into another approved folder shows that folder's name).
- **Response 202:** `{"pending": true, "poll_after_ms": 500}` while a sleeping drive opens (read off the event loop); ask again for the result (kept 10 s).
- **Errors:** `400` path not absolute, containing `..` (also after URL-decoding), a control character or null byte, over 200 characters, not a folder, or a bad cursor; `403` outside every approved folder (checked on the text first, then on the resolved path, so a symlink out is refused) or unreadable; `404` the folder no longer exists; `503` no approved folders (the picker is off) or too many folders opening at once (`Retry-After: 1`).

### PUT /api/v1/assistant/storage-map
- **Auth:** required, admin only.
- **Body:** `{"entries": [{"name", "path", "note"?, "admin_only"?}]}`, the whole list (replaces it). Names and paths are trimmed.
- **Response 200:** same as GET, after saving.
- **Errors:** `400` naming the first bad entry: not an array, more than 50 entries, `entries[i].name is required` / `is empty` / longer than 60 characters / `is used twice` (any case), `entries[i].path` not absolute, containing `..`, a control character or null byte, or longer than 200, `entries[i].note` longer than 200, `entries[i].admin_only` not a boolean, any other key (`entries[i].x is not allowed`).

## Saved assistant conversations (fix list 3)

The /assistant page keeps separate chats per user (migration 027; see [assistant.md](assistant.md#saved-conversations)).
All routes: **auth required** (login, like the other assistant routes), only when `assistant_enabled=true`, and **owner scoped**: another user's conversation id is a `404`, exactly like a missing one.

Conversation `C`: `{"id": 12, "title": "Plan the garden for spring", "created_at", "updated_at", "archived": false, "preview": "Your events for the next 7 days."}`. `title` is `""` until the first message names it; `updated_at` is the last message's time (renaming doesn't change it); `preview` is the last message's text, at most 120 characters, `""` for an empty chat.

Message `M`: `{"id": 340, "conversation_id": 12, "role": "user"|"assistant", "content": "...", "reply": {...}|null, "request_id": "9f2c..."|null, "created_at"}`. `reply` is the whole assistant reply as `POST /assistant` returned it (`status`, `skill`, `tier`, `message`, `data`, `model`, `provider`, `fell_back`, `request_id`), **without** any `confirm_token` (top level or in `data.choices[]`) and without `expires_in`. A failed request is stored as `reply: {"status": "error", "message": "..."}`. `null` for user turns.

### GET /api/v1/assistant/conversations?q=&archived=false&cursor=&limit=30
- Newest `updated_at` first. `q`: case-insensitive title substring (`%` and `_` match literally). `archived=true` lists archived chats only (default: active only). `limit` 1 to 100 (default 30).
- **Response 200:** `{"items": [C], "has_more": bool, "next_cursor"?: "..."}`; pass `next_cursor` back as `cursor`.
- **Errors:** `400` bad cursor, `archived` not `true`/`false`, `q` longer than 120 characters.

### POST /api/v1/assistant/conversations
- **Body (optional):** `{"title"?: "..."}` (1 to 120 characters, one line). Without a title the conversation is untitled until its first message.
- **Response 201:** `C`.

### PATCH /api/v1/assistant/conversations/:id
- **Body:** `{"title"?: "...", "archived"?: bool}`, at least one. Title trimmed, 1 to 120 characters, no control characters.
- **Response 200:** `C`. **Errors:** `400` bad body or title; `404`.

### DELETE /api/v1/assistant/conversations/:id
- **Response 204.** Its messages go with it (`ON DELETE CASCADE`). **Errors:** `404`.

### GET /api/v1/assistant/conversations/:id/messages?cursor=&limit=50
- Each page holds the **newest** `limit` messages older than the cursor, **oldest first inside the page**; `next_cursor` asks for the page before it. So a chat opens at its latest messages and "Load earlier messages" walks back. `limit` 1 to 100 (default 50).
- **Response 200:** `{"items": [M], "has_more": bool, "next_cursor"?: "..."}`. **Errors:** `400` bad cursor; `404`.

### Changes to existing routes
- `POST /api/v1/assistant` accepts `"conversation_id"` (the caller's own; `404` otherwise, `400` if not a positive integer). With it the server ignores `history`, builds the model's history from the last 6 stored turns (failed requests left out), stores the user's words once the turn is queued, and stores the reply when it is produced. The `202` also carries `"conversation": C` (after the store, so a first message's auto title is in it). Without `conversation_id` nothing changes and nothing is stored (the header panel).
- `POST /api/v1/assistant/confirm` accepts `"conversation_id"`: checked first (`404` before anything runs), then the outcome (or the error) is stored there as an assistant turn.

## Assistant usage widget and page (M-25)

- `GET /api/v1/assistant/usage`: admins also get `"requests_today"` and `"requests_month"` (all users' requests in the server's local day and month, rolled-up rows counted by their `requests`). Left out when the usage table can't be read; never sent to members.
- `PUT /api/v1/dashboard/widgets` accepts `widget_type` `assistant_usage` (web dashboard; the client offers it to admins only, the data behind it is admin-only).

## To-dos (M-21)

Each signed-in user's own to-do list (F-27), rows in Forge's `todos` table (migration 024), so every change is saved at once. Fix list 41 (migration 032): the automation owner's list (`automation_owner_username`, only while `automation_repo` is set) is rows there too, kept in step with the automation repo's `state/todos.json` in the background by `TodoSyncService` ([server_config.md](server_config.md) `automation_clone_path`, [hosting-homebox.md](hosting-homebox.md#to-dos-from-forge-homebox)): Forge's changes go in one `todos.py apply` batch (one commit) shortly after they are made, and the repo's list (Personal Automation chat edits, the 8:15 PM rollover) is read back every sync, at least every 2 minutes. Per item, the newest change wins. Changes keep working while GitHub is down and sync when it is back.

**Item** (`id` is always a string, Forge's row id):
```json
{"id": "12", "text": "Call the dentist", "status": "open", "once": false,
 "created_at": "2026-12-08T15:00:00.000Z", "updated_at": "2026-12-08T15:00:00.000Z",
 "done_at": null, "done_count": 0, "stale": false, "source": "forge"}
```
- `status`: `open`, `done`, `dropped`, or `scheduled` for an open item booked on a day (then `scheduled_date`, `start`, `end` are present).
- Done follows `todos.py`: a reusable item (`once` false) stays `open`, `done_count` goes up and `done_at` is set; a `once` item becomes `done`. Drop makes it `dropped`.
- `stale`: open and untouched (since `done_at`, else `created_at`) for 7 days or more.
- Automation owner's items: `source` is `"automation"` and `repo_id` is `todos.py`'s id (`"t12"`) once the item is in the repo. Every route below also accepts that `repo_id` as `:id`. Dates read from the repo (`added`, `last_done`, `closed`) are that day's noon in America/Toronto.

### GET /api/v1/todos?status=&cursor=&limit=
- **Auth:** required. Always the caller's own list.
- `status`: `open` (default; includes booked items), `done` or `dropped`; anything else is 400. `limit` 1 to 100 (default 50). `cursor`: `next_cursor` from the previous page, opaque.
- **Response 200:** newest first.
  `{"items": [Item], "has_more": false, "next_cursor"?: "...", "source": "forge"|"automation", "read_only": false, "stale": false, "fetched_at": null|"2026-12-08T10:00:00Z", "truncated": false, "artifact_url"?: "https://...", "sync"?: {...}}`.
  - Automation owner only: `read_only` while `automation_clone_path` is empty (changes answer 503; the list is still read from GitHub); `stale` when the last sync failed (AC-119); `fetched_at` the last good sync; `sync`: `{"state": "synced"|"pending"|"offline"|"needs_review"|"off", "synced_at": null|"...", "pending": 0, "error": null|"plain message", "review": null|{"sha256", "commit"|null}}` (`pending` = changes saved in Forge and not yet in the repo; `offline` = the last sync failed, `error` says why; `needs_review` = the repo's `scripts/todos.py` is a version this server doesn't trust yet (audit S-01), so nothing is sent until an admin approves it).
- **Response 202 (automation owner, fix list 41):** `{"pending": true, "retry_after_ms": 1000, "state": "importing"}` until the first sync after migration 032 has read the repo's list in; ask again. The SDK's `todosApi.list` does.
- **Errors:** 400 bad `status` or cursor; automation owner only: 502 the repo's list has never been read in and the last try failed.

### POST /api/v1/todos
- **Auth:** required. Body `{"text": "...", "once"?: false}`. `text` is trimmed, 1 to 500 characters, one line (no control characters).
- **Response 201:** the new Item.
- **Errors:** 400 text; automation owner: 409 the same text is already open (as `todos.py`), 503 read-only.

### POST /api/v1/todos/:id/done, POST /api/v1/todos/:id/drop
- **Auth:** required. No body.
- **Response 200:** the changed Item.
- **Errors:** 404 no such item on the caller's list (another user's id answers exactly the same); 409 already done or dropped; 503 (automation owner) read-only.

### POST /api/v1/todos/:id/restore
- **Auth:** required. No body. Fix list 2: puts a dropped item (or a once item that is done) back on the open list with the same id, keeping its done count.
- **Response 200:** as done and drop.
- **Errors:** 404 as above; 409 when the item is already open, or an open item has the same text (nothing written).

### POST /api/v1/todos/:id/schedule, POST /api/v1/todos/:id/unschedule
- **Auth:** required. Schedule body `{date: "YYYY-MM-DD", start: "HH:MM", end: "HH:MM"}` (24 h, end after start); unschedule has no body. Booking again moves the item.
- **Response 200:** the changed Item (`status` `scheduled` with `scheduled_date`, `start`, `end`; back to `open` after unschedule).
- **Errors:** 400 bad date or times, or **"That day has passed"** when `date` is before today in `automation_timezone` (default America/Toronto; E8; today itself is fine). Only this route refuses past days: a past booking read back from the automation repo is kept. 404 as above; 409 the item is closed, or (unschedule) not booked; 503 (automation owner) read-only.

`GET /api/v1/todos?status=dropped` and `?status=done` list the closed items (for the automation owner, the ones `todos.py` still keeps, 30 days).

### GET /api/v1/todos/jobs/:id
- Before fix list 41 the automation owner's changes answered `202 {"job_id", "poll_after_ms"}` and were polled here. Every change is saved at once now, so no job is ever made and this answers **404** for any id. Kept so older clients get a plain answer; the SDK has handled a direct answer since M-21.

The old `GET /api/v1/dashboard/todos` alias was removed in M-32; use `GET /api/v1/todos`.

## API tokens (M-10)

Personal API tokens let a script (Claude on homebox, F-09) call a few routes as their owner without a login. Forge Hub F-08, D-04, D-17, D-20.

**Auth rules for tokens**
- Secret: `forge_pat_` followed by 32 random bytes in URL-safe base64 (53 characters). Only its SHA-256 hex is stored; the secret is returned once, by `POST /api/v1/tokens`, and Forge cannot show it again. Logs carry the token id and its 16-character prefix only.
- Send it as `Authorization: Bearer forge_pat_…`. A bearer value starting with `forge_pat_` is always treated as an API token and never tried as a login JWT.
- Header only: a token in `?token=` is refused (401), and so is a token used to open the WebSocket (`/ws?token=…`, 401).
- Tokens are refused on every route unless the route names a scope (D-17). The routes that do:

  | Route | Scope | With a token |
  |---|---|---|
  | `GET /api/v1/notes` | `notes:read` | |
  | `GET /api/v1/notes/:id` | `notes:read` | |
  | `GET /api/v1/notes/inbox/count` | `notes:read` | |
  | `GET /api/v1/tags` | `notes:read` | |
  | `GET /api/v1/search` | `notes:read` | `type` is forced to `notes`; the answer is `{"notes": [...], "has_more": ..., "next_cursor"?: ...}` with the note filters and cursor above |
  | `POST /api/v1/notes` | `inbox:write` | `state` is forced to `inbox`, `source` to `token:{name}`, `project_id` and any body `source` are ignored; `kind`, `url`, `tags`, `body_md` work as for a login |

- Answers: unknown, revoked or expired token **401**; valid token on a route that names no scope **403** `"API tokens cannot call this route"`; valid token without the route's scope **403** `"API token lacks scope …"`. The request runs as the token's owner (another user's note is 404, as for a login).
- Failed token tries (unknown, revoked, or sent in the query string) are counted per client IP with the same limits as login (`auth_rate_limit_max`, `auth_rate_limit_refill`). Once a client has spent its bucket, every token request from it answers **429** with `Retry-After` until it refills, before any lookup. Successful token requests are not counted.
- `last_used_at` is updated on use, at most once a minute per token.
- Tokens expire (audit A-22, migration 037): `expires_in_days` on create, 1 to 365, default 90. An expired token answers **401** `"API token expired"` and counts as a failed try. Tokens made before migration 037 have `expires_at: null` and don't expire; Settings marks them so they can be replaced.

**Token object** (never contains the secret or its hash):
```json
{"id": 7, "name": "claude", "token_prefix": "forge_pat_Ab12Cd",
 "scopes": ["notes:read", "inbox:write"],
 "created_at": "2026-12-08T15:00:00.000Z", "last_used_at": null, "revoked_at": null,
 "expires_at": "2027-03-08T15:00:00.000Z"}
```

The token routes below take a normal login only: no token can list, create or revoke tokens.

### GET /api/v1/tokens?cursor=&limit=
- **Auth:** login. The caller's own tokens, newest first, revoked ones included.
- `limit` 1 to 100 (default 50); `cursor`: `next_cursor` from the previous page.
- **Response 200:** `{"tokens": [Token], "has_more": false, "next_cursor"?: "7"}`.
- **Errors:** 400 bad cursor.

### POST /api/v1/tokens
- **Auth:** login. Body `{"name": "claude", "scopes": ["notes:read", "inbox:write"], "expires_in_days": 90}` (`expires_in_days` optional, 1 to 365, default 90).
- `name`: trimmed, 1 to 58 characters (it becomes the note source `token:{name}`, which holds 64), unique per user; a revoked token keeps its name. `scopes`: a non-empty list from `notes:read`, `inbox:write`; repeats are dropped.
- **Response 201** (`Cache-Control: no-store`): `{"token": Token, "secret": "forge_pat_…"}`. The only time the secret is shown.
- **Errors:** 400 name, scopes or `expires_in_days`; 409 the caller already has a token with that name.

### DELETE /api/v1/tokens/:id
- **Auth:** login. Revokes the token (sets `revoked_at`); from then on it answers 401 everywhere. Revoking again is a no-op.
- **Response 204.**
- **Errors:** 404 no such token for the caller (another user's id answers the same).

## Assistant skills, fix list 5/6

Nine skills (library_search, open_article, search_notes, set_theme, set_font, widget_data, now_playing, where_is, calculator_open) in the `library`, `appearance` and `dashboard` groups and the existing notes, files, music and numbers groups; shapes in [assistant.md](assistant.md#fix-list-56-skills-library-notes-search-appearance-widgets-storage-map-calculator). New routes: only the storage map above. `widget_data` with `widget: "backup"` fails for members (`status: "failed"`, "Backup status is for admins."). Skill args may now be arrays (`calculator_open.expressions`, 1 to 6 strings).

## Assistant skills, M-26 (F-31, D-63)

No new routes. `POST /api/v1/assistant`, `GET /api/v1/assistant/jobs/:id` and `POST /api/v1/assistant/confirm` stay login only: an API token gets 403 whatever its scopes (AC-187). What changed in the reply shape:

- New skills and `data.kind` values: see [assistant.md](assistant.md#m-26-skills-f-31-d-61-ac-159-to-ac-187).
- `needs_confirmation` replies may carry `data` (e.g. `{"kind": "todo_confirm", "todo": {"id", "text", ...}}`) for the card; `message` keeps only the user's own words.
- Several matches for a Confirm-tier skill: `status: "done"`, no top-level `confirm_token`, `expires_in`, and `data: {"kind": "choices", "action": "todo_done", "total", "choices": [{"label", "todo", "confirm_token"}]}` (at most 5). `POST /api/v1/assistant/confirm` with a choice's token runs that item only; each token is one-time.
- Read-tier choices (`play_music`): `data: {"kind": "choices", "action": "play", "what", "total", "choices": [{"label", "subtitle", "tracks": [...]}]}`; the client plays the tapped queue itself.
- To-do changes answer at once for every user (fix list 41; before it the automation owner's answered `data: {"kind": "todo_job", "job_id", "poll_after_ms"}`, which clients still understand).

## Game demos (fix list 80)

Builds live on disk under `games_path` (no database); see docs/games.md for the layout and the build script. Every route is login JWT only (no API token scope). Slug = the game repo name, `[a-z0-9][a-z0-9_-]{0,63}` (e.g. `arcane_bastion`); commit = 7-40 lowercase hex.

Manifest object: `{slug, title, repo ("owner/name" or null), commit, built_at (ISO UTC or null), size_bytes (or null), save_version (string or null), live (bool)}`.

### GET /api/v1/games (signed in)
`{games: [{slug, title, repo, live: manifest|null, waiting: manifest|null}], next_cursor: null}`. A game shows once it has a live build or one waiting for an admin's OK. Never paged (a handful of games).

### GET /api/v1/games/:slug/manifest (signed in)
The live build's manifest, for the play page's update check. `Cache-Control: no-store`. 404 for an unknown game, no live build, or when `games_path` is empty.

### GET /api/v1/library/frame-origin (signed in)

Where the web Library reader opens a book whose own scripts are turned on (audit S-04):
`{"scripts_origin": "https://<box>:8443"}` when `games_listen_port` and `games_origin` are set
(kiwix-serve must be mapped at `/kiwix` on that origin too, `docs/games.md` step 4b), else
`{"scripts_origin": null}`, and the reader uses a frame with an opaque origin. `Cache-Control: no-store`.
Not served on the games origin.

### POST /api/v1/games/:slug/ticket (signed in)
Audit S-03. **Body:** `{commit, data, built_at}` (`data`: the save name `[a-z0-9-]{1,80}`; `built_at`: the build's ISO time or `""`). **Response 200:** `{url, origin}`: a one-use start link, good for 60 s, on `games_origin` when set (`origin` null and `url` a path otherwise). 400 for a bad body, 404 for a bad slug or no `games_path`, 429 when 1000 links are waiting. (Replaces `POST /api/v1/games/:slug/pass`, removed: a cookie set by Forge's own origin is not the games origin's.)

### GET /games/:slug/start?ticket= (the ticket)
The start page, framed by the play page: uses the ticket up and answers an HTML page with `Set-Cookie: forge_game_pass=<jwt>; HttpOnly; SameSite=Strict; Path=/games/; Max-Age=43200` (plus `Secure` when `X-Forwarded-Proto: https` from a trusted proxy) and `Cache-Control: no-store`. The pass is a JWT with `aud: "games"`, 12 h, user id + role, signed with a key derived from `jwt_secret`: it never works as an access token, an access token never works as a pass, and sign out everywhere ends it (S-09). Its script (`/games/_forge/start.js`, from `frontend_dist_path/games-start.js`) backs the saves up when the build changed, posts `{type: "forge-game-saves", backedUpAs, restored, error}` to the play page and opens `/games/:slug/b/:commit/index.html?data=<data>`. 401 for a missing, used, expired or other game's ticket.

### GET /games/:slug/manifest.json (games pass)
The live build's manifest. `Cache-Control: no-store`. 401 without a valid pass, 404 when there is no live build.

### GET /games/:slug/b/:commit/:file (games pass)
One file of one build, flat (no subfolders, no dotfiles, no symlinks that leave the build folder). Range and ETag/304 as for any Forge file; `Cache-Control: private, max-age=31536000, immutable`, because the URL names the build. Types: `.wasm` application/wasm, `.data` application/octet-stream. 401 without a valid pass, 404 for anything else.

Every `/games/*` response (401s included) gets its own security headers: CSP adds `'wasm-unsafe-eval'` and `frame-ancestors 'self'`, connect-src is `'self'` only, and `X-Frame-Options: SAMEORIGIN`. All other paths keep `frame-ancestors 'none'` and `X-Frame-Options: DENY`.

**Games origin (audit S-03).** With `games_listen_port` and `games_origin` set, `/games/*` is served only on that second listener (the main one answers 404 for it) and the second listener answers 404 for everything else (API, app, WebSocket, downloads). `/games/*` then has `frame-ancestors <allowed_origins>` and no `X-Frame-Options`; Forge's own pages add `frame-src 'self' <games_origin>`. Game code so never runs on the origin that holds the login.

### GET /api/v1/games/:slug/builds (admin)
`{live, waiting, builds: [manifest] (newest first, at most the 3 kept plus live and waiting), last_build: {at, commit, ok, step, log_tail (last 8 KB)}|null, requests: [{id, action, commit|null, at, done_at|null, ok|null, message|null}], next_cursor: null}`. Pending requests (`done_at` null) come first, then the build script's last 10 results. `Cache-Control: no-store`. 403 for members, 404 for an unknown game.

### POST /api/v1/games/:slug/rebuild, POST /api/v1/games/:slug/builds/:commit/make-live, POST /api/v1/games/:slug/rollback (admin)
202 `{request: {id, action, slug, commit|null, requested_by, at}}`. Forge never builds anything: it writes `games_path/requests/<id>.json` (under a `.tmp-` name, then renamed) and the build script's systemd path unit runs it as user forge-build. 409 when the same action is already waiting for that game, or (rollback) when there is no build other than the live one. 404 for an unknown game or (make-live) a commit with no checked build. 500 when the requests folder can't be written.

