# Forge Mobile App — Architecture & Execution Plan

> **Status (2026-04-20):** Execution underway. This remains the living architecture doc; `implementation_plan.md` is the execution plan.
> - Server prereq (Part 2.1–2.2, refresh_token in response body + body fallback in refresh/logout) is **done** — landed in commit `77f59db` with cookie-over-body precedence tests. Verified in `server/src/api/UserController.cpp`.
> - SDK extraction chunks 37–43 are merged: `@forge/sdk` now owns types, API modules, WebSocket client, AuthStore, platform adapters, and core engines (queue/shuffle/reconnection/messageCache/typingTracker). Frontend contexts (Auth, WebSocket, Player, Chat) delegate to the SDK.
> - The `phase0_bootstrap` foundation, REST API, and WebSocket protocol are all shipped and stable, so the plan's assumptions about the server remain accurate.

## Context

Forge is a fully-featured personal web platform (C++20 server, React/TS frontend, PostgreSQL) with 80+ REST endpoints, WebSocket real-time protocol, file management, chat, music player, projects, dashboard, and more. The goal is to build a mobile client — **Android first, then cross-platform** — that is fully functioning with acceptable minor feature losses.

This is a **living design document** that will evolve as we debug the web app and solidify requirements. The technology stack for the mobile app has not been finalized — this document covers the architecture, shared systems, and preparation work regardless of which framework we choose.

---

## Part 1: Honest Code Reusability Audit

Before choosing a technology, we need to know exactly what we have and what's actually portable.

### 1.1 What's Fully Reusable (zero changes)

| Layer | Files | Functions | Notes |
|-------|-------|-----------|-------|
| **Type definitions** | 9 files in `types/` | All types | Clean `Raw*` / frontend separation (e.g., `RawChannel` → `Channel`). No browser deps. |
| **API modules** | 11 files in `api/` | 62 functions | Pure HTTP wrappers. No DOM, no browser APIs. Only depend on `apiClient` methods. |
| **Mappers** | `api/mappers.ts` | 1 | Pure `snake_case` → `camelCase` transforms |
| **Media helpers** | `api/media.ts` | 6 | `isAudioFile()`, `buildTrack()`, URL builders — all pure logic |
| **User utils** | `utils/user.ts` | 1 | `getDisplayName()` — pure function |

### 1.2 What Needs Platform Adaptation

| Item | Browser Dependency | What Needs to Change |
|------|-------------------|---------------------|
| `api/client.ts` — all requests | `fetch()` with relative URLs (`'/api/v1/...'`) | Add `baseUrl` parameter to constructor |
| `api/client.ts` — refresh flow | `credentials: 'include'` (cookies) | Mobile: send `refresh_token` in POST body |
| `api/client.ts` — upload progress | `XMLHttpRequest` | Mobile: platform-specific upload API |
| `api/client.ts` — blob download | `Response.blob()`, `document.createElement('a')` | Mobile: platform file save API |
| `api/files.ts` — upload | `File` object (Web API) | Mobile: file URI + metadata instead |
| `api/users.ts` — avatar upload | `File` object (Web API) | Same as above |
| `context/ChatContext.tsx` | `crypto.randomUUID()` (1 call, line ~196) | Replace with `uuid` npm package |
| `context/WebSocketContext.tsx` | `window.location.protocol` / `window.location.hostname` (lines ~51-54) | Pass WS URL as config/prop |
| `context/PlayerContext.tsx` | `window.addEventListener('keydown', ...)` | Remove (no keyboard on mobile) |
| `context/ThemeContext.tsx` | `window.matchMedia`, `document.documentElement.classList`, `localStorage` | Platform-specific theme API |
| `hooks/useLocalStorage.ts` | `localStorage` directly | Different storage per platform |
| `hooks/useMediaPlayer.ts` | `HTMLAudioElement` entirely | Complete rewrite for mobile audio |
| `hooks/useDropdown.ts` | DOM click-outside detection, `document.addEventListener` | Not needed on mobile (use bottom sheets) |

### 1.3 What's Web-Only (don't port)

| Item | Reason |
|------|--------|
| `WIDGET_REGISTRY` in `types/dashboard.ts` | react-grid-layout metadata, icon component refs |
| `useMediaPlayer` hook | Built entirely on `HTMLAudioElement` |
| `useDropdown` hook | DOM event listeners for click-outside |
| `useLocalStorage` hook | Direct `localStorage` calls |
| Blob download in `FileCard.tsx` | `document.createElement('a')`, `URL.createObjectURL` |
| Keyboard shortcuts in `PlayerContext` | `window.addEventListener('keydown')` |
| `wavesurfer.js` waveform viz | Web Audio API |
| `react-grid-layout` dashboard | Web-only drag-drop grid |
| `@dnd-kit/*` drag-drop | Mouse-oriented, has React Native alternatives |
| `react-markdown` + `rehype-sanitize` | DOM-adjacent `hast` types — mobile needs `react-native-markdown-display` |

### 1.4 Realistic Reusability Summary

