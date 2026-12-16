import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  formatReportDate,
  notesApi,
  notePreview,
  stripLeadingTitle,
  stripMarkdownSyntax,
  todaysReport,
} from '@forge/sdk';
import type { Note } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { useImportStatus } from '../reports/useImportStatus.ts';
import { ImportStatusLine } from '../reports/ImportStatusLine.tsx';
import { logger } from '../../utils/logger.ts';

/**
 * "Today's brief" card (AC-58): opens the latest brief when there is one for
 * today, else says when the last check ran (admins see it; D-32).
 */
export function TodaysBriefWidget() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [latest, setLatest] = useState<Note[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    notesApi
      .list({ kind: 'report', limit: 1 })
      .then((data) => {
        if (!cancelled) setLatest(data.notes);
      })
      .catch((e) => {
        logger.warn('dashboard', "Today's brief fetch failed", e);
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const importState = useImportStatus(isAdmin);

  if (latest === null) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-text-muted">
        {error ? 'Could not load briefs' : 'Loading...'}
      </div>
    );
  }

  const today = todaysReport(latest);
  if (!today) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
        <p className="text-sm text-text-muted">No brief yet today</p>
        <ImportStatusLine status={importState.status} />
        {latest[0] && (
          <Link to={`/notes/${latest[0].id}?kind=report`} className="text-xs text-accent hover:underline">
            Latest: {formatReportDate(latest[0].createdAt) || latest[0].title}
          </Link>
        )}
      </div>
    );
  }

  return (
    <Link
      to={`/notes/${today.id}?kind=report`}
      className="flex h-full flex-col gap-1 rounded -m-1 p-1 hover:bg-surface-tertiary transition-colors"
    >
      <span className="text-xs text-text-muted">{formatReportDate(today.createdAt)}</span>
      <span className="text-base font-semibold text-text-primary">{today.title}</span>
      <span className="text-sm text-text-secondary line-clamp-3">
        {notePreview(stripMarkdownSyntax(stripLeadingTitle(today.bodyMd, today.title)), 220)}
      </span>
      <span className="mt-auto text-xs text-accent">Read →</span>
    </Link>
  );
}
