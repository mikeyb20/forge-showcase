# UI Design Guide

Visual design system, page layouts, and common UI patterns for the Forge frontend.

**Stack:** React 19 + TypeScript + Tailwind CSS 4 + Vite 7

---

## Design Tokens (Tailwind 4)

Tailwind 4 uses CSS-based theming via `@theme` in the CSS file (not `tailwind.config.js`). Define all custom tokens in `frontend/src/index.css`.

### Color Palette

```css
/* frontend/src/index.css */
@import 'tailwindcss';

@theme {
  /* Accent */
  --color-accent: #3b82f6;
  --color-accent-hover: #2563eb;
  --color-accent-muted: #3b82f620;

  /* Surfaces — dark-first */
  --color-surface-primary: #0f1117;
  --color-surface-secondary: #161922;
  --color-surface-tertiary: #1e2130;
  --color-surface-elevated: #252837;

  /* Text */
  --color-text-primary: #f0f1f3;
  --color-text-secondary: #9ca3af;
  --color-text-muted: #6b7280;
  --color-text-inverse: #111827;

  /* Borders */
  --color-border-default: #2a2d3a;
  --color-border-subtle: #1f2230;
  --color-border-focus: #3b82f6;

  /* Semantic */
  --color-success: #22c55e;
  --color-warning: #f59e0b;
  --color-error: #ef4444;
  --color-info: #3b82f6;

  /* Shadows */
  --shadow-sm: 0 1px 2px 0 rgb(0 0 0 / 0.3);
  --shadow-md: 0 4px 6px -1px rgb(0 0 0 / 0.4);
  --shadow-lg: 0 10px 15px -3px rgb(0 0 0 / 0.5);
  --shadow-overlay: 0 25px 50px -12px rgb(0 0 0 / 0.6);

  /* Radii */
  --radius-sm: 0.25rem;
  --radius-md: 0.5rem;
  --radius-lg: 0.75rem;
  --radius-xl: 1rem;
  --radius-full: 9999px;

  /* Spacing scale (extends Tailwind defaults) */
  --spacing-sidebar-expanded: 16rem;
  --spacing-sidebar-collapsed: 4rem;
  --spacing-navbar-height: 3.5rem;
  --spacing-player-height: 4.5rem;
}
```

### Light Theme Override

Light theme uses the `.light` class on `<html>` (dark is the default, no class needed):

```css
.light {
  --color-surface-primary: #ffffff;
  --color-surface-secondary: #f9fafb;
  --color-surface-tertiary: #f3f4f6;
  --color-surface-elevated: #ffffff;

  --color-text-primary: #111827;
  --color-text-secondary: #6b7280;
  --color-text-muted: #9ca3af;

  --color-border-default: #e5e7eb;
  --color-border-subtle: #f3f4f6;

  --shadow-sm: 0 1px 2px 0 rgb(0 0 0 / 0.05);
  --shadow-md: 0 4px 6px -1px rgb(0 0 0 / 0.1);
  --shadow-lg: 0 10px 15px -3px rgb(0 0 0 / 0.1);
  --shadow-overlay: 0 25px 50px -12px rgb(0 0 0 / 0.25);
}
```

### Typography

```
Font family:  Inter (loaded via Google Fonts), fallback to system-ui
Headings:     font-semibold
Body:         font-normal

Scale:
  text-xs     0.75rem / 1rem
  text-sm     0.875rem / 1.25rem
  text-base   1rem / 1.5rem
  text-lg     1.125rem / 1.75rem
  text-xl     1.25rem / 1.75rem
  text-2xl    1.5rem / 2rem
  text-3xl    1.875rem / 2.25rem
```

---

## App Shell Layout

The application uses a fixed shell layout with four zones:

