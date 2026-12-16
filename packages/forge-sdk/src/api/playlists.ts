import { getApiClient } from '../configure.ts';
import type { PlaylistSummary, PlaylistWithTracks } from '../types/media.ts';

export const playlistsApi = {
  list(): Promise<PlaylistSummary[]> {
    return getApiClient().get('/api/v1/playlists');
  },

  create(name: string, isShared = false): Promise<PlaylistSummary> {
    return getApiClient().post('/api/v1/playlists', { name, is_shared: isShared });
  },

  get(id: number): Promise<PlaylistWithTracks> {
    return getApiClient().get(`/api/v1/playlists/${id}`);
  },

  update(id: number, data: { name?: string; is_shared?: boolean; track_order?: number[] }): Promise<PlaylistWithTracks> {
    return getApiClient().put(`/api/v1/playlists/${id}`, data);
  },

  remove(id: number): Promise<void> {
    return getApiClient().del(`/api/v1/playlists/${id}`);
  },

  addTrack(playlistId: number, fileId: number, position?: number): Promise<PlaylistWithTracks> {
    return getApiClient().post(`/api/v1/playlists/${playlistId}/tracks`, {
      file_id: fileId,
      ...(position !== undefined && { position }),
    });
  },

  removeTrack(playlistId: number, fileId: number): Promise<void> {
    return getApiClient().del(`/api/v1/playlists/${playlistId}/tracks/${fileId}`);
  },
};
