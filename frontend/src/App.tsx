import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { lazy, Suspense, type ReactNode } from 'react';
import { ThemeProvider } from './context/ThemeContext.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { WebSocketProvider } from './context/WebSocketContext.tsx';
import { NotificationProvider } from './context/NotificationContext.tsx';
import { PresenceProvider } from './context/PresenceContext.tsx';
import { ChatUnreadProvider } from './context/ChatUnreadContext.tsx';
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx';
import { NotificationToast } from './components/common/NotificationToast.tsx';
import { useAuth } from './hooks/useAuth.ts';
import { Spinner } from './components/common/Spinner.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { SignupPage } from './pages/SignupPage.tsx';
import { PlayerProvider } from './context/PlayerContext.tsx';
import { ChatProvider } from './context/ChatContext.tsx';
import { AssistantProvider } from './context/AssistantContext.tsx';
import { MOVED_TO_SETTINGS } from './components/settings/settingsTabs.ts';
import { MovedToSettings } from './components/settings/MovedToSettings.tsx';

// Every page after sign-in loads on first visit (fix list 49), so the first download stays
// small: the calculator, PDF preview, library and assistant pages are large on their own.
const DashboardPage = lazy(() => import('./pages/DashboardPage.tsx').then((m) => ({ default: m.DashboardPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage.tsx').then((m) => ({ default: m.ProfilePage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })));
const ActivityPage = lazy(() => import('./pages/ActivityPage.tsx').then((m) => ({ default: m.ActivityPage })));
const PublicProfilePage = lazy(() => import('./pages/PublicProfilePage.tsx').then((m) => ({ default: m.PublicProfilePage })));
const FilesPage = lazy(() => import('./pages/FilesPage.tsx').then((m) => ({ default: m.FilesPage })));
const CalculatorPage = lazy(() => import('./pages/CalculatorPage.tsx').then((m) => ({ default: m.CalculatorPage })));
const NotesPage = lazy(() => import('./pages/NotesPage.tsx').then((m) => ({ default: m.NotesPage })));
const PhotosPage = lazy(() => import('./pages/PhotosPage.tsx').then((m) => ({ default: m.PhotosPage })));
const CalendarPage = lazy(() => import('./pages/CalendarPage.tsx').then((m) => ({ default: m.CalendarPage })));
const ChatPage = lazy(() => import('./pages/ChatPage.tsx').then((m) => ({ default: m.ChatPage })));
const MediaPlayerPage = lazy(() => import('./pages/MediaPlayerPage.tsx').then((m) => ({ default: m.MediaPlayerPage })));
const PlaylistsPage = lazy(() => import('./pages/PlaylistsPage.tsx').then((m) => ({ default: m.PlaylistsPage })));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage.tsx').then((m) => ({ default: m.ProjectsPage })));
const SearchPage = lazy(() => import('./pages/SearchPage.tsx').then((m) => ({ default: m.SearchPage })));
const AssistantPage = lazy(() => import('./pages/AssistantPage.tsx').then((m) => ({ default: m.AssistantPage })));
const GamePlayPage = lazy(() => import('./pages/GamePlayPage.tsx').then((m) => ({ default: m.GamePlayPage })));
const LibraryPage = lazy(() => import('./pages/LibraryPage.tsx').then((m) => ({ default: m.LibraryPage })));

function RequireAuth({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useAuth();

  if (isLoading) return <Spinner fullScreen />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;

  return children;
}

function AuthenticatedLayout() {
  return (
    <RequireAuth>
      <WebSocketProvider>
        <ChatUnreadProvider>
          <NotificationProvider>
            <PresenceProvider>
              <NotificationToast />
              {/* The header panel's unsaved assistant chat (F-30); /assistant keeps saved ones. */}
              <AssistantProvider>
                <Suspense fallback={<Spinner fullScreen />}>
                  <Outlet />
                </Suspense>
              </AssistantProvider>
            </PresenceProvider>
          </NotificationProvider>
        </ChatUnreadProvider>
      </WebSocketProvider>
    </RequireAuth>
  );
}

function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <PlayerProvider>
          <ErrorBoundary>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route element={<AuthenticatedLayout />}>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/profile/:id?" element={<ProfilePage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/activity" element={<ActivityPage />} />
              <Route path="/files/:folderId?" element={<FilesPage />} />
              <Route path="/calculator" element={<CalculatorPage />} />
              <Route path="/notes/:noteId?" element={<NotesPage />} />
              <Route path="/photos" element={<PhotosPage />} />
              <Route path="/calendar/:eventId?" element={<CalendarPage />} />
              <Route path="/chat/:channelId?" element={<ChatProvider><ChatPage /></ChatProvider>} />
              <Route path="/u/:username" element={<PublicProfilePage />} />
              <Route path="/media/:fileId" element={<MediaPlayerPage />} />
              <Route path="/music/:playlistId?" element={<PlaylistsPage />} />
              <Route path="/search" element={<SearchPage />} />
              {/* Offline library inside Forge (F-40); kiwix-serve answers at /kiwix/. */}
              <Route path="/library/*" element={<LibraryPage />} />
              <Route path="/projects/:projectId?" element={<ProjectsPage />} />
              {/* A project's game inside the Forge frame (fix item 80). */}
              <Route path="/projects/:projectId/play" element={<GamePlayPage />} />
              <Route path="/assistant" element={<AssistantPage />} />
              <Route path="/assistant/c/:conversationId" element={<AssistantPage />} />
              {/* Pages that moved into Settings (fix item 57): old links land on the right tab. */}
              {MOVED_TO_SETTINGS.map(([path, tab]) => (
                <Route
                  key={path}
                  path={path}
                  element={<MovedToSettings tab={tab} />}
                />
              ))}
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </ErrorBoundary>
          </PlayerProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

export default App;