```
┌──────────────────────────────────────────────────┐
│  NavBar (fixed top, h-14)              [user] [🔔]│
├──────┬───────────────────────────────────────────┤
│      │                                           │
│  S   │             Content Area                  │
│  i   │          (scrollable, flex-1)             │
│  d   │                                           │
│  e   │                                           │
│  b   │                                           │
│  a   │                                           │
│  r   │                                           │
│      │                                           │
├──────┴───────────────────────────────────────────┤
│  PlayerBar (fixed bottom, h-18, visible when     │
│  track loaded)                                   │
└──────────────────────────────────────────────────┘
```

### AppShell Component Structure

```tsx
function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-screen flex flex-col bg-surface-primary text-text-primary">
      <NavBar />                          {/* fixed top */}
      <div className="flex flex-1 overflow-hidden pt-navbar-height">
        <Sidebar />                       {/* fixed left */}
        <main className="flex-1 overflow-y-auto pb-player-height">
          {children}
        </main>
      </div>
      <PlayerBar />                       {/* fixed bottom */}
    </div>
  );
}
```

### Sidebar

- **Expanded:** 16rem (256px) — shows icon + label for each nav link
- **Collapsed:** 4rem (64px) — icon only with tooltip on hover
- **Toggle:** Button at sidebar bottom; preference saved to `localStorage`
- **Navigation links:** Dashboard, Files, Media, Chat, Projects
- **Bottom section:** Profile link, Settings link

```
┌──────────┐    ┌────┐
│ 🏠 Home   │    │ 🏠 │
│ 📁 Files  │    │ 📁 │
│ 🎵 Media  │    │ 🎵 │
│ 💬 Chat   │    │ 💬 │
│ 📋 Proj   │    │ 📋 │
│           │    │    │
│ ─────────│    │ ── │
│ 👤 User   │    │ 👤 │
│ ⚙️ Set    │    │ ⚙️ │
│ « Collapse│    │ » │
└──────────┘    └────┘
  Expanded      Collapsed
```

### NavBar

Fixed top bar containing:
- Left: Logo / app name (clickable → Dashboard)
- Center: Search bar (global search, `/api/v1/search`)
- Right: Notification bell with badge, Theme toggle, User avatar dropdown (Profile, Settings, Logout)

### PlayerBar

Fixed bottom bar, only rendered when `currentTrack !== null`:
- Left: Album art thumbnail + track title + artist
- Center: Playback controls (prev, play/pause, next) + progress bar
- Right: Volume slider, repeat toggle, shuffle toggle, queue button

---

## Page Wireframes

### Dashboard (`/`)

Default widgets: System Stats, Activity Feed, Weather. User can rearrange.

```
┌─────────────────────────────────────────┐
│  Welcome, {displayName}                 │
├───────────────┬─────────────────────────┤
│  System Stats │     Activity Feed       │
│  ┌───┐ ┌───┐ │  ┌─────────────────────┐│
│  │CPU│ │MEM│ │  │ user uploaded file   ││
│  │48%│ │72%│ │  │ user sent message    ││
│  └───┘ └───┘ │  │ user created project ││
│  ┌───┐ ┌───┐ │  │ ...                  ││
│  │DSK│ │NET│ │  └─────────────────────┘│
│  │31%│ │2ms│ │                          │
│  └───┘ └───┘ │                          │
├───────────────┼─────────────────────────┤
│  Weather      │  Calendar (mini)        │
│  ☀ 72°F       │  [  February 2026  ]    │
│  Partly Cloudy│  Su Mo Tu We Th Fr Sa   │
│  H: 78  L: 65│  ...                    │
└───────────────┴─────────────────────────┘
```

Widget grid:
- CSS Grid layout, 4 columns on desktop, 2 on tablet, 1 on mobile
- Each widget is a card with `bg-surface-secondary rounded-lg border border-border-default`
- Drag-to-reorder (stretch goal — initially just a static grid)

### Files (`/files/:folderId?`)

Split-pane layout with a collapsible folder tree.

