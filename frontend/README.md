# Forge Frontend

React single-page application for the Forge platform.

## Map

| Path | What |
|---|---|
| `src/App.tsx` | Routes; every page is lazy-loaded |
| `src/pages/` | One file per page (`XPage.tsx`) |
| `src/components/<area>/` | Parts for one area (files, chat, calculator, library, ...); `components/ui/` and `components/common/` are shared |
| `src/components/layout/navItems.ts` | Left menu |
| `src/context/`, `src/state/`, `src/hooks/` | App state not covered by `@forge/sdk-react` |
| `src/adapters/` | Web implementations of the SDK adapters |
| `src/deck/` | Forge Deck music visualizer (Web Audio) |
| `src/widgetRegistry.ts` | Dashboard widgets |
| `src/index.css` | Tailwind and theme variables; tokens come from the SDK (`docs/ui_design_guide.md`) |

Server calls always go through `@forge/sdk`; pages never call `fetch` directly.

## Tech Stack

- **React** 19 with TypeScript ~5.9
- **Tailwind CSS** 4 (via `@tailwindcss/vite` plugin)
- **Vite** 7 (build tooling)
- **ESLint** 9 with TypeScript-aware rules

### Key Libraries

- **react-router** 7 — SPA routing
- **react-markdown** + **rehype-sanitize** — safe markdown rendering
- **wavesurfer.js** 7 — audio waveform visualization
- **react-grid-layout** — dashboard widget grid
- **@dnd-kit** — drag-and-drop (playlist reorder)
- **qrcode.react** — invite-code QR rendering (AdminInvitesPage)
- **date-fns** — date formatting
- **lucide-react** — icons

Types, API client, WebSocket client, auth store, queue/cache engines, and the chunked-upload state machine all live in [`@forge/sdk`](../packages/forge-sdk/README.md). The React provider/hook layer lives in `@forge/sdk-react`. Frontend `src/context/*.tsx` files are thin wrappers that wire web adapters from `frontend/src/adapters/` into those providers.

## Development

```bash
# Install dependencies
npm install

# Start dev server (port 3000, proxies /api and /ws to localhost:8080)
npm run dev

# Production build (output to dist/)
npm run build

# Type check
npm run typecheck

# Lint
npm run lint
```

During development, use `npm run dev` which starts Vite on port 3000 with hot module replacement. API requests (`/api/*`) and WebSocket connections (`/ws`) are automatically proxied to the C++ server on port 8080.

For production, `npm run build` outputs static files to `dist/` which the C++ server serves directly.

## Pages (14 routes)

| Route | Page | Description |
|-------|------|-------------|
| `/login` | LoginPage | User authentication |
| `/signup` | SignupPage | Registration with invite code |
| `/` | DashboardPage | Widget grid (weather, RSS, calendar, stats) |
| `/files/:folderId?` | FilesPage | File browser with folders, sharing, versioning |
| `/media/:fileId` | MediaPlayerPage | Direct-link audio/video viewer |
| `/playlists/:playlistId?` | PlaylistsPage | Music library with playlists |
| `/chat/:channelId?` | ChatPage | Real-time chat with channels |
| `/projects/:projectId?` | ProjectsPage | Project portfolio with GitHub integration |
| `/search` | SearchPage | Global full-text search |
| `/profile/:id?` | ProfilePage | User profile with activity feed |
| `/u/:username` | PublicProfilePage | Public profile view |
| `/settings` | SettingsPage | Account, appearance, notifications |
| `/activity` | ActivityPage | Activity feed (own activity; admins see everyone's) |
| `/admin/invites` | AdminInvitesPage | Admin: list/create/delete invite codes (with QR per code) |

## Directory Layout

```
src/
├── adapters/           # Web implementations of SDK adapters (Storage/Upload/Download/Player)
├── components/
│   ├── layout/         # AppShell, NavBar, Sidebar
│   ├── auth/           # LoginForm, SignupForm, RequireAdmin
│   ├── profile/        # ProfileDisplay, ProfileEditor, AvatarUpload
│   ├── files/          # FileBrowser, UploadModal, ShareDialog, VersionHistory
│   ├── media/          # AudioPlayer, PlayerBar, PlaylistView, TrackList
│   ├── chat/           # ChannelList, MessageList, MessageInput, TypingIndicator
│   ├── projects/       # ProjectCard, ProjectEditor, ScreenshotGallery
│   ├── dashboard/      # WidgetGrid, WeatherWidget, SystemStatsWidget, CalendarWidget
│   ├── notifications/  # NotificationBell, NotificationToast
│   └── common/         # ThemeToggle, ErrorBoundary, FormField, AlertBanner
├── context/            # AuthContext, ThemeContext, PlayerContext, WebSocketContext,
│                       # NotificationContext, PresenceContext, ChatContext
│                       # (thin wrappers over @forge/sdk-react)
├── hooks/              # Custom hooks
├── pages/              # Route-level page components
└── utils/              # Web-only utilities (DOM-touching glue)
```

Types, the API client, the WebSocket client, validators, queue/cache engines, and the chunked-upload state machine all live in [`@forge/sdk`](../packages/forge-sdk/) — imports use `from '@forge/sdk'`, never relative paths.

## Context Providers

The app uses React Context for global state, wrapped in this order:

1. **ThemeProvider** — light/dark/system theme (web-only)
2. **AuthProvider** — JWT tokens, user session, auto-refresh (`@forge/sdk-react`)
3. **PlayerProvider** — global audio player, persists across navigation (`@forge/sdk-react` + `WebPlayerAdapter`)
4. **WebSocketProvider** — real-time connection on authenticated pages (`@forge/sdk-react`)
5. **NotificationProvider** — in-app notifications via WebSocket
6. **PresenceProvider** — online/offline user tracking (`@forge/sdk-react`)
7. **ChatProvider** — mounted around `/chat/*`, owns optimistic send + typing throttle (`@forge/sdk-react`)

## Design System

See [docs/ui_design_guide.md](../docs/ui_design_guide.md) for the full design system including color tokens, component patterns, and page wireframes. The frontend uses a dark-first design with CSS custom properties for theming.
