# @forge/sdk

Platform-neutral TypeScript core shared by the web frontend, the React Native mobile app, and any future clients. The package contains types, API clients, WebSocket plumbing, auth state, queue / cache engines, and adapter *interfaces* — but no platform-specific runtime code.

## Neutrality contract

`@forge/sdk` must run unchanged under web browsers, React Native (Hermes), and Node. To keep that true, the following imports and globals are banned inside `packages/forge-sdk/src/`:

| Banned | Why |
|---|---|
| `from 'react'`, `'react-dom'`, `'react-native'`, `'expo-*'` | React and platform frameworks belong in `@forge/sdk-react` or platform packages. |
| `window.`, `document.`, `navigator.`, `localStorage.`, `sessionStorage.` | DOM globals are web-only. |
| `XMLHttpRequest` | Not available in RN's Hermes in the form the SDK would need. Use `fetch` + the injected `UploadAdapter`. |
| `Buffer` | Node-only. Use `Uint8Array`. |
| `process.env.*`, `import.meta.env.*` | The SDK takes configuration via its constructor, not the build environment. |

`@forge/sdk-react` relaxes one rule: it *may* `import from 'react'`. It still may not touch the DOM or import `react-native` / `expo-*`.

Test files (`*.test.ts`, `*.test.tsx`) are exempt — vitest runs some of them under jsdom, where `document` and `window` are legitimately available.

## Running the gate

A grep-based gate enforces the rules above:

```bash
bash scripts/check-sdk-invariants.sh
```

It exits 0 on a clean scan and 1 with a `file:line:match` report on any hit.

The gate also fires automatically via the root `package.json`'s `pretest` script:

```bash
npm test   # runs check-sdk-invariants.sh, then delegates to workspace test scripts
```

## Extending the gate

The banned patterns live in two bash arrays at the top of `scripts/check-sdk-invariants.sh`:

- `SDK_PATTERNS` — applied to `packages/forge-sdk/src/`
- `REACT_PATTERNS` — applied to `packages/forge-sdk-react/src/`

Add new regex strings to either array. Use `\b` word boundaries where possible to reduce false positives.

## Platform implementations

The SDK defines adapter *interfaces* for features that need platform code:

- `StorageAdapter` — key/value storage (plain + secure)
- `UploadAdapter` — multipart POST with progress (supports `AbortSignal`)
- `DownloadAdapter` — fetch blob/file
- `PushAdapter` — push notification registration; exposes readonly `provider` + `platform`
- `PlayerAdapter` — audio playback control; optional `track` argument on `load`, plus `onRemoteNext` / `onRemotePrev` hooks for OS media controls

Platform-specific implementations live next to the consumer:

- Web: `frontend/src/adapters/` — `WebStorageAdapter`, `WebUploadAdapter`, `WebDownloadAdapter`, `WebPlayerAdapter`. No-op push (web has no native push channel here).
- Mobile: `mobile/src/adapters/` — `RNStorageAdapter` (AsyncStorage + SecureStore), `RNUploadAdapter` (XHR multipart with cancel), `RNDownloadAdapter` (expo-file-system + expo-sharing), `RNPushAdapter` (expo-notifications, permission ladder, Android channel), and `mobile/src/audio/RNPlayerAdapter.ts` (over `react-native-track-player`, foreground media service).

The SDK is wired at app boot via `configureSdk({ ... })`, which accepts the concrete adapter instances.

## Migration notes

- **Chunk 57:** `mediaApi.streamUrl` and `mediaApi.coverUrl` now prepend `ApiClient.getBaseUrl()` so RN consumers (which need absolute URLs) get the right value; web sees `''` and the strings stay byte-identical. New `mediaApi.buildTrackFromPlaylist` helper. Pure `core/queueOrder.ts` (`moveItem`, `adjustQueueIndex`) supports drag-reorder. `sdk-react`'s `PlayerContextValue` gained `reorderQueue`.
- **Chunk 56:** `mediaApi.getStreamUrl(fileId)` (awaits `ApiClient.ensureFreshToken`). `PlayerAdapter.load` accepts an optional `track` arg; new `onRemoteNext`/`onRemotePrev` callbacks let RN's lock-screen Next/Prev forward into the queue (web no-ops). `PlayerProvider.startPlayback` is now async.
- **Chunk 55:** `ApiClient.del<T>(path, body?)` enabler. New `api/devices.ts` + `push/registerForPush.ts` (RN-free; swallows errors). `PushAdapter` extended with readonly `provider` + `platform`.
- **Chunk 53:** `UploadOptions.signal?: AbortSignal` threaded through `client.uploadFileWithProgress`; both web and RN adapters call `xhr.abort()` on signal.
- **Chunk 49:** Mobile refresh-token persistence — `AuthResponse.refreshToken?` made optional, `ApiClient.setRefreshToken` enabler, `AuthProvider` plumbing for adapters that own the refresh token.
- **Chunk 48:** Added `invitesApi` (`create`/`list`/`remove`) and `Invite` / `CreateInviteRequest` / `CreateInviteResponse` types. The public `GET /api/v1/invites/validate` endpoint is **not** wrapped — mobile calls it via raw `fetch` before `configureSdk` runs (no base URL yet), and web admin doesn't need it. Add a `validate` method here only if a future caller appears.
- **Chunk 46:** `WebStorageAdapter`, `WebUploadAdapter`, `WebDownloadAdapter` were re-exported from `@forge/sdk`'s barrel until this chunk. They now live in `frontend/src/adapters/` and are imported directly by `frontend/src/main.tsx`. Mobile and any other consumers should follow the same pattern.

## Future CI

There is no `.github/` workflow yet. When CI is added, the gate is a one-line job:

```yaml
- run: bash scripts/check-sdk-invariants.sh
```