```
┌──────────────┬──────────────────────────┐
│  Folder Tree │  Toolbar: [Upload] [New  │
│              │  Folder] [View: Grid|List]│
│  📁 Root      │  Sort: [Name|Date|Size]  │
│  ├─ 📁 Docs  ├──────────────────────────┤
│  ├─ 📁 Music │  ┌─────┐ ┌─────┐ ┌─────┐│
│  │  ├─ Rock  │  │file1│ │file2│ │file3││
│  │  └─ Jazz  │  │.pdf │ │.jpg │ │.mp3 ││
│  ├─ 📁 Proj  │  │12KB │ │3.4MB│ │5.1MB││
│  └─ Shared   │  └─────┘ └─────┘ └─────┘│
│   with me    │  ┌─────┐ ┌─────┐        │
│              │  │file4│ │file5│        │
│              │  │.zip │ │.ts  │        │
│              │  │24MB │ │2KB  │        │
│              │  └─────┘ └─────┘        │
└──────────────┴──────────────────────────┘
```

- Folder tree: 280px wide, collapsible via splitter drag or toggle button
- File browser: Grid (cards) by default, List (table rows) toggle
- Upload: Modal with drag-and-drop zone + progress bars
- Context menu (right-click): Download, Share, Version History, Delete
- Breadcrumb trail above the file grid

### Media (`/media`)

Library browser + now-playing integration.

```
┌─────────────────────────────────────────┐
│  🎵 Media Library                        │
│  [All] [Songs] [Albums] [Playlists]     │
├─────────────────────────────────────────┤
│  Search: [________________]              │
├────────┬────────────────────────────────┤
│Playlists│  Track List                   │
│         │  ┌─────────────────────────┐  │
│ Favs    │  │ 🎵 Song Title  - Artist │  │
│ Rock    │  │    Album Name   3:42    │  │
│ Chill   │  ├─────────────────────────┤  │
│ + New   │  │ 🎵 Song Title  - Artist │  │
│         │  │    Album Name   4:15    │  │
│         │  ├─────────────────────────┤  │
│         │  │ 🎵 Song Title  - Artist │  │
│         │  │    Album Name   2:58    │  │
│         │  └─────────────────────────┘  │
└────────┴────────────────────────────────┘
```

- Left sidebar: Playlist list (scrollable)
- Main area: Track list with search/filter
- Track rows: Hover → play button overlay, right-click → Add to Queue, Add to Playlist
- Double-click track → plays immediately and loads album/playlist into queue

### Chat (`/chat/:channelId?`)

2-column layout. Member list is toggled from the header — not a persistent third column.

```
┌────────────┬────────────────────────────┐
│  Channels  │  #general          [👥] [📌]│
│            ├────────────────────────────┤
│  # general │  ┌──────────────────────┐  │
│  # random  │  │ Alice: Hey everyone  │  │
│  # dev     │  │ 10:32 AM             │  │
│  ──────────│  ├──────────────────────┤  │
│  Direct    │  │ Bob: Working on the  │  │
│  Alice     │  │ new feature          │  │
│  Bob       │  │ 10:35 AM             │  │
│            │  ├──────────────────────┤  │
│            │  │ Alice: Looks great!  │  │
│            │  │ 10:36 AM             │  │
│  + New     │  └──────────────────────┘  │
│            ├────────────────────────────┤
│            │  [Type a message...] [📎]  │
└────────────┴────────────────────────────┘
```

- Channel list: 260px wide, grouped by type (channels / direct messages)
- Channel header: Channel name, member count button (toggles member panel overlay), pin button
- Message area: Infinite scroll (loads older on scroll up), newest at bottom
- Message input: Multiline text input with attachment button
- Typing indicators: "Alice is typing..." below message list
- Unread badge on channel list items

### Projects (`/projects`)

Card grid with filter/search.

