# Frontend Reference

## Stack Versions

- **React 19** (`react@^19.2.0`)
- **Tailwind CSS 4** (`tailwindcss@^4.1.18`, via `@tailwindcss/vite` plugin — no `tailwind.config.js`)
- **Vite 7** (`vite@^7.2.4`)
- **TypeScript 5.9**

## Vite Config

```typescript
// vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 3000,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/ws': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
  },
})
```

## Component Architecture

```
Pages (route-level)
    └── Feature Components (domain-specific)
        └── Common Components (reusable UI primitives)
            └── Layout Components (app shell, nav, sidebar)
```

### Pages

Route-level components. Each page fetches its own data and composes feature components:

```typescript
// pages/FilesPage.tsx
function FilesPage() {
  const [folderId, setFolderId] = useState<number | null>(null);

  return (
    <AppShell>
      <div className="flex h-full">
        <FolderTree onSelect={setFolderId} />
        <FileBrowser folderId={folderId} />
      </div>
    </AppShell>
  );
}
```

### Feature Components

Domain-specific components grouped by feature:

```
components/
  auth/         LoginForm, SignupForm
  profile/      ProfileCard, ProfileEditor, AvatarUpload, ActivityFeed
  files/        FileBrowser, FileGrid, FileRow, UploadModal, ShareDialog, VersionHistory, FolderTree
  media/        AudioPlayer, VideoPlayer, PlaylistPanel, NowPlayingBar, TrackRow, QueuePanel
  chat/         ChannelList, ChannelHeader, MessageList, MessageBubble, MessageInput, TypingIndicator
  projects/     ProjectCard, ProjectGrid, ProjectDetail, ProjectEditor, ReadmeViewer
  dashboard/    WidgetGrid, WeatherWidget, StatsWidget, RSSWidget, ActivityWidget, CalendarWidget
```

### Common Components

Reusable UI primitives:

```
components/common/
  Button.tsx          — Primary, secondary, danger, ghost variants
  Modal.tsx           — Overlay dialog with close button
  InfiniteScroll.tsx  — Intersection observer wrapper for pagination
  ThemeToggle.tsx     — Dark/light/system switch
  Spinner.tsx         — Loading indicator
  Avatar.tsx          — User avatar with fallback initials
  Dropdown.tsx        — Dropdown menu
  Input.tsx           — Styled input with label and error
  Badge.tsx           — Notification count badge
  Toast.tsx           — Toast notification popup
  ConfirmDialog.tsx   — Confirmation modal for destructive actions
```

### Layout Components

```
components/layout/
  AppShell.tsx      — Full app layout: NavBar → flex(sidebar + main) → PlayerBar
  NavBar.tsx        — Top navigation with user menu, notifications, theme toggle
  Sidebar.tsx       — Left sidebar with navigation links

components/media/
  PlayerBar.tsx     — Persistent audio player bar (rendered inside AppShell, returns null when no track)
  NowPlaying.tsx    — Cover art + title + artist display (left section of PlayerBar)
  AudioPlayer.tsx   — wavesurfer.js waveform visualization (center section of PlayerBar)
```

## State Management via React Context

### AuthContext

