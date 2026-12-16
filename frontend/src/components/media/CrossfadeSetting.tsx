import { MAX_CROSSFADE_SECONDS } from '@forge/sdk-react';
import { usePlayer } from '../../hooks/usePlayer.ts';

/** Settings > Playback: how many seconds the next song fades in over the end of the current one. */
export function CrossfadeSetting() {
  const { crossfadeDuration, setCrossfadeDuration } = usePlayer();
  const label = crossfadeDuration === 0 ? 'Off' : `${crossfadeDuration} s`;

  return (
    <div className="flex items-center gap-4">
      <input
        type="range"
        min={0}
        max={MAX_CROSSFADE_SECONDS}
        step={1}
        value={crossfadeDuration}
        onChange={(e) => setCrossfadeDuration(Number(e.target.value))}
        aria-label="Crossfade"
        aria-valuetext={label}
        className="flex-1 min-h-11 accent-accent"
      />
      <span className="w-12 text-right text-sm tabular-nums text-text-primary">{label}</span>
    </div>
  );
}
