import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Plus, Globe, Library } from 'lucide-react';
import { AppShell } from '../components/layout/AppShell.tsx';
import { PlaylistView } from '../components/media/PlaylistView.tsx';
import { PlaylistDialog } from '../components/media/PlaylistDialog.tsx';
import { LibraryView } from '../components/media/LibraryView.tsx';
import { coverKey, playlistsApi } from '@forge/sdk';
import { useCoverShades } from '@forge/sdk-react';
import { CoverTile } from '../components/ui/CoverTile.tsx';
import { ErrorState } from '../components/ui/ErrorState.tsx';
import { Button } from '../components/ui/Button.tsx';
import { logger } from '../utils/logger.ts';
import { playlistErrorText } from './playlistError.ts';
import type { PlaylistSummary, PlaylistWithTracks } from '@forge/sdk';

export function PlaylistsPage() {
  const { playlistId } = useParams<{ playlistId?: string }>();
  const navigate = useNavigate();

  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [activePlaylist, setActivePlaylist] = useState<PlaylistWithTracks | null>(null);
  // Fix 65: a playlist that can't be opened (someone else's private one, deleted, server
  // down) shows an error instead of "Loading..." forever.
  const [playlistError, setPlaylistError] = useState<{ title: string; description: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const { shades, setShade } = useCoverShades('playlist', playlists.map((p) => coverKey(p)));
  const [dialogOpen, setDialogOpen] = useState(false);

  // Load playlist list
  useEffect(() => {
    let cancelled = false;
    playlistsApi.list().then((data) => {
      if (!cancelled) {
        setPlaylists(data);
        setLoading(false);
      }
    }).catch((e) => {
      logger.warn('media', 'Failed to load playlists', e);
      if (!cancelled) {
        setListError("Couldn't load your playlists.");
        setLoading(false);
      }
    });
    return () => { cancelled = true; };
  }, []);

  // Load active playlist when URL changes
  const parsedPlaylistId = playlistId ? parseInt(playlistId, 10) : null;
  const validPlaylistId = parsedPlaylistId !== null && !isNaN(parsedPlaylistId) ? parsedPlaylistId : null;

  // Clear active playlist synchronously during render when ID becomes null
  // (React-recommended "adjust state during rendering" pattern)
  const [prevPlaylistId, setPrevPlaylistId] = useState(validPlaylistId);
  if (validPlaylistId !== prevPlaylistId) {
    setPrevPlaylistId(validPlaylistId);
    setPlaylistError(null);
    setActivePlaylist(null);
  }

  useEffect(() => {
    if (validPlaylistId === null) return;

    let cancelled = false;
    playlistsApi.get(validPlaylistId).then((data) => {
      if (!cancelled) setActivePlaylist(data);
    }).catch((e) => {
      logger.warn('media', 'Failed to load playlist', e);
      if (cancelled) return;
      setActivePlaylist(null);
      setPlaylistError(playlistErrorText(e));
    });
    return () => { cancelled = true; };
  }, [validPlaylistId, reloadKey]);

  const handleCreate = useCallback(async (name: string, isShared: boolean) => {
    try {
      const created = await playlistsApi.create(name, isShared);
      setPlaylists((prev) => [created, ...prev]);
      setDialogOpen(false);
      navigate(`/music/${created.id}`);
    } catch (e) {
      logger.warn('media', 'Failed to create playlist', e);
    }
  }, [navigate]);

  const handleSelect = useCallback((id: number) => {
    navigate(`/music/${id}`);
  }, [navigate]);

  const handleUpdate = useCallback((updated: PlaylistWithTracks) => {
    setActivePlaylist(updated);
    setPlaylists((prev) =>
      prev.map((p) =>
        p.id === updated.id
          ? { ...p, name: updated.name, is_shared: updated.is_shared, track_count: updated.track_count }
          : p,
      ),
    );
  }, []);

  const handleDelete = useCallback((id: number) => {
    setPlaylists((prev) => prev.filter((p) => p.id !== id));
    setActivePlaylist(null);
    navigate('/music', { replace: true });
  }, [navigate]);

  const activeId = playlistId ? parseInt(playlistId, 10) : null;

  return (
    <AppShell>
      <div className="flex h-full">
        {/* Playlist sidebar */}
        <div className="w-60 flex-shrink-0 bg-surface-secondary border-r border-border-default overflow-y-auto hidden md:flex flex-col">
          <div className="px-3 py-3 border-b border-border-default flex items-center justify-between">
            <h2 className="text-sm font-semibold text-text-primary">Playlists</h2>
            <button
              onClick={() => setDialogOpen(true)}
              className="p-1 rounded hover:bg-surface-tertiary text-text-muted hover:text-text-primary transition-colors"
              title="New playlist"
            >
              <Plus size={18} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto">
            <button
              onClick={() => navigate('/music')}
              className={`w-full text-left px-3 py-2.5 border-b border-border-default transition-colors flex items-center gap-2 ${
                validPlaylistId === null
                  ? 'bg-accent-muted text-accent'
                  : 'text-text-primary hover:bg-surface-tertiary'
              }`}
            >
              <Library size={14} className="shrink-0" />
              <span className="text-sm font-medium">Library</span>
            </button>
            {loading ? (
              <div className="p-4 text-sm text-text-muted" role="status">Loading playlists…</div>
            ) : listError ? (
              <div className="p-4 text-sm text-text-muted" role="alert">{listError}</div>
            ) : playlists.length === 0 ? (
              <div className="p-4 text-sm text-text-muted">No playlists yet</div>
            ) : (
              playlists.map((pl) => (
                <button
                  key={pl.id}
                  onClick={() => handleSelect(pl.id)}
                  className={`w-full text-left px-3 py-2.5 border-b border-border-default transition-colors ${
                    activeId === pl.id
                      ? 'bg-accent-muted text-accent'
                      : 'text-text-primary hover:bg-surface-tertiary'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <CoverTile
                      type="playlist"
                      name={pl.name}
                      shade={shades[coverKey(pl)]}
                      showType={false}
                      className="w-9 rounded-md"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="text-sm truncate">{pl.name}</span>
                        {pl.is_shared && <Globe size={12} className="shrink-0 text-text-muted" />}
                      </span>
                      <span className="block text-xs text-text-muted">
                        {pl.track_count} {pl.track_count === 1 ? 'track' : 'tracks'}
                      </span>
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Main area */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Phone width: the sidebar is hidden, so offer Library + playlists as chips. */}
          <div className="md:hidden flex gap-2 overflow-x-auto px-4 pt-3 pb-1">
            <button
              onClick={() => navigate('/music')}
              className={`shrink-0 min-h-9 px-3 rounded-full text-sm ${validPlaylistId === null ? 'bg-accent text-on-accent' : 'bg-surface-secondary text-text-secondary border border-border-subtle'}`}
            >
              Library
            </button>
            {playlists.map((pl) => (
              <button
                key={pl.id}
                onClick={() => handleSelect(pl.id)}
                className={`shrink-0 min-h-9 px-3 rounded-full text-sm ${activeId === pl.id ? 'bg-accent text-on-accent' : 'bg-surface-secondary text-text-secondary border border-border-subtle'}`}
              >
                {pl.name}
              </button>
            ))}
            <button
              onClick={() => setDialogOpen(true)}
              aria-label="New playlist"
              className="shrink-0 min-h-9 w-9 rounded-full bg-surface-secondary text-text-secondary border border-border-subtle flex items-center justify-center"
            >
              <Plus size={16} />
            </button>
          </div>
          {validPlaylistId === null ? (
            <LibraryView />
          ) : activePlaylist ? (
            <PlaylistView
              playlist={activePlaylist}
              onUpdate={handleUpdate}
              onDelete={handleDelete}
              shade={shades[coverKey(activePlaylist)]}
              onRepick={(sh) => setShade(coverKey(activePlaylist), sh)}
            />
          ) : playlistError ? (
            <ErrorState
              title={playlistError.title}
              description={playlistError.description}
              onRetry={() => { setPlaylistError(null); setReloadKey((k) => k + 1); }}
              action={
                <Button variant="ghost" onClick={() => navigate('/music')}>
                  Back to Library
                </Button>
              }
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-text-muted">
              Loading...
            </div>
          )}
        </div>
      </div>

      <PlaylistDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSave={handleCreate}
      />
    </AppShell>
  );
}