```typescript
interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

interface AuthContextValue extends AuthState {
  login: (username: string, password: string) => Promise<void>;
  signup: (data: SignupData) => Promise<void>;
  logout: () => Promise<void>;
  updateUser: (data: Partial<User>) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    isAuthenticated: false,
    isLoading: true,
  });

  // On mount, try to refresh token (restores session after page reload)
  useEffect(() => {
    (async () => {
      try {
        const { accessToken, user } = await authApi.refresh();
        apiClient.setAccessToken(accessToken);
        setState({ user, isAuthenticated: true, isLoading: false });
      } catch {
        setState({ user: null, isAuthenticated: false, isLoading: false });
      }
    })();
  }, []);

  const login = async (username: string, password: string) => {
    const { accessToken, user } = await authApi.login(username, password);
    apiClient.setAccessToken(accessToken);
    setState({ user, isAuthenticated: true, isLoading: false });
  };

  const signup = async (data: SignupData) => {
    const { accessToken, user } = await authApi.signup(data);
    apiClient.setAccessToken(accessToken);
    setState({ user, isAuthenticated: true, isLoading: false });
  };

  const logout = async () => {
    await authApi.logout();
    apiClient.clearAccessToken();
    setState({ user: null, isAuthenticated: false, isLoading: false });
  };

  const updateUser = (data: Partial<User>) => {
    setState(prev => ({
      ...prev,
      user: prev.user ? { ...prev.user, ...data } : null,
    }));
  };

  return (
    <AuthContext.Provider value={{ ...state, login, signup, logout, updateUser }}>
      {children}
    </AuthContext.Provider>
  );
}

function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
```

### WebSocketContext

```typescript
interface WebSocketContextValue {
  isConnected: boolean;
  subscribe: (type: string, handler: (data: any) => void) => () => void;
  send: (message: object) => void;
}

// See websocket.md for full useWebSocket implementation
```

**Key implementation details:**
- WebSocket URL uses same origin (`window.location.host`) in both dev and production — Vite proxies `/ws` to `:8080` in dev mode
- On missing token, provider attempts `refreshAccessToken()` before giving up
- Every 3rd reconnect failure triggers a token refresh in case the token expired
- `disposed` flag prevents stale callbacks from reconnecting after unmount

### ChatContext

Chat messages are automatically refetched in two scenarios:
- **Tab visibility change:** When the user switches back to the tab, messages for the active channel are refetched (debounced to 5s minimum interval)
- **WebSocket reconnect:** When the WebSocket reconnects after a disconnect, the active channel's messages are refetched to fill any gap

### PlayerContext

```typescript
// context/PlayerContext.tsx
interface PlayerContextValue {
  currentTrack: Track | null;
  queue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  audioRef: React.RefObject<HTMLAudioElement>;

  playTrack: (track: Track, trackQueue?: Track[]) => void;
  playFiles: (files: FileRecord[], startIndex: number) => void;
  nextTrack: () => void;
  prevTrack: () => void;
  togglePlay: () => void;
  seekTo: (time: number) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
}

// PlayerProvider wraps entire app inside AuthProvider
// Uses useMediaPlayer hook internally for HTMLAudioElement management
// usePlayer() hook for consuming context (throws if used outside provider)
```

**Key implementation details:**
- `useMediaPlayer` hook manages `HTMLAudioElement` in a ref, exposes `audioRef` (not `.current`) to satisfy `react-hooks/refs` lint rule
- `setOnTrackEnded` callback setter pattern avoids `react-hooks/immutability` lint error
- `useCallback` deps use whole `player` object (not destructured) to satisfy React Compiler `preserve-manual-memoization` rule
- Volume/mute persisted via `useLocalStorage` (`forge_player_volume`, `forge_player_muted`)
- `prevTrack` restarts current track if >3s in, otherwise goes to previous
- Queue wraps around (last track → first, first track → last)
- Keyboard shortcuts skip `input`/`textarea`/`contentEditable` elements

### ThemeContext

```typescript
type Theme = 'dark' | 'light' | 'system';

interface ThemeContextValue {
  theme: Theme;
  resolvedTheme: 'dark' | 'light'; // Actual applied theme
  setTheme: (theme: Theme) => void;
}

function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    return (localStorage.getItem('theme') as Theme) || 'system';
  });

  const resolvedTheme = useMemo(() => {
    if (theme !== 'system') return theme;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }, [theme]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolvedTheme === 'dark');
    localStorage.setItem('theme', theme);
  }, [theme, resolvedTheme]);

  // Listen for system theme changes
  useEffect(() => {
    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => setThemeState('system'); // Triggers re-render
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [theme]);

  const setTheme = (newTheme: Theme) => {
    setThemeState(newTheme);
    // Also persist to server
    apiClient.put('/api/users/me', { theme_pref: newTheme }).catch(() => {});
  };

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}
```

