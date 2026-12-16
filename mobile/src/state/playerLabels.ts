export function formatTrackSubtitle(
  track: { artist: string | null; album: string | null },
): string {
  const parts = [track.artist, track.album].filter(
    (p): p is string => typeof p === 'string' && p.trim().length > 0,
  );
  return parts.length > 0 ? parts.join(' — ') : 'Unknown artist';
}

export function formatPlaylistSubtitle(p: { track_count: number; is_shared: boolean }): string {
  const tracks = `${p.track_count} ${p.track_count === 1 ? 'track' : 'tracks'}`;
  return p.is_shared ? `${tracks} • Shared` : tracks;
}
