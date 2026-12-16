# packages/

Shared TypeScript used by both the web app and the phone app. Anything that is not about drawing a screen belongs here, so web and phone behave the same.

| Package | What | Rule |
|---|---|---|
| [`forge-sdk/`](forge-sdk/README.md) | API client (one module per area in `src/api/`), types, WebSocket client and message validation (`src/ws/validation.ts`), auth store, upload state machine, design tokens, the calculator's math engine (`src/math/`), library helpers | Runs unchanged in browsers, React Native and Node: no React, DOM or Expo imports (checked by `scripts/check-sdk-invariants.sh`) |
| `forge-sdk-react/` | React providers and hooks over the SDK: auth, WebSocket, chat, presence, player, assistant, games, cover shades | React only, no DOM and no React Native |

Platform code plugs in through adapters (storage, upload, download, push, player) that each app implements: web in `frontend/src/adapters/`, phone in `mobile/src/adapters/`.

Tests: Vitest beside each file (`*.test.ts`). Run with `scripts/test.sh web sdk` or the full `scripts/ci.sh --web`.