| Category | Reusable | Needs Adapter | Web-Only |
|----------|----------|---------------|----------|
| Types (9 files) | 95% | — | 5% (`WIDGET_REGISTRY`) |
| API modules (12 files, 62 fn) | 90% | 10% (file uploads) | — |
| API client (1 file) | 50% | 50% (URLs, auth, XHR, blob) | — |
| Context logic | 40% | 30% | 30% |
| Hooks | 20% | 10% | 70% |
| Components/Pages | — | — | 100% |

**Honest total for non-UI TypeScript: ~60% reusable as-is, ~20% with small refactors, ~20% must be rewritten per platform.** This is still strong — the types and API layer are the most valuable parts, and they're nearly 100% clean.

---

## Part 2: Server Changes Required

Only **2 small edits** to one file are needed. No CORS changes (native HTTP clients bypass CORS). No client-type detection (server treats all clients identically). No CSRF tokens exist (JSON API only). The only cookie in the system is `refresh_token`.

### 2.1 Include Refresh Token in Response Body

**File:** `server/src/api/UserController.cpp`, `respondWithTokens()` (line ~89)

**Current:** The refresh token is only delivered via `Set-Cookie: HttpOnly; Secure; SameSite=Strict`. Mobile apps cannot read HttpOnly cookies.

**Change:** Add one line:
```cpp
responseBody["refresh_token"] = authResult.refreshToken;
```

Web continues using cookies (more secure). Mobile reads the body field and stores in secure device storage. Both work simultaneously.

### 2.2 Accept Refresh Token from Request Body

**File:** `server/src/api/UserController.cpp`, `refresh()` (line ~149) and `logout()` (line ~176)

**Current:** Reads token exclusively from `Cookie` header.

**Change:** Try body first, fall back to cookie:
```cpp
std::string refreshToken;
if (ctx.parsedBody && ctx.parsedBody->contains("refresh_token")) {
    refreshToken = (*ctx.parsedBody)["refresh_token"].get<std::string>();
}
if (refreshToken.empty()) {
    refreshToken = CookieUtil::extractCookie(ctx.request.getHeader("cookie"), "refresh_token");
}
```

Same pattern for both `refresh()` and `logout()`.

**Estimated effort:** 30 minutes including testing.

### 2.3 Push Notification Support (Phase 2 — not a blocker)

**New migration:** `003_device_tokens.sql`
```sql
CREATE TABLE IF NOT EXISTS device_tokens (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    platform VARCHAR(16) NOT NULL,  -- 'android', 'ios', 'expo'
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, token)
);
```

**New endpoints:**
- `POST /api/v1/devices` — Register push token (auth required)
- `DELETE /api/v1/devices` — Unregister on logout

**New service:** `PushService` — calls Expo Push API for offline users. Wire into `NotificationService::notifyChannelMessage` — if user has no WS connections, push instead.

---

## Part 3: Shared Systems Architecture

Regardless of which mobile framework we choose, certain business logic should be extracted from the web frontend into platform-agnostic modules. This improves the web app on its own AND makes any mobile client easier to build.

### 3.1 Approach: Prove First, Abstract Second

**Do NOT** build adapter interfaces upfront. Instead:

1. **First**: Make the 2 server changes (30 min)
2. **Second**: Scaffold the mobile app and prove auth + WS works using copy-pasted types/API modules. Don't refactor anything yet.
3. **Third**: Once mobile works end-to-end, extract the shared modules you actually needed — not the ones you predicted.
4. **Fourth**: Replace copied code with shared imports.

This avoids premature abstraction. The browser-specific touchpoints are small and isolated:

| Dependency | Occurrences | Simple Fix |
|---|---|---|
| `crypto.randomUUID()` | 1 call in ChatContext | Replace with `uuid` npm package (works everywhere) |
| `window.location` | 2 lines in WebSocketContext | Pass `wsUrl` as config/prop |
| `localStorage` | 1 hook | Swap hook implementation per platform |
| Relative fetch URLs | Throughout `client.ts` | Add `baseUrl` param to ApiClient constructor |
| `XMLHttpRequest` | 1 method | Platform-specific upload function |

No need for `IHttpClient`, `IWebSocketAdapter`, `IFileAdapter`, or `IIdGenerator` interfaces — each would have exactly one implementation per platform. Just swap the concrete implementation.

### 3.2 What to Extract from the Web Codebase

These extractions improve the web app independently and happen to make sharing easier:

**Priority 1 — Pure utility functions stuck in component files:**

| Function | Current Location | Extract To |
|----------|-----------------|------------|
| `formatTime(seconds)` | `PlayerBar.tsx:6-11` | `utils/formatters.ts` |
| `formatBytes(bytes)` | `FileCard.tsx:13-19` | `utils/formatters.ts` |
| `formatTimeAgo(iso)` | scattered (4+ files) | `utils/formatters.ts` wrapping `date-fns` |
| Avatar initial logic | `MessageList.tsx:30`, `SearchPage.tsx:179` | `utils/avatarHelpers.ts` |
| `canEditMessage()` / `canDeleteMessage()` | `MessageList.tsx:78-79` | `utils/permissions.ts` |
| Blob download trigger | `FileCard.tsx:38-53` | `utils/download.ts` (web-only, not shared) |

**Priority 2 — Business logic in contexts that should be pure classes/functions:**