## ApiClient Class

```typescript
class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

class ApiClient {
  private accessToken: string | null = null;
  private refreshPromise: Promise<void> | null = null;

  setAccessToken(token: string) { this.accessToken = token; }
  clearAccessToken() { this.accessToken = null; }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (this.accessToken) headers['Authorization'] = `Bearer ${this.accessToken}`;

    let response = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'include',
    });

    // Auto-refresh on 401 (but not for auth endpoints)
    if (response.status === 401 && this.accessToken && !path.startsWith('/api/auth/')) {
      await this.refreshAccessToken();
      headers['Authorization'] = `Bearer ${this.accessToken}`;
      response = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined, credentials: 'include' });
    }

    if (!response.ok) {
      const err = await response.json().catch(() => ({ error: response.statusText }));
      throw new ApiError(response.status, err.error || response.statusText);
    }

    if (response.status === 204) return undefined as T;
    return response.json();
  }

  private async refreshAccessToken(): Promise<void> {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = (async () => {
      try {
        const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
        if (!res.ok) { this.accessToken = null; throw new Error('Session expired'); }
        const data = await res.json();
        this.accessToken = data.accessToken;
      } finally {
        this.refreshPromise = null;
      }
    })();
    return this.refreshPromise;
  }

  get<T>(path: string) { return this.request<T>('GET', path); }
  post<T>(path: string, body?: unknown) { return this.request<T>('POST', path, body); }
  put<T>(path: string, body?: unknown) { return this.request<T>('PUT', path, body); }
  del<T>(path: string) { return this.request<T>('DELETE', path); }
  patch<T>(path: string, body?: unknown) { return this.request<T>('PATCH', path, body); }
}

export const apiClient = new ApiClient();
```

## Feature API Modules

One module per feature domain:

```typescript
// api/files.ts
import { apiClient } from './client';

export const filesApi = {
  upload: (file: File, folderId?: number, onProgress?: (pct: number) => void) => {
    // Use XHR for progress tracking (fetch doesn't support upload progress)
    return new Promise<FileRecord>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const formData = new FormData();
      formData.append('file', file);
      if (folderId) formData.append('folderId', String(folderId));

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(JSON.parse(xhr.responseText));
        } else {
          reject(new Error(xhr.responseText));
        }
      };

      xhr.onerror = () => reject(new Error('Upload failed'));
      xhr.open('POST', '/api/files/upload');
      // Access token is in memory — must set manually for XHR
      const token = (apiClient as any).accessToken;
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.withCredentials = true;
      xhr.send(formData);
    });
  },

  getMetadata: (fileId: number) =>
    apiClient.get<FileRecord>(`/api/files/${fileId}`),

  download: (fileId: number) => {
    // Trigger browser download
    const token = (apiClient as any).accessToken;
    const a = document.createElement('a');
    a.href = `/api/files/${fileId}/download?token=${token}`;
    a.download = '';
    a.click();
  },

  getVersions: (fileId: number) =>
    apiClient.get<FileVersion[]>(`/api/files/${fileId}/versions`),

  deleteFile: (fileId: number) =>
    apiClient.del(`/api/files/${fileId}`),
};
```

## React Router Setup

