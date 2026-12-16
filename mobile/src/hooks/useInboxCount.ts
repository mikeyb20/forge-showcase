import { useCallback, useState } from 'react';
import { notesApi } from '@forge/sdk';

/**
 * The caller's inbox count for the Home card and the Apps sheet badge (D-14), from
 * GET /notes/inbox/count. Callers refresh it on focus or when the sheet opens; a failed
 * fetch keeps the last count.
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
  return { count, refresh };
}