| Logic | Current Location | Extract To |
|-------|-----------------|------------|
| Message cache (per-channel Map) | `ChatContext.tsx` (useRef) | `core/messageCache.ts` — class with `append`, `prepend`, `resolveOptimistic`, `update`, `remove` |
| Typing tracker | `ChatContext.tsx` (inline) | `core/typingTracker.ts` — class with `add`, `cleanup`, `getActive` |
| Queue navigation (next/prev + repeat) | `PlayerContext.tsx` (~30 lines) | `core/queueEngine.ts` — pure functions |
| Fisher-Yates shuffle | `PlayerContext.tsx` (shuffleArray) | `core/shuffleEngine.ts` — pure function |
| WS reconnection backoff | `WebSocketContext.tsx` (inline) | `core/reconnection.ts` — pure function |
| WS message type constants | Magic strings throughout | `core/wsMessageTypes.ts` — const enum |

**Priority 3 — Nice to have:**
- Folder sorting in `FileBrowser.tsx` → `utils/fileHelpers.ts`
- Pagination cursor logic → reusable hook

### 3.3 Code Sharing Strategy

**Recommended: npm/yarn workspace** in the same repo.

```
forge/
├── packages/
│   └── shared/                    # Types, API modules, core logic
│       ├── types/
│       ├── api/
│       ├── core/
│       ├── utils/
│       ├── package.json
│       └── tsconfig.json
├── frontend/                      # Web app (React + Vite)
│   ├── src/
│   │   ├── context/              # Web-specific contexts
│   │   ├── hooks/                # Web-specific hooks
│   │   ├── components/
│   │   └── pages/
│   └── package.json              # depends on @forge/shared
├── mobile/                        # Mobile app
│   ├── src/
│   │   ├── context/              # Mobile-specific contexts
│   │   ├── hooks/                # Mobile-specific hooks
│   │   ├── screens/
│   │   └── components/
│   └── package.json              # depends on @forge/shared
└── server/                        # C++ server (unchanged)
```

**Why not copy+sync**: rsync breaks when someone edits the mobile copy and forgets to backport, or when imports diverge between bundlers. A workspace means one source of truth with zero sync scripts.

**Why not separate repos**: This is a single-dev project. A monorepo with workspaces is simpler than managing git submodules or publishing npm packages.

**Fallback if workspace is too complex for chosen framework**: Copy with a CI check that diffs the directories and fails if they diverge.

---

## Part 4: Mobile App Architecture

### 4.1 Navigation

```
┌────────────────────────────────────────┐
│            Header Bar                  │
│  (screen title, back button, actions)  │
├────────────────────────────────────────┤
│                                        │
│          Screen Content                │
│          (scrollable)                  │
│                                        │
├────────────────────────────────────────┤
│       Mini Player (if playing)         │
│  [cover] Title - Artist  [>] [>>]     │
├────────────────────────────────────────┤
│  Home │ Files │ Chat │ Music │ More    │
└────────────────────────────────────────┘
```

**Tab stacks:**

| Tab | Stack Screens |
|-----|---------------|
| **Home** | ActivityFeed |
| **Files** | FolderBrowser → FileDetail → ShareSheet → VersionHistory |
| **Chat** | ChannelList → MessageThread → ChannelInfo → MemberList |
| **Music** | PlaylistList → PlaylistDetail → NowPlaying (modal) |
| **More** | MenuList → ProjectsList → ProjectDetail, Profile → EditProfile, Settings, Search |

**Modals (overlay any tab):**
- Upload progress sheet
- Create channel dialog
- Create playlist dialog
- Full-screen now playing

### 4.2 Context Providers (Mobile)

```
<AppProviders>
  <AuthProvider>                        // Token management via secure storage
    <WebSocketProvider>                 // AppState-aware lifecycle
      <NotificationProvider>            // Push + WS notifications
        <PresenceProvider>              // Online user tracking
          <PlayerProvider>              // Platform audio engine
            <NavigationContainer>
              <BottomTabs />
            </NavigationContainer>
            <MiniPlayer />
          </PlayerProvider>
        </PresenceProvider>
      </NotificationProvider>
    </WebSocketProvider>
  </AuthProvider>
</AppProviders>
```

### 4.3 WebSocket Lifecycle (Mobile-Specific)

The mobile WS connection must respect Android/iOS app lifecycle:

```typescript
const appState = useRef(AppState.currentState);
const backgroundTimer = useRef<ReturnType<typeof setTimeout>>();

AppState.addEventListener('change', (nextState) => {
  if (nextState === 'background') {
    // Grace period: keep alive for 30s (quick app switch)
    backgroundTimer.current = setTimeout(() => ws.close(), 30_000);
  } else if (nextState === 'active') {
    clearTimeout(backgroundTimer.current);
    if (!wsConnected) reconnect();
  }
});
```

**On reconnect:** Fetch latest messages via REST for active channel (same pattern as web channel switch). No special "missed messages" endpoint needed.

### 4.4 Audio Player (Complete Rewrite)

The web player uses `HTMLAudioElement` + `requestAnimationFrame` for crossfade. Mobile needs a completely different audio engine — the specific library depends on chosen framework.

