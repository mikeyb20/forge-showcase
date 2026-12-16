import { getApiClient } from '../configure.ts';
import type {
  LibraryTracksResponse,
  MediaMetadataResponse,
  PlaylistTrackInfo,
  Track,
  VisualTrackResponse,
} from '../types/media.ts';
import type { FileRecord } from '../types/file.ts';

export function isAudioFile(file: FileRecord): boolean {
  return file.mime_type?.startsWith('audio/') ?? false;
}

export function isVideoFile(file: FileRecord): boolean {
  return file.mime_type?.startsWith('video/') ?? false;
}

export const mediaApi = {
  /** The caller's audio files with tag metadata, newest first, cursor-paginated. */
  listTracks(
    cursor?: { created_at: string; id: number },
    limit?: number,
  ): Promise<LibraryTracksResponse> {
    const params = new URLSearchParams();
    if (cursor) {
      params.set('cursor_created_at', cursor.created_at);
      params.set('cursor_id', String(cursor.id));
    }
    if (limit) params.set('limit', String(limit));
    const q = params.toString();
    return getApiClient().get(`/api/v1/media/tracks${q ? `?${q}` : ''}`);
  },

  getMetadata(fileId: number): Promise<MediaMetadataResponse> {
    return getApiClient().get(`/api/v1/media/${fileId}/metadata`);
  },

  /** Precomputed spectrum for the phone visualizer. 503 when the server can't make one. */
  getVisual(fileId: number): Promise<VisualTrackResponse> {
    return getApiClient().get(`/api/v1/media/${fileId}/visual`);
  },

  streamUrl(fileId: number): string {
    const client = getApiClient();
    const token = client.getUrlToken();
    return `${client.getBaseUrl()}/api/v1/media/${fileId}/stream${token ? `?token=${token}` : ''}`;
  },

  /**
   * Build a stream URL with a freshly-validated access token. Awaits
   * `ApiClient.ensureFreshToken()` so the embedded `?token=...` param is not
   * already past its expiry — important for long-running mobile playback
   * where the next track may load minutes after the queue was built.
   */
  async getStreamUrl(fileId: number): Promise<string> {
    const client = getApiClient();
    await client.ensureFreshToken();
    return mediaApi.streamUrl(fileId);
  },

  coverUrl(fileId: number): string {
    const client = getApiClient();
    const token = client.getUrlToken();
    return `${client.getBaseUrl()}/api/v1/media/${fileId}/cover${token ? `?token=${token}` : ''}`;
  },

  buildTrack(file: Pick<FileRecord, 'id' | 'filename'>, metadata?: MediaMetadataResponse): Track {
    return {
      fileId: file.id,
      filename: file.filename,
      title: metadata?.title ?? null,
      artist: metadata?.artist ?? null,
      album: metadata?.album ?? null,
      durationSeconds: metadata?.duration_seconds ?? null,
      coverArtUrl: metadata?.cover_art_url ? mediaApi.coverUrl(file.id) : null,
      streamUrl: mediaApi.streamUrl(file.id),
    };
  },

  buildTrackFromPlaylist(info: Omit<PlaylistTrackInfo, 'position'>): Track {
    return {
      fileId: info.file_id,
      filename: info.filename,
      title: info.title,
      artist: info.artist,
      album: info.album,
      durationSeconds: info.duration_seconds,
      coverArtUrl: info.cover_art_url ? mediaApi.coverUrl(info.file_id) : null,
      streamUrl: mediaApi.streamUrl(info.file_id),
    };
  },
};