```
┌─────────────────────────────────────────┐
│  Projects                [+ New Project]│
│  [All] [Featured] [My Projects]         │
│  Tags: [react] [rust] [python] [...]    │
├─────────────────────────────────────────┤
│  ┌─────────────┐  ┌─────────────┐      │
│  │  [cover img] │  │  [cover img] │      │
│  │  Project A   │  │  Project B   │      │
│  │  Short desc  │  │  Short desc  │      │
│  │  [tag] [tag] │  │  [tag] [tag] │      │
│  └─────────────┘  └─────────────┘      │
│  ┌─────────────┐  ┌─────────────┐      │
│  │  [cover img] │  │  [cover img] │      │
│  │  Project C   │  │  Project D   │      │
│  │  Short desc  │  │  Short desc  │      │
│  │  [tag] [tag] │  │  [tag] [tag] │      │
│  └─────────────┘  └─────────────┘      │
└─────────────────────────────────────────┘
```

- Grid: 3 columns on desktop, 2 on tablet, 1 on mobile
- Cards: Cover image (or gradient placeholder), title, description snippet, tags
- Click card → Project detail page (`/projects/:id`)

### Project Detail (`/projects/:id`)

```
┌─────────────────────────────────────────┐
│  [← Back]              [Edit] [Delete]  │
├─────────────────────────────────────────┤
│  Project Title                          │
│  by username · Created Feb 2026         │
│  [tag] [tag] [tag]                      │
│                                         │
│  [GitHub ↗] [Demo ↗]                    │
├─────────────────────────────────────────┤
│  Description (rendered Markdown)        │
│  ...                                    │
├─────────────────────────────────────────┤
│  Screenshots                            │
│  [img1] [img2] [img3]                   │
├─────────────────────────────────────────┤
│  Files                                  │
│  📎 binary-v1.0.zip  (24 MB)            │
│  📎 demo-video.mp4   (120 MB)           │
└─────────────────────────────────────────┘
```

### Profile (`/profile/:id?`)

```
┌─────────────────────────────────────────┐
│  ┌──────┐  Display Name                │
│  │Avatar│  @username · member since     │
│  │      │  Feb 2026                     │
│  └──────┘  Bio text here...             │
│            [Edit Profile] (own profile) │
├─────────────────────────────────────────┤
│  [Activity] [Projects] [Files]          │
├─────────────────────────────────────────┤
│  Activity Feed (infinite scroll)        │
│  ┌─────────────────────────────────┐    │
│  │ Uploaded report.pdf · 2h ago    │    │
│  │ Created project "Forge" · 1d ago│    │
│  │ Sent message in #general · 2d   │    │
│  └─────────────────────────────────┘    │
└─────────────────────────────────────────┘
```

### Settings (`/settings`)

```
┌─────────────────────────────────────────┐
│  Settings                               │
├──────────┬──────────────────────────────┤
│  Tabs:   │  Appearance                  │
│  Account │  ──────────────────────────  │
│  Appear  │  Theme: [Dark] [Light] [Sys] │
│  Notifs  │  Sidebar: [Expanded|Coll.]   │
│  Storage │                              │
│          │  (other appearance settings)  │
│          │                              │
└──────────┴──────────────────────────────┘
```

- Tab navigation on the left (desktop) or top (mobile)
- Sections: Account (email, password, display name), Appearance (theme, sidebar default), Notifications (per-event toggles), Storage (usage bar, quota)

### Login (`/login`)

```
┌─────────────────────────────────────────┐
│                                         │
│           ┌───────────────┐             │
│           │    Forge      │             │
│           │               │             │
│           │  Username     │             │
│           │  [__________] │             │
│           │  Password     │             │
│           │  [__________] │             │
│           │               │             │
│           │  [  Log In  ] │             │
│           │               │             │
│           │  Have an      │             │
│           │  invite code? │             │
│           │  Sign up →    │             │
│           └───────────────┘             │
│                                         │
└─────────────────────────────────────────┘
```

- Centered card on dark background
- Signup page is similar with additional fields: email, invite code, confirm password

### Public Portfolio (`/u/:username`)

```
┌─────────────────────────────────────────┐
│  Display Name                           │
│  @username                              │
│  Bio text                               │
├─────────────────────────────────────────┤
│  Featured Projects                      │
│  ┌─────────┐ ┌─────────┐ ┌─────────┐  │
│  │ Proj A  │ │ Proj B  │ │ Proj C  │  │
│  │ [tags]  │ │ [tags]  │ │ [tags]  │  │
│  └─────────┘ └─────────┘ └─────────┘  │
└─────────────────────────────────────────┘
```

