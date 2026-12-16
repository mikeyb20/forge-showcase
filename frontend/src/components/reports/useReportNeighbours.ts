import { useEffect, useState } from 'react';
import { loadReportNeighbours } from '@forge/sdk';
import type { ReportNeighbours } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';

const NONE: ReportNeighbours = { newer: null, older: null };

/** Previous (older) and next (newer) report around `id` (AC-56). */
export function useReportNeighbours(id: number | null): ReportNeighbours {
  // Keyed by id so a stale answer for the last report is never shown.
  const [loaded, setLoaded] = useState<{ id: number; n: ReportNeighbours } | null>(null);

  useEffect(() => {
    if (id === null) return;
    let cancelled = false;
    loadReportNeighbours(id)
      .then((n) => {
        if (!cancelled) setLoaded({ id, n });
      })
      .catch((e) => logger.warn('ui', 'Failed to load reports for previous/next', e));
    return () => {
      cancelled = true;
    };
  }, [id]);

  return loaded && loaded.id === id ? loaded.n : NONE;
}
