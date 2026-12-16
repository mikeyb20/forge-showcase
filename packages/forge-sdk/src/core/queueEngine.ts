import type { RepeatMode } from '../types/media.ts';

export function nextTrack(
  currentPos: number,
  length: number,
  repeatMode: RepeatMode,
): number | null {
  if (length <= 0) return null;
  const next = currentPos + 1;
  if (next >= length) {
    return repeatMode === 'all' ? 0 : null;
  }
  return next;
}

export function prevTrack(
  currentPos: number,
  length: number,
  repeatMode: RepeatMode,
): number | null {
  if (length <= 0) return null;
  const prev = currentPos - 1;
  if (prev < 0) {
    return repeatMode === 'all' ? length - 1 : null;
  }
  return prev;
}

/**
 * Whether an automatic crossfade into the next track should start now: the
 * track is playing, is long enough to fade (more than twice the fade), and has
 * `crossfadeSec` or less left.
 */
export function shouldStartCrossfade(
  state: { isPlaying: boolean; currentTime: number; duration: number },
  crossfadeSec: number,
): boolean {
  if (crossfadeSec <= 0 || !state.isPlaying) return false;
  if (!isFinite(state.duration) || state.duration <= crossfadeSec * 2) return false;
  return state.duration - state.currentTime <= crossfadeSec;
}