- Public, no auth required
- Minimal layout — no sidebar, no player bar
- Shows user's public profile + featured projects

---

## Common UI Patterns

### Cards

Base card style used for widgets, project cards, file items in grid view (`components/ui/Card.tsx`):

```tsx
<div className="bg-surface-secondary rounded-lg border border-border-default p-4 shadow-sm
                hover:border-border-focus transition-colors">
  {/* card content */}
</div>
```

**No box in a box (fix item 53).** A page is not a card: put lists, tiles and forms straight on the
page. A card never holds another card or a bordered panel; group inside a card with spacing or a
`divide-y` list instead. Lists use one `CompactRow` per item inside a single `divide-y` container,
never a card per row.

Shared page parts (`frontend/src/components/ui/`), use these instead of writing new ones:

| Part | Use |
|------|-----|
| `PageHeader` | Title, optional one-line purpose, optional meta (a count), actions on the right. Admin pages always give a purpose. |
| `CompactRow` | One line per item: icon or cover, title, one muted line, trailing relative date, `actions` slot for an `OverflowMenu`. `ListRow` is its taller `regular` size. |
| `OverflowMenu` | The ⋯ menu. Secondary and destructive actions (Delete, Archive, Rename, Move) go here, not on the page. |
| `EmptyState` / `ErrorState` | Every list or page has both. A failed load shows `ErrorState` (with "Try again" when it can retry), never an endless "Loading…". |
| `utils/formatDate.ts` | `formatRelative` ("2 h ago") in lists; `formatDateTime` / `formatDay` for absolute dates. Never show seconds. |

### Buttons

Use `components/ui/Button.tsx` (`variant` prop) rather than repeating these classes.

| Variant   | Classes |
|-----------|---------|
| Primary   | `bg-accent hover:bg-accent-hover text-on-accent font-medium px-4 py-2 rounded-md transition-colors` |
| Tonal     | `bg-tonal hover:bg-tonal-hover text-on-tonal ring-1 ring-inset ring-tonal-border font-medium px-4 py-2 rounded-md transition-colors` |
| Secondary | `bg-surface-tertiary hover:bg-surface-elevated text-text-primary border border-border-default px-4 py-2 rounded-md transition-colors` |
| Danger    | `bg-error/10 hover:bg-error/20 text-error border border-error/30 px-4 py-2 rounded-md transition-colors` |
| Ghost     | `hover:bg-surface-tertiary text-text-secondary px-4 py-2 rounded-md transition-colors` |
| Icon      | `hover:bg-surface-tertiary text-text-secondary p-2 rounded-md transition-colors` |

All buttons: `disabled:opacity-50 disabled:cursor-not-allowed`

**One filled button per screen (fix item 52).** Only the screen's main action is `primary`
(e.g. Save, New note, Upload). Every other action is `tonal`; rare or destructive ones go in the
⋯ `OverflowMenu`. On a phone a tonal action may shrink to an icon button (e.g. Add widget → ✎).

**Tonal** (`--color-tonal`, `--color-tonal-hover`, `--color-on-tonal`, `--color-tonal-border`, from `@forge/sdk` tokens):
- Light modes: a light tint of the accent (12% fill, 20% on hover) with accent-coloured text,
  and a faint 25% accent edge, e.g. a pale navy fill with navy text in M Blachford. Translucent,
  so it sits on any surface.
- Dark modes: the same fill as Primary, so dark screens look exactly as before.
- Text on tonal meets 4.5:1 on every surface in all 8 theme/mode pairs (`tokens.test.ts`).

### Form Inputs

