import { formatTrackTime, type Track } from '@forge/sdk';
import { usePlayer } from '../../hooks/usePlayer.ts';

interface AudioPlayerProps {
  track: Track;
}

/**
 * Seek bar for the player bar. This used to be a WaveSurfer waveform, which
 * downloaded and decoded every track a second time just to draw it. The live
 * picture now lives in the Forge Deck, driven by the one audio element.
 */
export function AudioPlayer({ track }: AudioPlayerProps) {
  const { currentTime, duration, seekTo } = usePlayer();
  const max = duration > 0 ? duration : (track.durationSeconds ?? 0);
  const value = Math.min(currentTime, max);
  const pct = max > 0 ? (value / max) * 100 : 0;

  return (
    <div className="flex-1 min-w-0 flex items-center">
      <input
        type="range"
        min={0}
        max={max}
        step={0.1}
        value={value}
        disabled={max === 0}
        onChange={(e) => seekTo(parseFloat(e.target.value))}
        aria-label="Seek"
        aria-valuetext={`${formatTrackTime(value)} of ${formatTrackTime(max)}`}
        className="forge-seek w-full cursor-pointer disabled:cursor-default"
        style={{ '--seek-pct': `${pct}%` } as React.CSSProperties}
      />
    </div>
  );
}
