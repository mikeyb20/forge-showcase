import { useCallback, useEffect, useState } from 'react';
import { ListMusic, Music, X } from 'lucide-react';
import { playlistsApi } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { Spinner } from '../common/Spinner.tsx';
import type { PlaylistSummary } from '@forge/sdk';

interface AddToPlaylistPickerProps {
  fileId: number;
  onClose: () => void;
}

export function AddToPlaylistPicker({ fileId, onClose }: AddToPlaylistPickerProps) {
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPlaylists = useCallback(async () => {
    setLoading(true);
    try {
      const data = await playlistsApi.list();
      setPlaylists(data);
    } catch (e) {
      logger.warn('media', 'Failed to load playlists', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPlaylists();
  }, [loadPlaylists]);

  const handleAdd = async (playlistId: number) => {
    setAdding(playlistId);
    setError(null);
    try {
      await playlistsApi.addTrack(playlistId, fileId);
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('400') || msg.toLowerCase().includes('already') || msg.toLowerCase().includes('duplicate')) {
        setError('Already in this playlist');
      } else {
        setError('Failed to add track');
      }
      logger.warn('media', 'Failed to add track to playlist', e);
    } finally {
      setAdding(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-surface-primary border border-border-default rounded-lg shadow-xl w-full max-w-sm mx-4">
        <div className="flex items-center justify-between p-4 border-b border-border-default">
          <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
            <ListMusic size={20} /> Add to Playlist
          </h2>
          <button onClick={onClose} className="p-1 hover:bg-surface-secondary rounded">
            <X size={20} className="text-text-muted" />
          </button>
        </div>

        <div className="p-4">
          {error && (
            <p className="text-sm text-error mb-3">{error}</p>
          )}

          {loading ? (
            <div className="flex justify-center py-8">
              <Spinner size="sm" />
            </div>
          ) : playlists.length === 0 ? (
            <p className="text-sm text-text-muted text-center py-6">
              No playlists yet. Create one from the Music page.
            </p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {playlists.map((playlist) => (
                <button
                  key={playlist.id}
                  onClick={() => handleAdd(playlist.id)}
                  disabled={adding !== null}
                  className="flex items-center gap-3 w-full py-2 px-3 bg-surface-secondary rounded-md hover:bg-surface-secondary/70 disabled:opacity-50 text-left"
                >
                  <Music size={16} className="text-text-muted shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-text-primary truncate">{playlist.name}</p>
                    <p className="text-xs text-text-muted">{playlist.track_count} track{playlist.track_count !== 1 ? 's' : ''}</p>
                  </div>
                  {adding === playlist.id && <Spinner size="sm" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end p-4 border-t border-border-default">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-text-secondary hover:bg-surface-secondary rounded-md"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