```tsx
// App.tsx — actual structure
function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <PlayerProvider>
          <ErrorBoundary>
          <Routes>
            {/* Public routes */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/u/:username" element={<RequireAuth><PublicProfilePage /></RequireAuth>} />

            {/* Protected routes — each wrapped with RequireAuth */}
            <Route path="/" element={<RequireAuth><DashboardPage /></RequireAuth>} />
            <Route path="/profile/:id?" element={<RequireAuth><ProfilePage /></RequireAuth>} />
            <Route path="/files/:folderId?" element={<RequireAuth><FilesPage /></RequireAuth>} />
            <Route path="/settings" element={<RequireAuth><SettingsPage /></RequireAuth>} />
            <Route path="/activity" element={<RequireAuth><ActivityPage /></RequireAuth>} />
            <Route path="/chat/:channelId?" element={
              <RequireAuth><ChatProvider><ChatPage /></ChatProvider></RequireAuth>
            } />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </ErrorBoundary>
          </PlayerProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

// PlayerProvider wraps entire app — player bar persists across navigation
// WebSocketProvider wraps all authenticated pages (inside AuthenticatedApp)
// ChatProvider wraps only ChatPage — manages chat-specific state
// PlayerBar rendered inside AppShell (layout component), not in App.tsx
// StrictMode is disabled (removed from main.tsx) to avoid WS double-connect issues
```

## Theme Implementation

### Tailwind 4 CSS-Based Theme

Tailwind 4 replaces `tailwind.config.js` with CSS-based configuration via `@theme`. No config file needed — all customization lives in `index.css`.

```css
/* index.css */
@import 'tailwindcss';

@theme {
  /* Custom colors — usable as bg-accent, text-surface-primary, etc. */
  --color-accent: #3b82f6;
  --color-accent-hover: #2563eb;
  --color-accent-muted: #3b82f620;

  --color-surface-primary: #0f1117;
  --color-surface-secondary: #161922;
  --color-surface-tertiary: #1e2130;
  --color-surface-elevated: #252837;

  --color-text-primary: #f0f1f3;
  --color-text-secondary: #9ca3af;
  --color-text-muted: #6b7280;

  --color-border-default: #2a2d3a;
  --color-border-subtle: #1f2230;
  --color-border-focus: #3b82f6;

  --color-success: #22c55e;
  --color-warning: #f59e0b;
  --color-error: #ef4444;
  --color-info: #3b82f6;
}

/* Light theme override — dark is the default */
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
}
```

See [ui_design_guide.md](../../../../docs/ui_design_guide.md) for the complete design token reference.

## Key Patterns

### Infinite Scroll Hook

```typescript
function useInfiniteScroll<T>(
  fetchFn: (cursor?: string) => Promise<{ data: T[]; cursor?: string }>,
  deps: any[] = []
) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const observerRef = useRef<IntersectionObserver>();
  const sentinelRef = useRef<HTMLDivElement>(null);

  const loadMore = useCallback(async () => {
    if (isLoading || !hasMore) return;
    setIsLoading(true);
    try {
      const result = await fetchFn(cursor);
      setItems(prev => [...prev, ...result.data]);
      setCursor(result.cursor);
      setHasMore(!!result.cursor);
    } finally {
      setIsLoading(false);
    }
  }, [cursor, isLoading, hasMore, fetchFn]);

  // Reset on dependency change
  useEffect(() => {
    setItems([]);
    setCursor(undefined);
    setHasMore(true);
  }, deps);

  // Initial load
  useEffect(() => {
    if (items.length === 0 && hasMore) loadMore();
  }, [items.length, hasMore]);

  // Intersection observer for infinite scroll
  useEffect(() => {
    if (observerRef.current) observerRef.current.disconnect();
    observerRef.current = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) loadMore();
    });
    if (sentinelRef.current) observerRef.current.observe(sentinelRef.current);
    return () => observerRef.current?.disconnect();
  }, [loadMore]);

  return { items, isLoading, hasMore, sentinelRef, setItems };
}

// Usage
function ActivityFeed({ userId }: { userId: number }) {
  const { items, isLoading, sentinelRef } = useInfiniteScroll(
    (cursor) => apiClient.get(`/api/users/${userId}/activity?cursor=${cursor || ''}&limit=20`),
    [userId]
  );

  return (
    <div>
      {items.map(activity => <ActivityItem key={activity.id} activity={activity} />)}
      {isLoading && <Spinner />}
      <div ref={sentinelRef} /> {/* Invisible sentinel element */}
    </div>
  );
}
```

