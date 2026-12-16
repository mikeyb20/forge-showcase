import { Link } from 'react-router-dom';
import { Loader2, Music, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { usePlayer } from '../../hooks/usePlayer.ts';
import { TrackCover } from '../media/NowPlaying.tsx';
import { UNKNOWN_ARTIST } from '../../utils/musicLibrary.ts';

/** The player bar's current track and transport, on the dashboard. */
export function NowPlayingWidget() {
  const { currentTrack, isPlaying, isBuffering, togglePlay, prevTrack, nextTrack } = usePlayer();

  if (!currentTrack) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-sm text-text-muted">
        <Music className="w-8 h-8" />
        <span>Nothing playing</span>
        <Link to="/music" className="text-xs text-accent hover:underline">
          Open Music
        </Link>
      </div>
    );
  }

  const title = currentTrack.title || currentTrack.filename;
  const artist = currentTrack.artist || UNKNOWN_ARTIST;
  const buttonClass =
    'p-1.5 rounded-full hover:bg-surface-tertiary text-text-secondary hover:text-text-primary transition-colors';

  return (
    <div className="flex flex-col h-full justify-center gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <TrackCover track={currentTrack} size={56} />
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-primary truncate" title={title}>
            {title}
          </p>
          <p className="text-xs text-text-muted truncate">{artist}</p>
        </div>
      </div>
      <div className="flex items-center justify-center gap-2">
        <button onClick={prevTrack} aria-label="Previous" title="Previous" className={buttonClass}>
          <SkipBack size={18} />
        </button>
        <button
          onClick={togglePlay}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          title={isPlaying ? 'Pause' : 'Play'}
          aria-busy={isBuffering}
          className="p-2 rounded-full bg-text-primary text-text-inverse hover:bg-text-secondary transition-colors"
        >
          {isBuffering ? (
            <Loader2 size={18} className="animate-spin" />
          ) : isPlaying ? (
            <Pause size={18} />
          ) : (
            <Play size={18} className="ml-0.5" />
          )}
        </button>
        <button onClick={nextTrack} aria-label="Next" title="Next" className={buttonClass}>
          <SkipForward size={18} />
        </button>
      </div>
    </div>
  );
}
