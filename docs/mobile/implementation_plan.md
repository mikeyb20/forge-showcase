# Forge Mobile — Phased Implementation Plan

> **Companion doc:** `app_plan.md` holds the architecture, API surface, and design rationale. This file is the execution plan — ordered phases, concrete deliverables, verification gates.
>
> **Status (2026-04-19):** Pre-implementation. Decisions locked, work not started.
>
> **UPDATE (2026-05-31):** This plan is fully implemented — the mobile app is shipped and the platform is **deployed and live over Tailscale**. One major post-plan change: the **audio engine was migrated from `react-native-track-player` to `expo-audio`** (track-player can't register as a TurboModule under RN 0.81 New Architecture). All `react-native-track-player` references below are **superseded** by `ExpoAudioPlayerAdapter` (`mobile/src/audio/`); the headless `service.ts` is gone (expo-audio drives lock-screen controls natively, seek-only — no next/prev). See `docs/overview.md` and `docs/archive/roadmap-tracks-2-3.md`.
>
> **Verified against codebase 2026-04-28.** Key pre-existing state: (1) Phase 0.1 server auth changes are already landed in `UserController.cpp` — refresh token in body, body-fallback extraction, token rotation all present. (2) Frontend uses Vitest + React 19 + TS 5.9; npm (not pnpm/yarn); `date-fns` already installed, `uuid` is not. (3) `WebSocketManager::isUserOnline(userId)` already exists and is already wired into `NotificationService::isUserOnlineFn_` — Phase 4 push wiring reuses this. (4) Server chunked-upload endpoints (`init`/`chunk`/`status`/`complete`) exist but are *not* consumed by the web frontend, so the SDK's `core/chunkedUpload.ts` is written fresh, not extracted. (5) ~~No admin UI for invites exists~~ — **chunk 48 (commit `78db236`) shipped `AdminInvitesPage.tsx` with QR generator, plus the public `GET /api/v1/invites/validate` endpoint and SDK `invitesApi`.** (6) `frontend/src/utils/wsValidation.ts` exists and moves to the SDK as part of the 0b refactor.

---

## Locked Decisions

| # | Decision | Answer |
|---|----------|--------|
| 1 | Distribution model | Internal SDK built to public-library standards. Upgrade path to third-party embedder SDK preserved but not committed. Single consumer today: the Forge Android app (thin shell). |
| 2 | Mobile framework | React Native + Expo (Dev Client / prebuild workflow — not Expo Go). |
| 3 | MVP scope | Auth + Files (read + upload) + Chat + Notifications + Music. Projects / dashboard / admin deferred to v2. |
| 4 | Push notifications | Provider-agnostic SDK interface. Expo Push provider shipped first; FCM/APNs providers pluggable later. |
| 5 | Server URL | Prod build has hardcoded default; debug reads from env/config; Settings screen allows runtime override. QR-code onboarding path for easy install. HTTP tolerated on private ranges (`10/8`, `192.168/16`, `172.16/12`, `100.64/10` Tailscale) with visible "insecure" warning elsewhere. |
| 6 | Audio engine | `react-native-track-player` (real background audio, lock-screen controls, audio focus). |
| 7 | Monorepo layout | Two shared packages in an npm workspace: `@forge/sdk` (pure TS, no React) + `@forge/sdk-react` (hooks). Consumed by `frontend/` and `mobile/`. |

**Android targets:** `minSdk 26` (Android 8, ~97% device coverage), `targetSdk 34` (Play Store requirement as of 2026).
**iOS:** deferred to Phase 7 — SDK designed platform-agnostic from day one so iOS is app-shell work only.

---

## Tech Stack

| Concern | Choice | Notes |
|---------|--------|-------|
| Language | TypeScript 5+ strict | Shared with web |
| RN runtime | Expo SDK 52+ with Dev Client | Prebuild generates `android/` / `ios/` |
| Navigation | `@react-navigation/native` + bottom-tabs + native-stack | Standard RN nav |
| State | Context + SDK stores (no Redux/Zustand unless a screen needs it) | Matches web |
| Secure storage | `expo-secure-store` | Refresh token, Android Keystore backed |
| Async storage | `@react-native-async-storage/async-storage` | Preferences (volume, theme, shuffle) |
| HTTP | `fetch` (RN native) | Streams + AbortController |
| WebSocket | `WebSocket` global | Same as web; RN polyfill handles binary frames |
| Audio | `react-native-track-player` | Background audio, lock-screen, queue |
| Push | `expo-notifications` | Provider-agnostic registration at SDK layer |
| File picker | `expo-document-picker` | Multipart upload |
| Image picker | `expo-image-picker` | Avatar upload |
| File system | `expo-file-system` | Chunk reading for chunked upload |
| QR onboarding | `expo-camera` (scanner) + `qrcode.react` on web (generator) | First-launch flow |
| Image cache | `expo-image` | Covers, avatars |
| Markdown | `react-native-markdown-display` | Projects/READMEs in v2 |
| Testing (SDK) | Vitest | Shared with web frontend test runner |
| Testing (RN unit) | Jest + React Native Testing Library | Expo default |
| Testing (E2E) | Maestro | YAML flows, less fragile than Detox |
| Build/dist | EAS Build (cloud) or local `./gradlew assembleRelease` | Both supported; EAS for v1 speed |

---

## Repository Layout After Phase 0

```
forge/
├── package.json                    # npm workspace root
├── packages/
│   ├── forge-sdk/                  # @forge/sdk — pure TS, no React, no DOM
│   │   ├── src/
│   │   │   ├── types/              # moved from frontend/src/types
│   │   │   ├── api/                # moved from frontend/src/api
│   │   │   ├── ws/                 # WSClient, reconnection, protocol types
│   │   │   ├── core/               # messageCache, typingTracker, queueEngine, shuffleEngine
│   │   │   ├── adapters/           # HttpAdapter, StorageAdapter, UploadAdapter interfaces
│   │   │   ├── push/               # registerForPush()  — provider-agnostic
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── forge-sdk-react/            # @forge/sdk-react — React hooks layer
│       ├── src/
│       │   ├── AuthProvider.tsx
│       │   ├── WebSocketProvider.tsx
│       │   ├── useChannel.ts
│       │   ├── usePresence.ts
│       │   └── index.ts
│       └── package.json
├── frontend/                        # existing web app, now importing @forge/sdk(-react)
├── mobile/                          # new RN + Expo app
│   ├── app.json
│   ├── eas.json
│   ├── src/
│   │   ├── adapters/               # RN implementations of SDK adapter interfaces
│   │   ├── audio/                  # track-player setup + service
│   │   ├── navigation/
│   │   ├── screens/
│   │   ├── components/
│   │   └── App.tsx
│   └── android/                     # generated by expo prebuild
└── server/                          # unchanged layout; new endpoints + migration added in Phase 0/4
```

---

## Cross-Platform Invariants

These are the rules that make porting safe. Every one of them should fail a code review if violated. Reducing bugs during the Android → iOS → future-surface port comes down to holding this list.

**Identical on all platforms (do not diverge):**

| Concern | Why it stays identical | Enforced by |
|---------|------------------------|-------------|
| Wire formats (JSON field names, types, nullability) | Server is one truth | TypeScript types live in `@forge/sdk/types`, both platforms import — no redefining |
| HTTP paths, query params, headers | Server routing doesn't know the client | `@forge/sdk/api/*` owns every path string; platforms never hand-roll URLs |
| WebSocket message types + payloads | Same server, same protocol | `@forge/sdk/ws` owns the discriminated union of events |
| Optimistic message IDs, typing throttle, reconnect backoff formula | Business rules, not UI | Lives in `core/`; zero platform code |
| Error taxonomy (`NotFound`, `Forbidden`, `BadRequest`, `Conflict`, `Network`, `Auth`) | Consumers expect consistent branches | SDK maps HTTP statuses → typed `SdkError` subclasses once; UIs switch on the class |
| Token lifecycle (refresh near-expiry, retry-on-401 once, logout on refresh failure) | Leaking this into UI guarantees divergence | `AuthStore` owns it; UIs only call `getAccessToken()` |
| Date/time parsing and display (`date-fns`, ISO 8601 in, localized out) | Cross-platform bug magnet | Use `date-fns` everywhere; no `new Date().toLocaleString()` without an explicit locale |

**Must differ per platform (encapsulated in adapters):**

| Concern | Web | Mobile |
|---------|-----|--------|
| Refresh-token persistence | HttpOnly cookie (no SDK involvement) | SecureStore via `StorageAdapter` |
| Upload progress | `XMLHttpRequest` progress events | `expo-file-system.uploadAsync` callback |
| File source for upload | `File` object | URI string |
| Download destination | Blob + anchor click | File system + share sheet |
| Push token acquisition | n/a (v3) | `expo-notifications.getExpoPushTokenAsync` |
| Theme source | `matchMedia` + DOM class | `Appearance` API + React Navigation theme |
| Audio playback | `HTMLAudioElement` | `react-native-track-player` |

**Banned in `@forge/sdk`** (grep gate in CI):

- `from 'react'`, `from 'react-dom'`, `from 'react-native'`, `from 'expo-*'`
- `window.`, `document.`, `navigator.`, `localStorage.`, `sessionStorage.`
- `XMLHttpRequest` (use `fetch` + `UploadAdapter`)
- `Buffer` (Node-only; use `Uint8Array`)
- `process.env.*` (use constructor config)

`@forge/sdk-react` may import React. It still may not import `react-native`, `expo-*`, or touch the DOM — it's React but platform-neutral.

---

## Phase Overview

| Phase | Name | Calendar estimate | MVP? |
|-------|------|---|-----|
| 0 | Foundation: server prereqs + SDK extraction + mobile scaffold | 1.5 weeks | — |
| 1 | Auth, WebSocket lifecycle, navigation shell, onboarding | 1 week | ✓ |
| 2 | Chat | 1 week | ✓ |
| 3 | Files (read + upload, chunked + resume) | 1.5 weeks | ✓ |
| 4 | Notifications (WS + push, provider-agnostic) | 1 week | ✓ |
| 5 | Music (track-player, queue, lock-screen, background) | 2 weeks | ✓ |
| 6 | Polish + Android release build + sideload APK | 1 week | ✓ |
| 7 | iOS app shell (SDK unchanged, new screens only as needed) | 1–2 weeks | post-MVP |
| v2 | Projects, dashboard subset, persistent cache (SQLite/MMKV), biometric unlock, deep linking, share intents, Play Store submission | TBD | — |

Total to sideload-able Android MVP: **~9 weeks** of calendar time (solo, part-time).

---

## Phase 0 — Foundation

**Goal:** Server supports mobile auth, shared packages exist, mobile app builds and runs with a blank screen.

Phase 0 has three independent milestones (0a, 0b, 0c) that can be verified separately. Complete them in order — the workspace refactor (0b) is the highest-risk step since it touches the shipped web app.

### 0.1 (0a) Server changes

**Status:** mostly done already. `server/src/api/UserController.cpp` was updated ahead of this plan and contains everything the mobile app needs. This phase reduces to "verify and test-cover."

| Item | Current state |
|------|---------------|
| `refresh_token` in response body | ✓ done (`respondWithTokens` at line 94) |
| Body extraction in `refresh()` | ✓ done via `extractRefreshToken()` helper at line 156 |
| Body extraction in `logout()` | ✓ done (line 195) |
| Refresh-token rotation | ✓ confirmed — `refresh()` returns `newRefreshToken` (line 186) |
| Resolution order | **Cookie first, body fallback** (not body-first as earlier drafts of this plan said). Functionally identical because each client only sends one, but the SDK must match: mobile never sends the cookie, so body is read. |
| CORS | Unchanged. Native clients bypass CORS. |

Phase 0a deliverables: extend `forge-tests` for (a) login response body includes `refresh_token`, (b) `refresh()` accepts body token, (c) `refresh()` rotates the token, (d) `logout()` accepts body token. Update the baseline count in `CLAUDE.md` after.

### 0.2 (0b) Workspace refactor

This is the highest-risk step in the entire plan. The gate is absolute: **the web frontend must pass all tests and a manual smoke before 0b is marked done.** Any regression means the refactor is incomplete.

**What `@forge/sdk` depends on at runtime:** zero React, zero DOM, zero `window`/`document`, zero `localStorage`, zero `expo-*`. It uses only: `fetch`, `WebSocket`, `URL`, `Promise`, `uuid` (npm), `date-fns` (npm). If you're tempted to import anything else, stop — it goes in an adapter interface or a platform package.

**Steps:**

1. Add `"workspaces": ["packages/*", "frontend", "mobile"]` to the root `package.json`. One lockfile at the root; delete `frontend/package-lock.json`.
2. Create `tsconfig.base.json` at the root: `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `target: ES2022`, `moduleResolution: "bundler"`. Both packages + frontend + mobile extend it.
3. Create `packages/forge-sdk/` with its own `tsconfig.json` extending the base.
4. Move `frontend/src/types/*` → `packages/forge-sdk/src/types/`. Replace frontend imports like `'../types/Channel'` with `'@forge/sdk'`.
5. Move `frontend/src/api/*` → `packages/forge-sdk/src/api/`. Same import rewrite.
6. Extract pure logic out of web contexts (per `app_plan.md §3.2`). Confirmed references against the current codebase:
   - `frontend/src/context/ChatContext.tsx` → `core/messageCache.ts` + `core/typingTracker.ts`. Replace `crypto.randomUUID()` (single call at line 220) with `uuid.v4()`. Add `uuid` to the workspace deps (not currently installed).
   - `frontend/src/context/PlayerContext.tsx` → `core/queueEngine.ts` + `core/shuffleEngine.ts`.
   - `frontend/src/context/WebSocketContext.tsx` → `core/reconnection.ts`. Rewrite to accept `wsUrl` as a prop; today it builds the URL from `window.location` at lines 106-108.
   - `frontend/src/utils/wsValidation.ts` (+ its test) → `packages/forge-sdk/src/ws/validation.ts`. This is the shared WS payload validator — explicitly moved, not duplicated.
7. **Write (not extract) `core/chunkedUpload.ts`.** The web frontend doesn't currently use the server's chunked-upload endpoints — `frontend/src/api/files.ts` is 118 lines of multipart-only upload. The server has `POST /api/v1/files/upload/init`, `POST /api/v1/files/upload/:id/chunk`, `GET /api/v1/files/upload/:id/status`, `POST /api/v1/files/upload/:id/complete` (wired in `server/src/core/AppContext.cpp` line ~292). The SDK implements the client-side state machine against the documented protocol. Bonus: the web frontend can start using it too for large uploads.
8. Define adapter interfaces in `packages/forge-sdk/src/adapters/`. **Keep this list small** — `fetch` and `WebSocket` work identically on both platforms, so they don't need adapters:

   | Interface | Why it exists |
   |-----------|---------------|
   | `StorageAdapter` | `get/set/remove`, plus a `secure: boolean` option on each call. Web: `localStorage` for non-secure, no-op for secure (web uses HttpOnly cookies). Mobile: `AsyncStorage` for non-secure, `SecureStore` for secure. |
   | `UploadAdapter` | `uploadChunk(uploadId, index, sourceRef, offset, length, onProgress)` — owns the HTTP call because web uses `XMLHttpRequest` (progress events) and RN uses `FileSystem.uploadAsync` (file URIs). Takes an opaque `sourceRef` (File on web, URI string on mobile). |
   | `DownloadAdapter` | `downloadToFile(url, filename, onProgress)` → returns local path. Web triggers a blob download; mobile writes to `FileSystem.documentDirectory` then hands off to `Sharing.shareAsync`. |
   | `PushAdapter` | `register(): Promise<{token, provider, platform}>`. Web: throws `UnsupportedPlatformError` (web push is v3+). Mobile: wraps `expo-notifications`. Added in Phase 4 — interface stubbed now. |

   All other platform differences stay out of the SDK.

9. Refactor `ApiClient` constructor: `new ApiClient({ baseUrl, credentialsMode: 'include' | 'omit', storageAdapter, uploadAdapter?, downloadAdapter? })`. Web passes `credentialsMode: 'include'`; mobile passes `'omit'`. Today's `ApiClient` is a singleton with hardcoded relative URLs and `credentials: 'include'` in `doRefresh()` (see `frontend/src/api/client.ts:55`) — the refactor breaks the singleton pattern.
10. **Refresh-token invariant** (read this carefully): the SDK's `AuthStore` never *persists* the refresh token itself — it delegates to `StorageAdapter.set('refresh_token', token, {secure: true})`. On web that's a no-op (cookie handles it). On mobile it writes to SecureStore. The `refresh()` call reads `StorageAdapter.get('refresh_token', {secure: true})`, puts it in the request body if non-empty, and on success overwrites the stored token with whatever the server returned (supports rotation). One code path, two platforms, zero special-casing in consumers.
11. **Access-token-expiry guard (new behavior):** `AuthStore.getAccessToken()` returns a fresh token if expiry is >60s away, otherwise awaits a refresh. Every SDK consumer (`ApiClient`, `WSClient`, `getStreamUrl`) calls this — nobody reads the token directly. Today's web code only refreshes *reactively* on 401 (see `client.ts:78-80`); proactively refreshing is a behavior improvement that prevents mid-operation 401s on slow networks and makes media streaming URLs reliable. Call out in the 0b PR description so the web team is aware.
12. Create `packages/forge-sdk-react/` with `AuthProvider`, `WebSocketProvider`, `useChannel`, `usePresence`. Frontend contexts become thin wrappers over these.
13. Verify web app. Run full Vitest suite. Manual smoke: login, send chat message, upload file, play track, logout.

**SDK testing strategy:** unit tests in `packages/forge-sdk/` mock all four adapters. A separate integration-test package (`packages/forge-sdk/test-integration/`) runs against a real dev server and swaps in real adapters; Vitest runs both suites. The web frontend tests don't duplicate SDK unit tests — they only test what the frontend adds on top.

### 0.3 (0c) Mobile scaffold

1. `cd mobile && npx create-expo-app@latest . --template blank-typescript`
2. Install: `expo-dev-client`, `expo-secure-store`, `@react-native-async-storage/async-storage`, `expo-notifications`, `expo-document-picker`, `expo-image-picker`, `expo-file-system`, `expo-camera`, `expo-image`, `@react-navigation/native`, `@react-navigation/bottom-tabs`, `@react-navigation/native-stack`, `react-native-track-player`, `react-native-safe-area-context`, `react-native-screens`.
3. Add `@forge/sdk` and `@forge/sdk-react` as workspace deps.
4. Implement RN adapters (`mobile/src/adapters/`):
   - `RNStorageAdapter` — routes `{secure: true}` to `expo-secure-store`, everything else to `@react-native-async-storage/async-storage`.
   - `RNUploadAdapter` — uses `expo-file-system.uploadAsync` with `FileSystemUploadType.BINARY_CONTENT` for chunk uploads, reading the file at byte ranges via the `httpMethod` + `headers` options (Content-Range).
   - `RNDownloadAdapter` — uses `expo-file-system.downloadAsync` to `FileSystem.documentDirectory`, then `expo-sharing.shareAsync` to hand off to the system viewer.
   - `RNPushAdapter` — stub in 0c (throws `NotImplemented`), real impl lands in Phase 4.
5. `expo prebuild --platform android` — generates `mobile/android/`.
6. Configure `app.json`: name, slug, scheme (`forge://`), Android package (`app.forge.mobile`), permissions (`INTERNET`, `POST_NOTIFICATIONS`, `READ_MEDIA_*`, `FOREGROUND_SERVICE` for audio, `RECORD_AUDIO` unneeded), `minSdkVersion 26`, `targetSdkVersion 34`.
7. Configure `eas.json` with `development`, `preview` (APK), `production` (AAB) profiles.
8. First run: `eas build --profile development --platform android --local` or `npx expo run:android`. Install dev client on emulator/device.

### Phase 0 Done Criteria

- [ ] Web frontend passes all tests and manual smoke against refactored imports.
- [ ] `forge-tests` passes including new auth-body endpoint cases.
- [ ] `curl` against `/api/v1/auth/login` returns `refresh_token` in body; refresh with body token works; rotated refresh token (if applicable) is reflected in subsequent responses.
- [ ] `mobile/` builds and installs on an Android emulator; launches to a blank screen.
- [ ] `@forge/sdk` exports zero React and zero platform imports (verify with `grep -r "from 'react\\|expo-\\|window\\|document\\|localStorage'" packages/forge-sdk/src` → no hits).
- [ ] Unit tests on `core/messageCache`, `core/queueEngine`, `core/shuffleEngine`, `core/reconnection`, `core/chunkedUpload` all green.

---

## Phase 1 — Auth, WebSocket, Navigation Shell, Onboarding

**Goal:** Can log in from scratch on the phone, WS connects, 5 bottom tabs navigate (empty screens), connection banner reflects reality.

### 1.1 Server setup

- `GET /api/v1/invites/validate?code=...` — **shipped in chunk 48 (commit `78db236`); rate-limited via the auth bucket in commit `f304718`.** Public endpoint, no `authMw`. Returns 404 unknown / 200 `{valid:true,server_name,expires_at}` / 200 `{valid:false,reason:"used"|"expired"}`; 429 `Retry-After` if the auth bucket is exhausted. `server_name` is read from the `server_name` config key (default `"Forge"`). 7 integration tests cover all branches. No further server work needed for Phase 1.1.
- **OnboardingScreen 429 handling:** the QR-scan and manual-URL paths can retry quickly. On 429, surface the message ("Too many attempts, try again in a few seconds") and back off until `Retry-After` elapses (default refill is 1 token/sec, so typical wait is single-digit seconds). Do not auto-retry in a tight loop.

### 1.2 SDK deliverables

- `@forge/sdk/auth`: `AuthStore` — tracks access token in memory, refresh token via `StorageAdapter`, auto-refresh on 401. Works identically web + mobile.
- `@forge/sdk/ws`: `WSClient` — connects with `?token=<jwt>`, heartbeat, exponential-backoff reconnect. Emits typed events.
- `@forge/sdk-react/AuthProvider` — exposes `user`, `login`, `logout`, `signup`, `isAuthenticated`.
- `@forge/sdk-react/WebSocketProvider` — exposes `connectionState`, subscribe API.

### 1.3 Mobile deliverables

| Screen | Notes |
|--------|-------|
| **OnboardingScreen** | First launch only. Two paths: "Scan QR code" (uses `expo-camera`, QR encodes JSON: `{"v":1,"url":"https://...","invite":"abc123"}` — not a URL scheme, which keeps deep-linking a separate Phase-v2 concern) or "Enter server URL manually." Validates URL, hits `/api/health` + `/api/v1/invites/validate`. Stores `baseUrl` in AsyncStorage. |
| **LoginScreen** | Username/email + password. If invite code is present from QR, switches to signup. |
| **SignupScreen** | Requires invite code. |
| **RootLayout** | **Reserve a slot above `BottomTabs` for the future MiniPlayer** (empty View in Phase 1, populated in Phase 5). Do this now so Phase 5 is a component swap, not a navigation refactor. Layout: `<SafeAreaView>{Stack}<MiniPlayerSlot/><BottomTabs/></SafeAreaView>`. |
| **BottomTabs** | 5 tabs: Home, Files, Chat, Music, More. Empty placeholder screens. |
| **ConnectionBanner** | Top-of-screen banner: hidden when online, yellow "Reconnecting…" after 3s, red "No connection" when offline. Reads `WSClient.connectionState`. |

### 1.4 WS lifecycle

- `AppState` listener: on background, start 30s grace timer before closing WS (per `app_plan.md §4.3`). On foreground, cancel timer + reconnect if needed.
- Heartbeat only fires when app is foregrounded.

### 1.5 QR onboarding generator (web)

**Shipped in chunk 48 (commit `78db236`).** `frontend/src/pages/AdminInvitesPage.tsx` is live behind a `RequireAdmin` route gate at `/admin/invites`. It lists, creates (168h default expiry), and deletes invites, rendering a `QRCodeSVG` (from `qrcode.react@^4.2.0`) per invite. SDK additions: `@forge/sdk`'s `invitesApi.{create,list,remove}` plus an `Invite` type — `validate` is intentionally NOT in the SDK because mobile uses raw fetch pre-`configureSdk`.

**QR payload format**: JSON blob `{"v":1,"url":"<window.location.origin>","invite":"<code>"}`. `"v":1` lets us evolve without breaking old mobile builds. Mobile camera scanner parses JSON, validates the schema, then hits `/api/v1/invites/validate` before proceeding.

### Phase 1 Done Criteria

- [ ] Fresh install → scan QR from web admin → LoginScreen prefilled with server URL → sign up → authenticated.
- [ ] Kill app → reopen → auto-refresh works, still logged in.
- [ ] Airplane mode → red banner appears. Re-enable → reconnects → banner hides.
- [ ] Background app 10s → foreground → WS still connected. Background 40s → foreground → reconnects.

---

## Phase 2 — Chat

**Goal:** Fully functional chat: channel list, message thread, send/receive real-time, typing, presence, create channel.

### 2.1 SDK deliverables

- `@forge/sdk/core/messageCache` (already extracted Phase 0) — extended if needed for pagination cursors.
- `@forge/sdk-react/useChannel(channelId)` — returns `{messages, send, markRead, loadOlder, typing}`. Reuses `messageCache` + WS events.
- `@forge/sdk-react/useChannelList()` — returns channel list with unread counts, live-updated from WS.

### 2.2 Mobile screens

| Screen | Notes |
|--------|-------|
| **ChannelListScreen** (Chat tab root) | FlatList, unread badge per channel, pull-to-refresh. |
| **MessageThreadScreen** | Inverted FlatList, typing bar at bottom, compose input, send button. Long-press message → action sheet (edit/delete/copy). |
| **CreateChannelSheet** | Bottom sheet modal. |
| **ChannelInfoScreen** | Members, rename, leave, delete (if admin). |

### 2.3 Optimistic sends

- Generate client message ID with `uuid`, append to cache with `isPending: true`, send via WS, resolve on `chat:ack`. Matches web exactly.

### Phase 2 Done Criteria

- [ ] Send message from phone → appears on web instantly.
- [ ] Send from web → appears on phone instantly.
- [ ] Typing indicator appears on both sides within 500ms.
- [ ] Presence dots update when users connect/disconnect.
- [ ] Kill app mid-compose → reopen → draft is gone (acceptable; save-drafts is v2).

---

## Phase 3 — Files (read + upload)

**Goal:** Browse folders, view file metadata, download, upload via document picker with chunked+resume.

### 3.1 SDK deliverables

- `@forge/sdk/api/files` already extracted Phase 0.
- `@forge/sdk/core/chunkedUpload` already extracted Phase 0. Phase 3 only wires the `UploadAdapter` on mobile — no SDK changes.
- **Retry policy** (applies to both platforms via `chunkedUpload`): a failed chunk retries with exponential backoff (1s, 2s, 4s) up to 3 attempts. On persistent failure, bubble a `ChunkUploadError` with `{uploadId, chunkIndex}` so the UI can offer Resume / Cancel. On `Network` errors specifically, pause until connectivity returns rather than counting against the retry budget.

### 3.2 Mobile screens

| Screen | Notes |
|--------|-------|
| **FolderBrowserScreen** | List folders + files, pull-to-refresh, cursor pagination with `onEndReached`. |
| **FileDetailScreen** | Metadata, download button, share button, delete (if owned). |
| **UploadSheet** | Bottom sheet with progress bar. Supports multi-file pick. |

### 3.3 Upload flow

- Small files (<10MB): `POST /api/v1/files/upload` multipart.
- Large files (≥10MB): chunked via `@forge/sdk/core/chunkedUpload`, 64KB chunks, resume on reconnect.
- Background upload not in scope for Phase 3 — if user backgrounds the app during upload, it pauses and resumes on foreground. (True background upload requires a foreground service; deferred to v2.)

### 3.4 Download flow

- Stream file via `expo-file-system.downloadAsync` to app's document directory.
- Open with system viewer via `expo-sharing.shareAsync` (uses OS "Open with…" picker).

### Phase 3 Done Criteria

- [ ] Upload a 100MB file → progress bar updates → file appears on web. Kill network mid-upload → resumes from last chunk on reconnect.
- [ ] Download a PDF → opens in system PDF viewer.
- [ ] Delete a file → removed on web too (via WS invalidation).

---

## Phase 4 — Notifications + Push

**Goal:** In-app notification list, badge counts, OS-level push when backgrounded.

### 4.1 Server deliverables

The entire push stack lands here — migration, endpoints, service, and wiring. Doing it all in one phase keeps the context together and avoids dead code between phases.

| Item | File | Detail |
|------|------|--------|
| Migration | `server/src/db/migrations/007_device_tokens.sql` | `id`, `user_id`, `token`, `provider` (`'expo' \| 'fcm' \| 'apns'`), `platform` (`'android' \| 'ios'`), `created_at`. `UNIQUE(user_id, token)`, `ON DELETE CASCADE`. |
| `PushService` interface | `server/src/services/PushService.h` | `virtual std::future<void> send(userId, title, body, data) = 0;` Implementations keyed off the `provider` column. |
| `ExpoPushProvider` | `server/src/services/ExpoPushProvider.{h,cpp}` | POST to `https://exp.host/--/api/v2/push/send`, bearer auth from `EXPO_ACCESS_TOKEN` env, JSON body `[{to, title, body, data, sound:'default', priority:'high'}]`. Retry with backoff on 5xx. Handle `DeviceNotRegistered` response by deleting the offending token row. Batch per Expo's published caps (100 msgs/request). |
| `FcmPushProvider` / `ApnsPushProvider` | Stubs only | Throw `NotImplementedError` — interfaces exist so later providers plug in without refactoring the call sites. |
| Device endpoints | `POST /api/v1/devices`, `DELETE /api/v1/devices` | Register / unregister. Payload `{token, provider, platform}`. Auth required. |
| `NotificationService` wiring | `server/src/services/NotificationService.cpp` | `NotificationService` already holds an `isUserOnlineFn_` callback wired by `AppContext` to `WebSocketManager::isUserOnline(userId)` (see `server/src/core/Server.cpp:117`, `server/src/core/WebSocket.cpp:911`). No new lookup path needed. Extend the existing notify flow: after enqueueing WS, if `!isUserOnlineFn_(userId)` then fan out to every `device_tokens` row for that user via the appropriate `PushService` impl. No feature flag — ship it on. |

### 4.2 SDK deliverables

- `@forge/sdk/push/registerForPush(adapter)` — platform-agnostic. Adapter is `PushAdapter` interface: `getToken(): Promise<{token, provider, platform}>`. RN impl uses `expo-notifications`; web impl throws "unsupported" (or wires to web push later).
- `@forge/sdk/api/devices.ts` — `registerDevice`, `unregisterDevice`.

### 4.3 Mobile deliverables

- App startup: after login, call `registerForPush()`, POST to `/api/v1/devices`.
- On logout, `DELETE /api/v1/devices`.
- `expo-notifications` handler: foreground → show in-app banner; background → OS handles it.
- Tap notification → deep link to channel/file (Phase 6 wires deep links; Phase 4 just stores the payload).
- **NotificationsScreen** (in More tab): paginated list, mark-read, mark-all-read.
- Badge count on Chat tab, driven by `notification:count` WS events.

### Phase 4 Done Criteria

- [ ] Register for push on first login → token appears in `device_tokens` table with `provider='expo'`.
- [ ] Background app → send chat message from web → OS notification appears within 5s.
- [ ] Tap notification → app opens to correct channel.
- [ ] Logout → device token removed.

---

## Phase 5 — Music

**Goal:** Play tracks from the library, queue management, background playback, lock-screen controls.

### 5.1 SDK deliverables

- `@forge/sdk/core/queueEngine` + `shuffleEngine` already extracted Phase 0. Verify with unit tests covering all repeat modes + shuffle.
- `@forge/sdk/api/media.getStreamUrl(fileId): Promise<string>` — calls `AuthStore.getAccessToken()` (which refreshes if near-expiry per the Phase 0 invariant), then returns `${baseUrl}/api/v1/media/${fileId}/stream?token=${token}`. **Every call site uses this helper — never build the URL by hand.** Solves the "access token expired mid-session and next track 401'd" class of bug at the source.
- `@forge/sdk-react/usePlayer()` — returns `{currentTrack, queue, isPlaying, position, duration, play, pause, next, prev, seek, setRepeat, toggleShuffle}`. Wraps a platform-specific `PlayerAdapter` interface. Web impl wraps `HTMLAudioElement`; mobile impl wraps `react-native-track-player`.

### 5.2 Mobile audio setup

- `mobile/src/audio/service.ts` — `react-native-track-player` service file (required by the library), wires remote control events (play/pause/skip from lock screen) back into the SDK's player.
- Register capabilities: `PLAY`, `PAUSE`, `SKIP_TO_NEXT`, `SKIP_TO_PREVIOUS`, `SEEK_TO`, `STOP`.
- Foreground service: enabled via `android:foregroundServiceType="mediaPlayback"` in `AndroidManifest.xml` (added via `app.json` plugin config). Android requires a persistent notification for any foreground service — `react-native-track-player` posts one automatically (media-style with cover art); make sure the app icon + notification icon assets are correct or the notification will look broken.
- Audio focus: library handles this by default — pauses on phone call, resumes after.
- Streaming: always call `sdk.media.getStreamUrl(fileId)` (Phase 5.1) to construct the URL. This guarantees the access token is fresh. Mid-track token expiry is fine — the connection is already open; only *new* track additions need a fresh token.

### 5.3 Mobile screens

| Screen | Notes |
|--------|-------|
| **PlaylistListScreen** (Music tab root) | All playlists, "Now Playing" mini-section. |
| **PlaylistDetailScreen** | Tracks, play/shuffle buttons, long-press → add to queue. |
| **NowPlayingScreen** | Full-screen modal: cover art, title/artist, scrubber, shuffle/repeat/prev/play/next. |
| **MiniPlayer** | Persistent bar above bottom tabs when something is playing. |
| **QueueScreen** | Reorderable list of upcoming tracks, long-press drag. |

### Phase 5 Done Criteria

- [ ] Play track → audio plays.
- [ ] Lock screen → media widget shows title/artist/cover + play/pause/skip buttons, all functional.
- [ ] Background app → audio continues.
- [ ] Phone call → audio pauses → call ends → audio resumes.
- [ ] Skip to next → next track plays (queue honors shuffle + repeat).
- [ ] Access token expires mid-track → seamlessly refreshed, playback uninterrupted (track may restart — acceptable).

---

## Phase 6 — Polish + Release

**Goal:** Shippable APK for sideload. Play Store submission is v2 (requires privacy policy, data-safety form, content rating).

### 6.1 Polish tasks

- Splash screen + app icon (`expo-splash-screen`, custom Android adaptive icon).
- Empty states on every list screen.
- Pull-to-refresh on every list.
- Haptic feedback on: message send, upload complete, track change.
- Error boundaries on each stack navigator.
- Log capture: `expo-application` + a file-based logger, shake-to-email-debug for field reports.
- Profile view screens (own + other users).
- Settings screen: server URL (editable), notification prefs, theme toggle (light/dark/system), logout.

### 6.2 Performance pass

- FlatList perf: `getItemLayout` where possible, `keyExtractor`, `windowSize` tuning.
- `expo-image` for all avatars + cover art, cache keyed by resource ID not URL (per `app_plan.md §7.2`).
- Profile with React DevTools profiler — look for re-renders in `ChannelListScreen` and `MessageThreadScreen`.

### 6.3 Accessibility pass

- Every `Pressable` / button has `accessibilityLabel` and `accessibilityRole`.
- Touch targets ≥44×44dp per Material guidelines.
- Color contrast ≥4.5:1 (check dark theme specifically — audit with the Android Accessibility Scanner app).
- Screen reader walkthrough of the 5 tab root screens + login flow with TalkBack enabled. Fix any unlabeled controls.
- `accessibilityLiveRegion="polite"` on the ConnectionBanner so screen readers announce reconnection state changes.

### 6.4 Release build

- Generate upload key: `keytool -genkeypair -v -keystore forge-upload-key.keystore -alias forge -keyalg RSA -keysize 2048 -validity 10000`. **Store in 1Password or equivalent; never commit.**
- `eas build --profile preview --platform android` → APK for sideload.
- Install on 2–3 physical devices (different Android versions if possible: 9, 12, 14).
- Run Maestro E2E: login → send message → upload file → play track → receive push.
- Manual testing matrix per `app_plan.md §8.3`.

### Phase 6 Done Criteria

- [ ] APK installs on a fresh device without dev tooling.
- [ ] All Done Criteria from phases 1–5 pass on the APK (not dev build).
- [ ] ProGuard/R8 minification on, app still works.
- [ ] No crashes in 30 minutes of dogfooding.

---

## Phase 7 — iOS (post-MVP)

The SDK is platform-agnostic. iOS work is app-shell only:

- `expo prebuild --platform ios` → generates `mobile/ios/`.
- Reuse `mobile/src/` entirely. Only exceptions: platform-specific adapter branches (`Platform.OS === 'ios'`) for audio config, push registration (APNs token differs), secure-storage options.
- New: Apple Developer account ($99/yr), provisioning profiles, push certificate for APNs (or switch to Expo Push which handles APNs transparently — recommended).
- TestFlight for internal distribution.

Estimated 1–2 calendar weeks, most of which is Apple-ecosystem admin.

---

## v2 Backlog (Deferred)

Not in scope for MVP. Listed so nothing is lost:

| Item | Triggered when |
|------|---------------|
| Projects tab (list, detail, README markdown, tags) | After MVP stable |
| Dashboard subset (activity feed, recent files) | After MVP stable |
| Persistent cache (SQLite or MMKV) for instant launch | Performance complaints |
| Biometric unlock (fingerprint/face) | Security-conscious users ask |
| Deep linking (`forge://chat/:id`, `forge://files/:id`, `forge://shared/:token`) | After MVP stable |
| Share intent receiver (accept files from other apps) | User request |
| Background upload (foreground service) | User request |
| Google Play Store submission (privacy policy, data-safety form, content rating, screenshots) | Ready for public |
| FCM direct provider (replace Expo Push) | Expo becomes a constraint |
| APNs direct provider | Same |
| Certificate pinning (opt-in per server) | Security-conscious self-hosters ask |
| Third-party embedder SDK (upgrade from internal to (iii)) | Real embedder appears |
| OAuth-style auth + `oauth_clients` table + scoped permissions | Same trigger as embedder SDK |
| Desktop app (Tauri) reusing the same SDK | If ever wanted |

---

## Verification Gates Between Phases

Every phase has a Done Criteria list. **Do not start the next phase until all boxes are checked.** The SDK design depends on this — shortcuts in one phase become tech debt in the shared packages that both web and future iOS inherit.

Specifically: if a Phase N Done Criterion can only be met by adding platform-specific code in the SDK (rather than in the app shell or via an adapter), stop and refactor. The whole point of the package layout is keeping `@forge/sdk` free of platform concerns.

---

## Open Sub-Decisions Deferred to Their Phase

These don't block the overall plan but must be answered before the named phase starts:

| Decision | Phase | Default if not answered |
|----------|-------|--------------------------|
| Navigation library version (React Navigation 7 vs Expo Router) | 1 | React Navigation 7 (more explicit, better for our push-navigation patterns) |
| Form library (Formik vs React Hook Form vs none) | 1 | None — forms are simple enough for controlled components |
| Styling approach (StyleSheet vs NativeWind vs Unistyles) | 1 | NativeWind if frontend team is Tailwind-comfortable; StyleSheet otherwise. **Decision owner:** whoever writes LoginScreen first. |
| Icon library | 1 | `@expo/vector-icons` (bundled) |
| Maestro vs Detox for E2E | 6 | Maestro — already noted above |
| EAS Build vs local gradle | 6 | Start EAS for speed; switch to local if EAS quota becomes a problem |

---

## Porting Pitfall Checklist

Use this as a PR review checklist for any SDK or mobile change. These are the bugs that historically bite cross-platform projects — hold the line on all of them.

- [ ] No new `window`/`document`/`localStorage`/`fetch`-with-cookie references in `@forge/sdk`.
- [ ] No `react-native` or `expo-*` imports in `@forge/sdk` or `@forge/sdk-react`.
- [ ] Any new HTTP endpoint is added to `@forge/sdk/api/*`, not the app. Both web and mobile import from there.
- [ ] Any new WS message type is added to `@forge/sdk/ws` with a typed payload. Platforms subscribe by type, never by raw string literal.
- [ ] Any new token usage goes through `AuthStore.getAccessToken()`. No direct reads of a stored JWT.
- [ ] Any new stream URL goes through `sdk.media.getStreamUrl()` or an equivalent helper — never string-concatenated with a raw token.
- [ ] New user-facing dates use `date-fns` with an explicit format, never `toLocaleString()` without a locale.
- [ ] New storage writes specify `{secure: true}` for anything token-adjacent; everything else goes to the non-secure store.
- [ ] Any new platform-specific code lives behind an adapter interface already defined in `@forge/sdk/adapters/`. If a new adapter is genuinely needed, it's declared in the SDK and implemented by both platforms before either consumer uses it.
- [ ] New error paths use the SDK's typed `SdkError` taxonomy, not `throw new Error("...")`.
- [ ] Retry / backoff logic is added to `core/`, not to a component.
- [ ] If the server JSON field changed, the corresponding `Raw*` type in `@forge/sdk/types` was updated and both consumers rebuilt.

---

## References

- Architecture + rationale: `app_plan.md`
- API surface: `app_plan.md §13`
- WebSocket protocol: `app_plan.md §13` (WebSocket Protocol table)
- Server prereq detail: `app_plan.md §2.1–2.3`
- Reusability audit: `app_plan.md §1`