**What's reused from shared core:**
- `queueEngine.ts` — next/prev logic with repeat modes
- `shuffleEngine.ts` — Fisher-Yates algorithm
- `buildTrack()` from `api/media.ts`

**What's new for mobile:**
- Background playback service (runs when app is backgrounded)
- Lock screen controls (play/pause/skip)
- Notification media widget
- Audio focus management (pause when phone rings)
- Streaming URL construction: `${BASE_URL}/api/v1/media/${fileId}/stream?token=${jwt}`

### 4.5 Chunked Upload (Mobile)

The server protocol is identical. Only the chunk-reading mechanism differs per platform:

```
Web:    file.slice(offset, offset + CHUNK_SIZE)
Mobile: read bytes from file URI at offset with length
```

The init/status/complete endpoints and progress tracking logic are shared.

### 4.6 Interaction Pattern Changes

| Web Pattern | Mobile Equivalent |
|-------------|-------------------|
| Sidebar navigation | Bottom tab bar |
| Split-panel (list + detail) | Push navigation (list → detail screen) |
| Right-click context menu | Long-press action sheet |
| Hover states | N/A (remove) |
| Drag-and-drop reorder | Long-press + drag |
| Dropdown menus | Bottom sheet |
| Modal dialogs | Full-screen modals or bottom sheets |
| Infinite scroll (IntersectionObserver) | FlatList onEndReached |
| File drag-drop upload | Document picker + share intent |
| Toast notifications | In-app banner + OS push notifications |
| Keyboard shortcuts | N/A |
| Breadcrumb navigation | Header back button + folder name |

---

## Part 5: Offline & Error Handling

### 5.1 Connectivity States

The app must handle three states: **online**, **degraded** (WS down, REST works), **offline** (no network).

| State | Visual | Behavior |
|-------|--------|----------|
| **Online** | No indicator | Normal operation |
| **Degraded** | Yellow banner: "Reconnecting..." | REST works, real-time updates paused. WS auto-reconnects with backoff. |
| **Offline** | Red banner: "No connection" | Read cached data, queue mutations |

### 5.2 Per-Feature Offline Behavior

| Feature | Offline Behavior |
|---------|-----------------|
| **Chat — send message** | Queue locally with `isPending` flag. Send on reconnect. Show pending indicator. If send fails after reconnect, show retry/discard option. |
| **Chat — receive messages** | On WS reconnect, fetch latest messages via REST for active channel. No special "catch-up" endpoint needed — same as channel switch. |
| **File upload — mid-transfer** | Chunked upload supports resume. On reconnect, call status endpoint to get `received_chunks`, resume from missing chunks. |
| **File browse** | Show last-fetched folder contents from in-memory cache. Pull-to-refresh when back online. |
| **Audio playback** | If track was buffered, continues playing. If streaming fails mid-track, pause and show error. Queue/playlist state preserved locally. |
| **Notifications** | Show cached notification list. Badge count may be stale — refresh on reconnect via `notification:count` WS message. |
| **Login/Signup** | Show "No connection" error. No offline login (tokens may be expired). |

### 5.3 Error Handling Patterns

| Error | Response |
|-------|----------|
| **401 Unauthorized** | Auto-refresh token. If refresh fails, redirect to login. |
| **429 Too Many Requests** | Read `Retry-After` header, back off, retry automatically. Show subtle indicator if user-initiated. |
| **5xx Server Error** | Show toast "Server error, try again." Retry button on actions. |
| **Network Error** | Transition to degraded/offline state. Auto-retry on reconnect. |
| **WS disconnect** | Exponential backoff reconnect (max 30s). Show "Reconnecting..." banner after 3s. |
| **Upload failure** | Resume chunked upload if possible. Otherwise show "Upload failed" with retry. |

---

## Part 6: Security Considerations

### 6.1 Token Storage

| Token | Web | Mobile |
|-------|-----|--------|
| **Access token** (15min) | In-memory (`apiClient` field) | In-memory (same) |
| **Refresh token** (7 days) | HttpOnly secure cookie | Device secure storage (Android Keystore / iOS Keychain) |

Mobile secure storage is encrypted at rest and requires device unlock to access. This is equivalent security to HttpOnly cookies.

### 6.2 Token-in-URL Risk

Media streaming (`/api/v1/media/:id/stream?token=<jwt>`) and WebSocket (`/ws?token=<jwt>`) pass the JWT in the URL. This means:
- Token appears in server access logs
- Token may be cached in system URL caches on mobile

**Mitigation (acceptable for now):**
- Access tokens expire in 15 minutes — exposure window is small
- Server logs are on our own machine (self-hosted)
- The alternative (custom headers on media streams) is complex and not supported by most audio players

**Future improvement:** Add a short-lived streaming token endpoint (`POST /api/v1/media/:id/stream-token` → 60-second single-use token). Not needed for MVP.

### 6.3 Biometric Unlock

**What it protects:** Decrypting the refresh token from secure storage after the app has been closed.

**How it works:**
- `expo-secure-store` with `WHEN_UNLOCKED_THIS_DEVICE_ONLY` — OS requires device unlock (PIN/biometric) to read
- Optional: `requireAuthentication: true` flag — forces biometric prompt on every read
- Without biometric: token is accessible whenever device is unlocked (standard mobile app behavior)

