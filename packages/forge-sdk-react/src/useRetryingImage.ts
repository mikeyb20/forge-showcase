import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Waits before each retry of an image that failed to load. Thumbnails are made on the
 * server's image worker after an upload answers (fix-list item 21, PR 1e), so a photo
 * shown right after its upload can 404 for a moment. Three tries cover a batch of photos.
 */
export const IMAGE_RETRY_DELAYS_MS = [1000, 2000, 4000];

export interface RetryingImage {
  /** The URL to load: `src`, plus `retry=N` on a retry so the browser asks again. */
  src: string;
  /** Pass to the image's error handler (web `onError`, React Native `onError`). */
  onError: () => void;
  /** True once every retry failed: show the fallback. */
  failed: boolean;
}

/** An image URL that is asked for again a few times after a load error. Web and phone. */
export function useRetryingImage(src: string, delaysMs: number[] = IMAGE_RETRY_DELAYS_MS): RetryingImage {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setAttempt(0);
    setFailed(false);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [src]);

  const onError = useCallback(() => {
    if (timer.current) return;
    if (attempt >= delaysMs.length) {
      setFailed(true);
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      setAttempt((a) => a + 1);
    }, delaysMs[attempt]);
  }, [attempt, delaysMs]);

  const url = attempt === 0 ? src : `${src}${src.includes('?') ? '&' : '?'}retry=${attempt}`;
  return { src: url, onError, failed };
}
