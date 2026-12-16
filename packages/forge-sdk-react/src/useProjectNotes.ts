import { useCallback, useEffect, useState } from 'react';
import { notesApi, type Note } from '@forge/sdk';

const PAGE = 20;

export interface ProjectNotes {
  notes: Note[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
}

/**
 * The caller's notes linked to a project (AC-16), newest first, 20 a page. The server
 * returns only the caller's own notes, so pass enabled = "signed in as the owner" to
 * skip the request for anyone else. Archived notes stay hidden, as in the Notes list.
 */
export function useProjectNotes(projectId: number, enabled: boolean): ProjectNotes {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const load = useCallback(
    async (after: string | null) => {
      setLoading(true);
      try {
        const res = await notesApi.list({ projectId, limit: PAGE, ...(after ? { cursor: after } : {}) });
        setNotes((prev) => (after ? [...prev, ...res.notes] : res.notes));
        setHasMore(res.hasMore);
        setCursor(res.nextCursor);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load notes');
      } finally {
        setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    if (!enabled) {
      setNotes([]);
      setHasMore(false);
      setLoading(false);
      return;
    }
    void load(null);
  }, [enabled, load]);

  const loadMore = useCallback(() => {
    if (enabled && hasMore && cursor && !loading) void load(cursor);
  }, [enabled, hasMore, cursor, loading, load]);

  return { notes, loading, error, hasMore, loadMore };
}