**Recommendation:** Don't implement for MVP. Default secure storage behavior is sufficient. Add biometric as an opt-in setting later.

### 6.4 Other Considerations

- **Certificate pinning**: Useful for production but breaks self-hosted instances with custom certs. Skip for MVP, add as opt-in.
- **Root/jailbreak detection**: Not worth the complexity for a personal platform. Log a warning at most.
- **ProGuard/R8**: Enable for release builds to obfuscate and shrink the Android APK.

---

## Part 7: Caching Strategy

### 7.1 MVP: In-Memory Only (Matching Web)

For the first release, cache data the same way the web app does — in React state, lost when the app is killed:

| Data | Cache Location | Lifetime |
|------|---------------|----------|
| Messages per channel | Context state (Map by channelId) | Until app is killed |
| Channel list | Context state | Until app is killed |
| Folder contents | Component state | Until navigating away |
| Playlist list | Component state | Until navigating away |
| Notifications | Context state | Until app is killed |
| Auth tokens | Secure storage | Persists across restarts |
| Player prefs (volume, shuffle, repeat) | Async storage | Persists across restarts |
| Theme preference | Async storage | Persists across restarts |

### 7.2 Future: Persistent Cache (v2)

For a polished experience where the app feels instant:

| Data | Storage | Benefit |
|------|---------|---------|
| Recent messages (last 50 per channel) | SQLite or MMKV | Instant chat load, offline reading |
| Channel list + unread counts | MMKV | Instant sidebar, no loading spinner |
| File/folder metadata | SQLite | Offline file browsing |
| Cover art / avatars | Disk cache (expo-image) | No re-download on every view |
| Media metadata | MMKV | Instant track info display |

**Image caching note:** URLs include auth tokens (`?token=<jwt>`). Cache key must be the resource ID (e.g., `cover_${fileId}`), not the full URL, to avoid leaking tokens to disk.

---

## Part 8: Testing Strategy

### 8.1 Shared Core (Unit Tests)

Test the extracted business logic with the same test runner the web project uses (likely Vitest):

| Module | Test Focus |
|--------|-----------|
| `core/messageCache.ts` | Append, prepend, resolve optimistic, update, remove, pagination |
| `core/typingTracker.ts` | Add, expiry cleanup, get active |
| `core/queueEngine.ts` | Next/prev with all repeat modes, empty queue, single-item queue |
| `core/shuffleEngine.ts` | Output length, no duplicates, start index handling |
| `core/reconnection.ts` | Backoff formula, max delay cap, jitter range |
| `utils/formatters.ts` | Edge cases: 0 bytes, negative time, missing dates |
| `utils/permissions.ts` | Own message, other's message, admin, pending message |

### 8.2 API Integration Tests

Test that the mobile API client talks correctly to the real server:

- Login → receive tokens in body → refresh with body token → verify new access token
- Upload file → verify it appears in file list
- Create channel → send message → verify in message list
- Register push token → verify in database

Run against the dev server (`./scripts/dev.sh`). These tests catch serialization mismatches and auth flow issues.

### 8.3 Mobile UI Tests

| Level | Tool Options | What to Test |
|-------|-------------|-------------|
| Component snapshots | Testing Library / Jest | Render key screens, verify no crashes |
| E2E flows | Detox (RN) / Maestro (cross-platform) | Login → browse files → play audio → send chat message |
| Manual testing matrix | Physical devices | Test on 2-3 Android versions, different screen sizes |

### 8.4 Cross-Platform Parity Check

After both web and mobile share the same types/API modules:
- Run the same API call sequence on both platforms
- Verify identical request payloads (diff the network logs)
- Verify identical state after the same operations

---

## Part 9: Build & Distribution

### 9.1 Development Builds

| Concern | Approach |
|---------|----------|
| Local dev | Expo Dev Client on physical device or emulator |
| Server connection | Device must reach server (use LAN IP or tunnel) |
| Hot reload | Supported by default in Expo/RN dev mode |
| Debugging | Flipper or React Native Debugger |

### 9.2 Release Builds (Android)

| Step | Details |
|------|---------|
| **Signing key** | Generate Android keystore (`keytool`), store securely (NOT in repo) |
| **Build format** | AAB for Play Store, APK for sideloading |
| **Build tool** | EAS Build (Expo cloud) or local Android Studio (`./gradlew assembleRelease`) |
| **ProGuard/R8** | Enable for release to obfuscate + shrink (default in RN release builds) |
| **Version management** | `versionCode` (integer, must increment) + `versionName` (semver display) |

### 9.3 Distribution Options

| Channel | Use Case |
|---------|----------|
| **APK sideload** | Personal use, share directly. Simplest path. |
| **Google Play Internal Testing** | Share with up to 100 testers. Requires dev account ($25 one-time). |
| **Google Play Production** | Public release. Requires review, privacy policy, content rating. |
| **EAS Updates (OTA)** | Push JS-only updates without Play Store review. Instant deploy. |

### 9.4 CI/CD

