export interface MediaMetadataResponse {
  file_id: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_seconds: number | null;
  cover_art_url: string | null;
  codec: string | null;
  bitrate: number | null;
}

export interface Track {
  fileId: number;
  filename: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationSeconds: number | null;
  coverArtUrl: string | null;
  streamUrl: string;
}

export type RepeatMode = 'off' | 'all' | 'one';

export interface PlaylistSummary {
  id: number;
  name: string;
  is_shared: boolean;
  created_at: string;
  updated_at: string;
  track_count: number;
}

export interface PlaylistTrackInfo {
  file_id: number;
  position: number;
  filename: string;
  size_bytes: number;
  mime_type: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_seconds: number | null;
  cover_art_url: string | null;
}

export interface PlaylistWithTracks extends PlaylistSummary {
  owner_id: number;
  tracks: PlaylistTrackInfo[];
}

/** One audio file in the caller's library (GET /api/v1/media/tracks). */
export interface LibraryTrackInfo {
  file_id: number;
  filename: string;
  size_bytes: number;
  mime_type: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_seconds: number | null;
  cover_art_url: string | null;
  created_at: string;
}

export interface LibraryTracksResponse {
  tracks: LibraryTrackInfo[];
  has_more: boolean;
  next_cursor?: { created_at: string; id: number };
}

/**
 * GET /api/v1/media/:id/visual — a song's spectrum, precomputed on the server
 * (ffmpeg decode + FFT) so the phone can draw the Forge Deck visualizer without
 * microphone access. `frames` is base64 of `frame_count × bands` bytes, frame-major:
 * byte `f * bands + b` is band `b` (low → high, log-spaced 40 Hz–12 kHz) at
 * time `f / fps` seconds, scaled 0–255.
 */
export interface VisualTrackResponse {
  file_id: number;
  /** Format version; clients ignore versions they don't know. */
  version: number;
  fps: number;
  bands: number;
  frame_count: number;
  duration_seconds: number;
  frames: string;
}