### Optimistic Updates for Chat

```typescript
function useChatMessages(channelId: number) {
  const [messages, setMessages] = useState<Message[]>([]);
  const { send, subscribe } = useWebSocket();

  // Subscribe to new messages
  useEffect(() => {
    return subscribe('chat:message', (data) => {
      if (data.channelId !== channelId) return;
      setMessages(prev => [...prev, data.message]);
    });
  }, [channelId]);

  const sendMessage = (content: string) => {
    const tempId = crypto.randomUUID();

    // Optimistic: add message immediately with pending state
    const optimistic: Message = {
      id: -1, // Temporary ID
      tempId,
      senderId: currentUserId,
      content,
      createdAt: new Date().toISOString(),
      isPending: true,
    };
    setMessages(prev => [...prev, optimistic]);

    // Send via WebSocket
    send({ type: 'chat:send', channelId, content, tempId });
  };

  // Handle server acknowledgment
  useEffect(() => {
    return subscribe('chat:ack', (data) => {
      setMessages(prev => prev.map(msg =>
        msg.tempId === data.tempId
          ? { ...msg, id: data.messageId, isPending: false }
          : msg
      ));
    });
  }, []);

  return { messages, sendMessage };
}
```

### File Upload with Progress

```typescript
function UploadModal({ folderId, onClose }: Props) {
  const [files, setFiles] = useState<UploadFile[]>([]);

  const handleFiles = (fileList: FileList) => {
    Array.from(fileList).forEach(file => {
      const upload: UploadFile = {
        file,
        progress: 0,
        status: 'pending',
      };
      setFiles(prev => [...prev, upload]);

      filesApi.upload(file, folderId, (progress) => {
        setFiles(prev => prev.map(f =>
          f.file === file ? { ...f, progress, status: 'uploading' } : f
        ));
      })
      .then(() => {
        setFiles(prev => prev.map(f =>
          f.file === file ? { ...f, progress: 100, status: 'complete' } : f
        ));
      })
      .catch(err => {
        setFiles(prev => prev.map(f =>
          f.file === file ? { ...f, status: 'error', error: err.message } : f
        ));
      });
    });
  };

  return (
    <Modal onClose={onClose}>
      <DropZone onDrop={handleFiles} />
      {files.map(f => (
        <UploadRow key={f.file.name} file={f} />
      ))}
    </Modal>
  );
}
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| Page refresh loses auth | Access token in memory is lost | Auto-refresh on mount via `AuthProvider` useEffect |
| Multiple 401 refresh requests | Concurrent API calls all fail and each triggers refresh | Deduplicate refresh promises in ApiClient |
| WebSocket won't connect after login | Token not available when WS tries to connect | Make WS connection depend on accessToken in useEffect |
| Theme flashes on load | Class not set before React hydrates | Set `dark` class in `<script>` in index.html before React loads |
| Infinite scroll triggers too often | Sentinel element always in viewport | Only observe sentinel when there's data loaded |
| Upload progress jumps from 0 to 100 | Using fetch (no upload progress) | Use XHR for upload progress tracking |
| Chat messages duplicated | Adding message both optimistically and from WS broadcast | Filter out own messages from WS broadcast, or deduplicate by tempId |
| React re-renders entire tree on WS message | Context value changes trigger all consumers | Split contexts by concern; use selectors or memo |
| Messages missing after tab switch | WS may have dropped messages while tab was inactive | ChatContext refetches on `visibilitychange` event (5s debounce) |
| Messages missing after WS reconnect | Gap between disconnect and reconnect | ChatContext refetches active channel on `isConnected` transition |
| WS connects to wrong port in dev | Hardcoded `:8080` host for dev mode | Use same-origin URL; Vite proxy handles `/ws` routing to backend |