| Trigger | Action |
|---------|--------|
| Push to `mobile/` | Run shared core unit tests + TypeScript check |
| PR merge | Build debug APK, run E2E smoke test |
| Git tag `mobile-v*` | Build release AAB, upload to Play Store Internal Testing |

---

## Part 10: Feature Phases

### MVP Definition (Minimum Shippable App)

**Auth + Files (read-only) + Chat + Notifications.** This is the minimum that's useful as a companion to the web app:

- Login/signup with invite code
- Browse folders and files (list view)
- Download/view files
- Chat: channel list, send/receive messages, typing indicators
- Real-time notifications (WS + push)
- Profile view

**No upload, no music player, no projects** in MVP. Those are v2.

### Phase 0 — Foundation (Week 1-2)

**Server (day 1):**
- Add `refresh_token` to response body in `respondWithTokens()`
- Add body fallback in `refresh()` and `logout()`
- Test with curl

**Mobile:**
- Project scaffold (chosen framework + TypeScript strict mode)
- Copy `types/` and `api/` from web frontend
- Add `baseUrl` configuration to API client
- Replace `crypto.randomUUID()` with `uuid` package
- Auth flow: LoginScreen, SignupScreen
- Token storage in secure device storage
- Auto-refresh on 401
- WebSocket connection with app lifecycle management (background/foreground)
- Navigation shell: 5 bottom tabs with empty screens
- Connection state indicator (online/reconnecting/offline)

### Phase 1 — MVP Features (Week 3-5)

**Chat:**
- ChannelListScreen with unread badges
- MessageThreadScreen with message list, input, send
- Real-time: `chat:message`, `chat:typing`, `chat:ack` via WS
- Typing indicator bar
- Presence dots on channel members
- Create channel bottom sheet
- Mark channel read

**Files (read-only):**
- FolderBrowserScreen with pull-to-refresh
- File metadata detail screen
- Download file / open with system viewer
- Shared folders section

**Notifications:**
- Register push token with server
- WS `notification:new` + `notification:count` subscriptions
- Notification list screen
- Badge count on Chat tab

**Profile:**
- View own profile
- View other users' profiles

### Phase 2 — Files + Media (Week 6-8)

**File management:**
- Upload via document picker (single file, multipart)
- Chunked upload for large files with progress bar and resume
- Create/rename/delete folders
- Move files between folders
- Share link generation
- Version history

**Music player:**
- Audio engine setup (platform-specific)
- Mini player bar (persistent above tabs)
- Now playing modal (full-screen, cover art)
- Playlists: list, detail, create, add/remove tracks
- Queue: view, reorder (long-press drag)
- Shuffle / repeat (reuse core engines)
- Background playback with lock screen controls
- Audio focus (pause on phone call)

**Search:**
- Search screen (in More tab)
- Results grouped by type

### Phase 3 — Polish & Release (Week 9-12)

**Features:**
- Projects: list, detail, markdown README, tags
- Profile editing, avatar upload, password change
- Settings: theme, notification prefs, server URL config
- Deep linking: `forge://chat/:channelId`, `forge://files/:fileId`
- Share intent: receive files from other apps → upload
- Activity feed (Home tab)

**Release prep:**
- Performance profiling (list scroll perf, image caching)
- Splash screen + app icon
- Android release build, signing
- Test on 2-3 physical devices
- Distribution (APK sideload or Play Store)

---

## Part 11: Acceptable Feature Losses

| Web Feature | Mobile Status | Reason |
|-------------|---------------|--------|
| Dashboard widget grid | Omit | react-grid-layout is web-only, drag-drop desktop UX |
| RSS/Weather/Calendar widgets | Omit | Low mobile value, can revisit later |
| System stats widget | Omit | Admin-oriented |
| Admin panel | Omit | Admin should use web |
| Waveform visualization | Omit | wavesurfer.js / Web Audio API, no mobile equivalent |
| Crossfade between tracks | Omit | Complex dual-audio, low priority |
| Keyboard shortcuts | N/A | No hardware keyboard |
| File grid view | Replace | List-only (more natural on mobile) |
| File drag-and-drop upload | Replace | Document picker + share intent |
| Playlist drag reorder | Replace | Long-press drag |
| Split-panel layouts | Replace | Push navigation (list → detail) |
| Dropdown menus | Replace | Bottom sheets |
| Toast notifications | Enhance | OS-level push notifications |

---

## Part 12: Mobile-Specific Enhancements

- **Push notifications** — OS-level alerts for chat messages, file shares when backgrounded
- **Share intent receiver** — accept files from other apps → upload to Forge
- **Background audio** — lock screen controls, notification media widget, audio focus
- **Pull-to-refresh** — native gesture on all list screens
- **Haptic feedback** — on message send, track change, upload complete
- **Image caching** — disk cache for avatars/covers, keyed by resource ID (not URL)
- **Server URL configuration** — settings screen for self-hosted instances
- **Deep links** — `forge://chat/:channelId`, `forge://files/:fileId`, `forge://shared/:token`
- **Biometric unlock** — opt-in fingerprint/face to access app (v2, not MVP)

---

## Part 13: Complete API Surface Reference

