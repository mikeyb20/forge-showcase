import { formatTrackTime } from '@forge/sdk';
import { Play, Pause, SkipBack, SkipForward, Volume2, VolumeX, Volume1, Shuffle, Repeat, Repeat1, Loader2, AudioLines } from 'lucide-react';
import { usePlayer } from '../../hooks/usePlayer.ts';
import { NowPlaying } from './NowPlaying.tsx';
import { AudioPlayer } from './AudioPlayer.tsx';
import { ForgeDeck } from './ForgeDeck.tsx';
import { useDeckToggle } from '../../deck/useDeckToggle.ts';

function VolumeIcon({ volume, muted }: { volume: number; muted: boolean }) {
  if (muted || volume === 0) return <VolumeX size={18} />;
  if (volume < 0.5) return <Volume1 size={18} />;
  return <Volume2 size={18} />;
}

export function PlayerBar() {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    volume,
    isMuted,
    audioRef,
    togglePlay,
    nextTrack,
    prevTrack,
    setVolume,
    toggleMute,
    isShuffled,
    toggleShuffle,
    repeatMode,
    cycleRepeat,
    playbackError,
  } = usePlayer();
  const deck = useDeckToggle(audioRef);

  if (!currentTrack) return null;

  return (
    <div className="h-player-height bg-surface-secondary border-t border-border-default flex items-center gap-2 shrink-0">
      {/* Left: Now Playing */}
      <NowPlaying track={currentTrack} />

      {/* Center: Controls + seek bar */}
      <div className="flex-1 flex items-center gap-3 min-w-0 px-2 max-sm:flex-none">
        {/* Transport controls */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={toggleShuffle}
            className={`p-1.5 rounded-full hover:bg-surface-tertiary transition-colors max-sm:hidden ${
              isShuffled ? 'text-accent' : 'text-text-muted hover:text-text-primary'
            }`}
            title={isShuffled ? 'Shuffle on' : 'Shuffle off'}
            aria-label="Shuffle"
            aria-pressed={isShuffled}
          >
            <Shuffle size={16} />
          </button>
          <button
            onClick={prevTrack}
            aria-label="Previous"
            title="Previous"
            className="p-1.5 rounded-full hover:bg-surface-tertiary text-text-secondary hover:text-text-primary transition-colors"
          >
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
          <button
            onClick={nextTrack}
            aria-label="Next"
            title="Next"
            className="p-1.5 rounded-full hover:bg-surface-tertiary text-text-secondary hover:text-text-primary transition-colors"
          >
            <SkipForward size={18} />
          </button>
          <button
            onClick={cycleRepeat}
            className={`p-1.5 rounded-full hover:bg-surface-tertiary transition-colors max-sm:hidden ${
              repeatMode !== 'off' ? 'text-accent' : 'text-text-muted hover:text-text-primary'
            }`}
            title={`Repeat: ${repeatMode}`}
            aria-label={`Repeat: ${repeatMode}`}
          >
            {repeatMode === 'one' ? <Repeat1 size={16} /> : <Repeat size={16} />}
          </button>
        </div>

        {/* Time + seek bar */}
        <span className="text-xs text-text-muted tabular-nums shrink-0 w-10 text-right max-sm:hidden" data-testid="player-time">
          {formatTrackTime(currentTime, '0:00')}
        </span>
        {playbackError ? (
          <span className="flex-1 min-w-0 text-xs text-error truncate" role="alert">
            {playbackError}
          </span>
        ) : (
          <div className="flex-1 min-w-0 flex max-sm:hidden">
            <AudioPlayer track={currentTrack} />
          </div>
        )}
        <span className="text-xs text-text-muted tabular-nums shrink-0 w-10 max-sm:hidden" data-testid="player-duration">
          {formatTrackTime(duration || currentTrack.durationSeconds || 0, '0:00')}
        </span>
      </div>

      {/* Right: Deck + Volume */}
      <div className="flex items-center gap-1.5 w-48 shrink-0 pr-4 max-sm:w-auto max-sm:pr-2">
        <button
          onClick={deck.toggle}
          aria-label="Forge Deck"
          aria-pressed={deck.open}
          title="Forge Deck: visualizer and EQ (D)"
          className={`p-1.5 rounded-full hover:bg-surface-tertiary transition-colors ${
            deck.open ? 'text-accent' : 'text-text-muted hover:text-text-primary'
          }`}
        >
          <AudioLines size={18} />
        </button>
        <button
          onClick={toggleMute}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
          className="p-1 text-text-muted hover:text-text-primary transition-colors max-sm:hidden"
        >
          <VolumeIcon volume={volume} muted={isMuted} />
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={isMuted ? 0 : volume}
          onChange={(e) => setVolume(parseFloat(e.target.value))}
          aria-label="Volume"
          className="flex-1 min-w-0 h-1 accent-accent cursor-pointer max-sm:hidden"
        />
      </div>
      <ForgeDeck open={deck.open} onClose={deck.close} />
    </div>
  );
}