```tsx
<div>
  <label className="block text-sm font-medium text-text-secondary mb-1">
    Label
  </label>
  <input
    className="w-full bg-surface-tertiary border border-border-default rounded-md px-3 py-2
               text-text-primary placeholder:text-text-muted
               focus:outline-none focus:border-border-focus focus:ring-1 focus:ring-accent/50
               transition-colors"
    placeholder="Placeholder text"
  />
  {/* Error state */}
  <p className="mt-1 text-sm text-error">Error message here</p>
</div>
```

### Modals

```tsx
{/* Overlay */}
<div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
  {/* Dialog */}
  <div className="bg-surface-secondary rounded-xl border border-border-default shadow-overlay
                  w-full max-w-lg max-h-[90vh] overflow-y-auto">
    {/* Header */}
    <div className="flex items-center justify-between p-4 border-b border-border-default">
      <h2 className="text-lg font-semibold">Title</h2>
      <button className="hover:bg-surface-tertiary p-1 rounded-md">✕</button>
    </div>
    {/* Body */}
    <div className="p-4">
      {/* content */}
    </div>
    {/* Footer */}
    <div className="flex justify-end gap-2 p-4 border-t border-border-default">
      <button>Cancel</button>
      <button>Confirm</button>
    </div>
  </div>
</div>
```

### Empty States

Show when a list or area has no content. Use `components/ui/EmptyState.tsx`; for a failed load use
its sibling `ErrorState.tsx` (same layout, `role="alert"`, optional "Try again"):

```tsx
<div className="flex flex-col items-center justify-center py-16 text-text-muted">
  <IconComponent className="w-12 h-12 mb-4 opacity-50" />
  <p className="text-lg font-medium mb-1">No files yet</p>
  <p className="text-sm mb-4">Upload a file to get started</p>
  <button className="bg-accent hover:bg-accent-hover text-white px-4 py-2 rounded-md">
    Upload File
  </button>
</div>
```

### Loading States

```tsx
{/* Spinner — used for small inline loading */}
<div className="w-5 h-5 border-2 border-text-muted border-t-accent rounded-full animate-spin" />

{/* Skeleton — used for content placeholder */}
<div className="animate-pulse space-y-3">
  <div className="h-4 bg-surface-tertiary rounded w-3/4" />
  <div className="h-4 bg-surface-tertiary rounded w-1/2" />
  <div className="h-4 bg-surface-tertiary rounded w-5/6" />
</div>

{/* Full-page spinner */}
<div className="flex items-center justify-center h-full">
  <div className="w-8 h-8 border-2 border-text-muted border-t-accent rounded-full animate-spin" />
</div>
```

### Toast Notifications

Used for transient feedback (success, error, info). Auto-dismiss after 5 seconds.

```tsx
<div className="fixed bottom-20 right-4 z-50 flex flex-col gap-2">
  {/* Success toast */}
  <div className="bg-surface-elevated border border-success/30 rounded-lg px-4 py-3 shadow-lg
                  flex items-center gap-3 min-w-[300px]">
    <span className="text-success">✓</span>
    <span className="text-text-primary text-sm">File uploaded successfully</span>
  </div>

  {/* Error toast */}
  <div className="bg-surface-elevated border border-error/30 rounded-lg px-4 py-3 shadow-lg
                  flex items-center gap-3 min-w-[300px]">
    <span className="text-error">✕</span>
    <span className="text-text-primary text-sm">Upload failed: quota exceeded</span>
  </div>
</div>
```

Position: Bottom-right, above the PlayerBar (bottom-20 when player is visible, bottom-4 otherwise).

### Confirmation Dialog

Used before destructive actions (delete file, leave channel, etc.):

```tsx
<Modal>
  <div className="text-center p-6">
    <div className="w-12 h-12 rounded-full bg-error/10 flex items-center justify-center mx-auto mb-4">
      <TrashIcon className="w-6 h-6 text-error" />
    </div>
    <h3 className="text-lg font-semibold mb-2">Delete file?</h3>
    <p className="text-text-secondary text-sm mb-6">
      This action cannot be undone. The file will be permanently deleted.
    </p>
    <div className="flex gap-3 justify-center">
      <button className="/* secondary */">Cancel</button>
      <button className="/* danger */">Delete</button>
    </div>
  </div>
</Modal>
```

