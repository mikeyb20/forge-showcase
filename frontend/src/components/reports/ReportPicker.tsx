import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { formatReportDate, reportKindLabel } from '@forge/sdk';
import type { Note } from '@forge/sdk';
import { ListPicker, PICKER_ITEM, PICKER_SEARCH } from '../ui/ListPicker.tsx';
import { useReportNeighbours } from './useReportNeighbours.ts';

/** "Daily brief · Wednesday, December 9, 2026" */
function reportLabel(note: Pick<Note, 'source' | 'createdAt'>): string {
  const date = formatReportDate(note.createdAt);
  return date ? `${reportKindLabel(note.source)} · ${date}` : reportKindLabel(note.source);
}

function titleRepeatsDate(note: Pick<Note, 'title' | 'createdAt'>): boolean {
  const date = formatReportDate(note.createdAt);
  return date !== '' && note.title.toLowerCase().includes(date.toLowerCase());
}

interface ReportPickerProps {
  /** The open report. */
  note: Note;
  /** Reports loaded so far, newest first. */
  reports: Note[];
  hasMore: boolean;
  onLoadMore: () => void;
  /** Builds the link to another report (keeps the list's query string). */
  hrefFor: (id: number) => string;
}

/**
 * Older · [report ▾] · Newer above the report reader (fix list 22, layout C; AC-56). The
 * drop-down lists the loaded reports with a title filter and Load more.
 */
export function ReportPicker({ note, reports, hasMore, onLoadMore, hrefFor }: ReportPickerProps) {
  const { newer, older } = useReportNeighbours(note.id);
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const term = filter.trim().toLowerCase();
  const shown = term
    ? reports.filter((r) => `${r.title} ${reportLabel(r)}`.toLowerCase().includes(term))
    : reports;

  const step = 'inline-flex items-center gap-0.5 shrink-0 px-2.5 py-1.5 rounded-md border border-border-default text-sm';
  const stepOn = `${step} text-text-secondary hover:text-accent hover:border-accent transition-colors`;
  const stepOff = `${step} text-text-muted opacity-50`;

  return (
    <nav className="relative flex items-center gap-2 min-w-0" aria-label="Report navigation">
      {older ? (
        <Link to={hrefFor(older.id)} className={stepOn} title={older.title} aria-label="Older">
          <ChevronLeft size={14} aria-hidden /> <span className="hidden sm:inline">Older</span>
        </Link>
      ) : (
        <span className={stepOff} aria-disabled aria-label="Older">
          <ChevronLeft size={14} aria-hidden /> <span className="hidden sm:inline">Older</span>
        </span>
      )}
      <ListPicker label={reportLabel(note)} ariaLabel="Pick a report" panelTestId="report-picker">
        {(close) => (
          <>
            <div className="p-2 border-b border-border-default">
              <label className="flex items-center gap-2 px-2 py-1.5 rounded-md border border-border-default bg-surface-primary">
                <Search className="w-4 h-4 text-text-muted shrink-0" aria-hidden />
                <input
                  {...PICKER_SEARCH}
                  type="search"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter reports"
                  aria-label="Filter reports"
                  maxLength={120}
                  className="flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
                />
              </label>
            </div>
            <ul className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5" aria-label="Reports">
              {shown.length === 0 && <li className="px-2 py-3 text-sm text-text-muted">No reports match.</li>}
              {shown.map((r) => {
                const current = r.id === note.id;
                return (
                  <li key={r.id}>
                    <button
                      {...PICKER_ITEM}
                      type="button"
                      aria-current={current ? 'page' : undefined}
                      onClick={() => {
                        close();
                        if (!current) navigate(hrefFor(r.id));
                      }}
                      className={`w-full text-left rounded-md px-2 py-1.5 transition-colors focus:outline-none
                                  focus-visible:ring-1 focus-visible:ring-accent ${
                                    current ? 'bg-surface-tertiary' : 'hover:bg-surface-tertiary/60'
                                  }`}
                    >
                      <span className="block text-sm text-text-primary truncate">{reportLabel(r)}</span>
                      {/* The title, unless it only repeats the kind and date. */}
                      {r.title && !titleRepeatsDate(r) && (
                        <span className="block text-xs text-text-muted truncate">{r.title}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {hasMore && (
              <button
                type="button"
                onClick={onLoadMore}
                className="py-2 text-xs text-accent hover:text-accent/80 border-t border-border-default"
              >
                Load more
              </button>
            )}
          </>
        )}
      </ListPicker>
      {newer ? (
        <Link to={hrefFor(newer.id)} className={stepOn} title={newer.title} aria-label="Newer">
          <span className="hidden sm:inline">Newer</span> <ChevronRight size={14} aria-hidden />
        </Link>
      ) : (
        <span className={stepOff} aria-disabled aria-label="Newer">
          <span className="hidden sm:inline">Newer</span> <ChevronRight size={14} aria-hidden />
        </span>
      )}
    </nav>
  );
}
