# mobile/

The Forge phone app: Expo (SDK 54), React Native, Android only for now. It uses the same SDK as the web app ([`../packages/`](../packages/README.md)).

| Path | What |
|---|---|
| `App.tsx`, `index.ts` | Entry: providers, theme, navigation root |
| `src/navigation/` | Bottom tabs and one stack per area (`BottomTabs.tsx`, `*Stack.tsx`), the Apps sheet tiles (`appTiles.ts`), deep links |
| `src/screens/` | One file per screen |
| `src/components/` | Shared parts (lists, tiles, keyboard-safe layouts, player) |
| `src/state/` | Pure logic behind the screens, each with a test (`*.test.ts`). Screens stay thin so this is what gets tested |
| `src/adapters/` | Phone implementations of the SDK adapters (storage, upload, download, push) |
| `src/audio/`, `src/upload/` | expo-audio player engine; file reading for chunked uploads |
| `src/theme/`, `src/brand/` | Theme tokens from the SDK, fonts, brand art |
| `src/config/` | Server address and HTTPS-only rule for release builds |

Tests: `scripts/test.sh web mobile` (Vitest over `src/state/` and friends; screens are not unit tested). On-device checks and APK builds: [`../docs/testing.md`](../docs/testing.md) and [`../docs/mobile/`](../docs/mobile/).
