import { useState } from 'react';
import { Music } from 'lucide-react';
import type { Track } from '@forge/sdk';
import { UNKNOWN_ARTIST } from '../../utils/musicLibrary.ts';

interface NowPlayingProps {
  track: Track;
}

/** Cover art with the music-note placeholder when there is none or it fails
 *  to load. Shared by the player bar and the dashboard Now playing widget. */
export function TrackCover({ track, size = 40 }: { track: Track; size?: number }) {
  const [errorUrl, setErrorUrl] = useState<string | null>(null);
  const box = { width: size, height: size };

  if (track.coverArtUrl && errorUrl !== track.coverArtUrl) {
    return (
      <img
        src={track.coverArtUrl}
        alt="Cover art"
        style={box}
        className="rounded object-cover shrink-0"
        onError={() => setErrorUrl(track.coverArtUrl ?? null)}
      />
    );
  }
  return (
    <div style={box} className="rounded bg-surface-tertiary flex items-center justify-center shrink-0">
      <Music size={Math.round(size / 2)} className="text-text-muted" />
    </div>
  );
}

export function NowPlaying({ track }: NowPlayingProps) {
  const displayTitle = track.title || track.filename;
  const displayArtist = track.artist || UNKNOWN_ARTIST;

  return (
    <div className="flex items-center gap-3 w-56 shrink-0 px-3 max-sm:w-auto max-sm:flex-1 max-sm:min-w-0 max-sm:shrink">
      <TrackCover track={track} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-text-primary truncate">{displayTitle}</p>
        <p className="text-xs text-text-muted truncate">{displayArtist}</p>
      </div>
    </div>
  );
}