### Authentication (4 endpoints)
| Method | Path | Auth | Mobile Notes |
|--------|------|------|------|
| POST | `/api/v1/auth/signup` | No | Invite code required. Returns `refresh_token` in body (after server change). |
| POST | `/api/v1/auth/login` | No | Returns `refresh_token` in body (after server change). |
| POST | `/api/v1/auth/refresh` | No | Send `refresh_token` in body (after server change). |
| POST | `/api/v1/auth/logout` | Yes | Send `refresh_token` in body. |

### Users (12 endpoints)
| Method | Path | Auth | Mobile Notes |
|--------|------|------|------|
| GET | `/api/v1/users/me` | Yes | |
| PUT | `/api/v1/users/me` | Yes | |
| PUT | `/api/v1/users/me/password` | Yes | |
| POST | `/api/v1/users/me/avatar` | Yes | Use image picker |
| GET | `/api/v1/users/search` | Yes | |
| GET | `/api/v1/users/:id` | No | |
| GET | `/api/v1/public/users/:username` | No | |
| GET | `/api/v1/public/users/:username/projects` | No | |
| GET | `/storage/avatars/:filename` | No | Cache by filename |
| GET | `/api/v1/admin/users` | Admin | Skip on mobile |
| PUT | `/api/v1/admin/users/:id` | Admin | Skip on mobile |
| DELETE | `/api/v1/admin/users/:id` | Admin | Skip on mobile |

### Files (10 endpoints + 4 chunked)
| Method | Path | Auth | Mobile Notes |
|--------|------|------|------|
| POST | `/api/v1/files/upload` | Yes | Small files via multipart |
| GET | `/api/v1/files` | Yes | Cursor pagination |
| GET | `/api/v1/files/:id` | Yes | |
| GET | `/api/v1/files/:id/download` | Yes | Range requests for resume |
| DELETE | `/api/v1/files/:id` | Yes | Swipe-to-delete |
| PATCH | `/api/v1/files/:id` | Yes | Move file |
| POST | `/api/v1/files/:id/share` | Yes | Share sheet integration |
| GET | `/api/v1/files/shared/:token` | No | Deep link target |
| GET | `/api/v1/files/:id/versions` | Yes | |
| POST | `/api/v1/files/:id/restore` | Yes | |
| POST | `/api/v1/files/upload/init` | Yes | Chunked: init |
| POST | `/api/v1/files/upload/:id/chunk` | Yes | Chunked: binary body |
| GET | `/api/v1/files/upload/:id/status` | Yes | Chunked: progress / resume |
| POST | `/api/v1/files/upload/:id/complete` | Yes | Chunked: finalize |

### Folders (9 endpoints)
| Method | Path | Auth |
|--------|------|------|
| POST | `/api/v1/folders` | Yes |
| GET | `/api/v1/folders` | Yes |
| GET | `/api/v1/folders/:id` | Yes |
| PUT | `/api/v1/folders/:id` | Yes |
| DELETE | `/api/v1/folders/:id` | Yes |
| POST | `/api/v1/folders/:id/share` | Yes |
| PUT | `/api/v1/folders/:id/permissions` | Yes |
| DELETE | `/api/v1/folders/:id/share/:user_id` | Yes |
| GET | `/api/v1/folders/:id/shares` | Yes |

### Media (3 endpoints)
| Method | Path | Auth | Mobile Notes |
|--------|------|------|------|
| GET | `/api/v1/media/:id/stream` | Yes | Token in query param for audio player |
| GET | `/api/v1/media/:id/metadata` | Yes | Cache locally |
| GET | `/api/v1/media/:id/cover` | Yes | Cache by file ID |

### Playlists (7 endpoints)
| Method | Path | Auth |
|--------|------|------|
| GET | `/api/v1/playlists` | Yes |
| POST | `/api/v1/playlists` | Yes |
| GET | `/api/v1/playlists/:id` | Yes |
| PUT | `/api/v1/playlists/:id` | Yes |
| DELETE | `/api/v1/playlists/:id` | Yes |
| POST | `/api/v1/playlists/:id/tracks` | Yes |
| DELETE | `/api/v1/playlists/:id/tracks/:file_id` | Yes |

### Chat (16 endpoints)
| Method | Path | Auth |
|--------|------|------|
| POST | `/api/v1/chat/channels` | Yes |
| GET | `/api/v1/chat/channels` | Yes |
| GET | `/api/v1/chat/channels/discover` | Yes |
| GET | `/api/v1/chat/channels/:id` | Yes |
| PUT | `/api/v1/chat/channels/:id` | Yes |
| DELETE | `/api/v1/chat/channels/:id` | Yes |
| GET | `/api/v1/chat/channels/:id/messages` | Yes |
| POST | `/api/v1/chat/channels/:id/messages` | Yes |
| PUT | `/api/v1/chat/channels/:id/messages/:msgId` | Yes |
| DELETE | `/api/v1/chat/channels/:id/messages/:msgId` | Yes |
| POST | `/api/v1/chat/channels/:id/join` | Yes |
| POST | `/api/v1/chat/channels/:id/leave` | Yes |
| GET | `/api/v1/chat/channels/:id/members` | Yes |
| POST | `/api/v1/chat/channels/:id/members` | Yes |
| DELETE | `/api/v1/chat/channels/:id/members/:userId` | Yes |
| POST | `/api/v1/chat/channels/:id/read` | Yes |