### Dropdown Menus

For a ⋯ actions menu use `components/ui/OverflowMenu.tsx` (keyboard, Escape and outside-click
handled). The markup below is what it renders:

```tsx
<div className="relative">
  <button>Trigger</button>
  {/* Dropdown panel */}
  <div className="absolute right-0 mt-1 w-48 bg-surface-elevated border border-border-default
                  rounded-lg shadow-lg py-1 z-40">
    <button className="w-full text-left px-3 py-2 text-sm text-text-primary
                       hover:bg-surface-tertiary transition-colors">
      Option 1
    </button>
    <div className="border-t border-border-default my-1" />
    <button className="w-full text-left px-3 py-2 text-sm text-error
                       hover:bg-error/10 transition-colors">
      Delete
    </button>
  </div>
</div>
```

### Badges

```tsx
{/* Notification count badge */}
<span className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5
                 bg-error text-white text-xs font-bold rounded-full">
  3
</span>

{/* Status badge */}
<span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium
                 bg-success/10 text-success">
  Online
</span>

{/* Tag badge */}
<span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs
                 bg-accent/10 text-accent border border-accent/20">
  react
</span>
```

### Breadcrumbs

Used in the Files page for folder navigation:

```tsx
<nav className="flex items-center gap-1 text-sm text-text-secondary mb-4">
  <button className="hover:text-text-primary transition-colors">Root</button>
  <span>/</span>
  <button className="hover:text-text-primary transition-colors">Documents</button>
  <span>/</span>
  <span className="text-text-primary">Reports</span>
</nav>
```

---

## Responsive Breakpoints

| Breakpoint | Width    | Behavior |
|------------|----------|----------|
| `sm`       | ≥ 640px  | Single column, compact spacing |
| `md`       | ≥ 768px  | Two-column layouts begin |
| `lg`       | ≥ 1024px | Full sidebar visible, three-column grids |
| `xl`       | ≥ 1280px | Four-column widget grids, wider content |

### Mobile Behavior (< 768px)

- **Sidebar:** Hidden, accessible via hamburger menu button in NavBar. Opens as full-height overlay.
- **PlayerBar:** Collapsed to a thin strip showing track name + play/pause. Tap to expand full controls.
- **Files:** Folder tree hidden, accessible via "Folders" button. File grid switches to single column list.
- **Chat:** Full-screen channel list OR full-screen conversation (not both). Back button to return.
- **Dashboard:** Single column stack of widgets.
- **Modals:** Full-width at bottom of screen (sheet-style).

---

## Accessibility

- All interactive elements must be keyboard-navigable (`tabIndex`, focus styles)
- Focus ring: `focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary`
- Color contrast: Text on surfaces must meet WCAG 2.1 AA (4.5:1 for normal text, 3:1 for large)
- Aria labels on icon-only buttons (`aria-label="Close"`)
- Modal focus trap: Focus stays within open modal, Escape to close
- Screen reader announcements for toast notifications (`role="alert" aria-live="polite"`)
- Reduced motion: `motion-reduce:transition-none motion-reduce:animate-none`

---

## Icon System

Use [Lucide React](https://lucide.dev/) for icons — consistent stroke-based icon set.

```tsx
import { Home, File, Music, MessageSquare, FolderOpen, Settings, Bell } from 'lucide-react';

// Standard size for navigation: w-5 h-5
// Standard size for inline: w-4 h-4
// Standard size for empty states: w-12 h-12
```

---

## Related Documents

| Document | Relationship |
|----------|-------------|
| [typescript_models.md](typescript_models.md) | TypeScript interfaces for all data flowing into components |
| [error_handling.md](error_handling.md) | How errors are displayed (toast, inline, boundary) |
| [archive/api_specification.md](archive/api_specification.md) | API endpoints that pages call |
| [websocket_protocol.md](websocket_protocol.md) | Real-time updates powering chat, notifications, stats |
