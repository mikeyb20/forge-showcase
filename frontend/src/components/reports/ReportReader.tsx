import type { ReactNode } from 'react';
import { formatReportDate, reportKindLabel, stripLeadingTitle } from '@forge/sdk';
import type { Note } from '@forge/sdk';
import { Markdown } from '../ui/Markdown.tsx';

interface ReportReaderProps {
  note: Note;
  /** Shown above the kind and date: the report picker with Older / Newer (fix list 22). */
  toolbar?: ReactNode;
}

/**
 * Reading view for an imported report (F-16): the page's toolbar (report picker, Older /
 * Newer), kind, date, title, then the Markdown in the reading layout. Read-only (AC-57).
 */
export function ReportReader({ note, toolbar }: ReportReaderProps) {
  const date = formatReportDate(note.createdAt);

  return (
    <article className="flex-1 overflow-y-auto px-5 py-6 md:px-10 md:py-8" aria-label="Report">
      <div className="max-w-[578px] mx-auto">
        {/* The picker's label already names the kind and date. */}
        {toolbar ? (
          <div className="mb-5">{toolbar}</div>
        ) : (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-muted mb-3">
          <span>{reportKindLabel(note.source)}</span>
          {date && (
            <>
              <span aria-hidden>·</span>
              <time dateTime={note.createdAt}>{date}</time>
            </>
          )}
        </p>
        )}
        <h1 className="text-3xl font-bold text-text-primary leading-tight mb-6">
          {note.title || 'Untitled'}
        </h1>
        <Markdown reading>{stripLeadingTitle(note.bodyMd, note.title)}</Markdown>
      </div>
    </article>
  );
}