### Notifications (6 endpoints)
| Method | Path | Auth |
|--------|------|------|
| GET | `/api/v1/notifications` | Yes |
| GET | `/api/v1/notifications/count` | Yes |
| PUT | `/api/v1/notifications/:id/read` | Yes |
| PUT | `/api/v1/notifications/read-all` | Yes |
| GET | `/api/v1/notifications/preferences` | Yes |
| PUT | `/api/v1/notifications/preferences` | Yes |

### Projects (10 endpoints)
| Method | Path | Auth |
|--------|------|------|
| GET | `/api/v1/projects` | Yes |
| POST | `/api/v1/projects` | Yes |
| GET | `/api/v1/projects/:id` | Yes |
| PUT | `/api/v1/projects/:id` | Yes |
| DELETE | `/api/v1/projects/:id` | Yes |
| PUT | `/api/v1/projects/:id/featured` | Yes |
| GET | `/api/v1/projects/:id/cover` | Yes |
| PUT | `/api/v1/projects/:id/cover` | Yes |
| POST | `/api/v1/projects/:id/files` | Yes |
| DELETE | `/api/v1/projects/:id/files/:file_id` | Yes |

### Other
| Method | Path | Auth | Mobile |
|--------|------|------|--------|
| GET | `/api/v1/projects/:id/readme` | Yes | Markdown renderer |
| GET | `/api/v1/projects/:id/github-stats` | Yes | |
| GET | `/api/v1/activity` | Yes | Home tab |
| GET | `/api/v1/users/:id/activity` | Yes | Profile screen |
| GET | `/api/v1/search` | Yes | Search screen |
| GET | `/api/health` | No | Connection check |
| * | `/api/v1/admin/*` | Admin | Skip on mobile |
| * | `/api/v1/dashboard/widgets,weather,rss,events` | Yes | Skip on mobile |
| * | `/api/v1/invites/*` | Admin | Skip on mobile |

### WebSocket Protocol
**Endpoint:** `ws(s)://host/ws?token=<jwt>`

| Direction | Type | Payload | Mobile Notes |
|-----------|------|---------|------|
| C→S | `chat:send` | `{channelId, content}` | |
| C→S | `chat:typing` | `{channelId}` | Throttle 3s |
| C→S | `chat:read` | `{channelId, messageId}` | |
| C→S | `presence:heartbeat` | `{}` | Pause when backgrounded |
| S→C | `chat:message` | `{channelId, message}` | |
| S→C | `chat:ack` | `{channelId, messageId}` | Resolve optimistic |
| S→C | `chat:typing` | `{channelId, userId, username}` | |
| S→C | `presence:list` | `{users: [...]}` | On connect |
| S→C | `presence:update` | `{userId, username, status}` | |
| S→C | `notification:new` | notification object | Trigger local push if backgrounded |
| S→C | `notification:count` | `{unread_count}` | Update tab badge |
| S→C | `activity:update` | activity object | Update Home tab |
| S→C | `error` | `{message, code}` | Toast/alert |
| Control | PING/PONG | binary | 30s interval, 120s timeout |

---

## Part 14: Verification Plan

### Server Change Verification
1. `curl -X POST localhost:8080/api/v1/auth/login -d '{"username_or_email":"admin","password":"..."}' -H 'Content-Type: application/json'` → response body includes `refresh_token` field
2. `curl -X POST localhost:8080/api/v1/auth/refresh -d '{"refresh_token":"<token from step 1>"}' -H 'Content-Type: application/json'` → new `access_token` + `refresh_token`

### Mobile Milestone Verification
| Milestone | Test |
|-----------|------|
| **Auth works** | Login → token in secure storage → kill app → reopen → auto-refresh → still logged in |
| **WS works** | Connect → receive `presence:list` → send `chat:send` → receive `chat:ack` |
| **Background WS** | Background <30s → foreground → still connected. Background >30s → reconnects automatically. |
| **File browse** | Open Files tab → see folders → tap folder → see files → pull-to-refresh |
| **File download** | Tap file → download → open with system viewer |
| **Chat** | Open channel → see messages → send message → appears on web → receive message from web |
| **Push notification** | Background app → send chat message from web → OS notification appears |
| **Chunked upload** | Upload >5MB file → progress bar → verify file appears on web |
| **Audio playback** | Play track → background app → lock screen controls work → skip → next track plays |
| **Deep link** | Tap `forge://chat/5` → opens app to channel 5 |

---

## Open Decisions

These need to be resolved before starting implementation:

1. **Framework choice** — React Native + Expo, Kotlin (native), Flutter, or something else? (See Part 1 for reusability implications of each)
2. **Workspace vs copy** — Do we set up an npm workspace in the monorepo, or copy shared code with a sync script?
3. **MVP scope** — Is auth + files (read-only) + chat + notifications enough for a first release, or do we need upload/music too?
4. **Distribution** — Sideload APK for personal use, or go through Play Store?
5. **Audio library** — If React Native: react-native-track-player vs expo-av? (track-player has better background support, expo-av is simpler)
