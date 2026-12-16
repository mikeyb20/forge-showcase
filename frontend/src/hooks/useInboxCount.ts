import { useCallback, useEffect, useState } from 'react';
import { notesApi } from '@forge/sdk';

/**
 * The caller's inbox count (AC-07), from GET /notes/inbox/count. Loads on mount and
 * when the window regains focus; callers refresh after they file, archive or capture.
 * A failed fetch keeps the last count.
 */
export function useInboxCount(): { count: number; refresh: () => Promise<void> } {
  const [count, setCount] = useState(0);
  const refresh = useCallback(async () => {
    try {
      setCount(await notesApi.inboxCount());
    } catch {
      // Keep the last count; the next focus retries.
    }
  }, []);
  useEffect(() => {
    let live = true;
    notesApi.inboxCount().then((c) => live && setCount(c), () => undefined);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      live = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);
  return { count, refresh };
}
