import { useEffect, useState } from 'react';
import { mediaApi, type VisualTrack } from '@forge/sdk';
import { LruCache, loadVisualTrack, type CancelToken } from '../state/visualTrackLoader.ts';

export type VisualTrackStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

export interface VisualTrackState {
  status: VisualTrackStatus;
  track: VisualTrack | null;
}

/** Decoded tracks (or a settled "unavailable" as null) for the last few songs. */
export const visualTrackCache = new LruCache<number, VisualTrack | null>(5);

function fromCache(fileId: number | null): VisualTrackState | null {
  if (fileId == null) return { status: 'idle', track: null };
  if (!visualTrackCache.has(fileId)) return null;
  const track = visualTrackCache.get(fileId) ?? null;
  return track ? { status: 'ready', track } : { status: 'unavailable', track: null };
}

/**
 * The precomputed spectrum for `fileId` (the current track). Retries while the
 * server is still preparing it (1/2/4/8 s backoff, ~30 s budget), settles on
 * "unavailable" for 404/400/"unavailable" 503 without retrying, and drops any
 * in-flight work when the track changes or the screen unmounts.
 */
export function useVisualTrack(fileId: number | null): VisualTrackState {
  const [state, setState] = useState<VisualTrackState>(
    () => fromCache(fileId) ?? { status: 'loading', track: null },
  );

  useEffect(() => {
    const cached = fromCache(fileId);
    if (cached) {
      setState(cached);
      return;
    }
    const id = fileId as number;
    setState({ status: 'loading', track: null });
    const token: CancelToken = { cancelled: false };
    loadVisualTrack(id, token, { fetch: (fid) => mediaApi.getVisual(fid) })
      .then((res) => {
        if (token.cancelled || res.kind === 'cancelled') return;
        if (res.kind === 'ready') {
          visualTrackCache.set(id, res.track);
          setState({ status: 'ready', track: res.track });
        } else {
          if (res.cacheable) visualTrackCache.set(id, null);
          setState({ status: 'unavailable', track: null });
        }
      })
      .catch(() => {
        if (!token.cancelled) setState({ status: 'unavailable', track: null });
      });
    return () => {
      token.cancelled = true;
    };
  }, [fileId]);

  return state;
}
