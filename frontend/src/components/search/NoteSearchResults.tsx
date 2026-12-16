import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { noteKindLabel, searchApi } from '@forge/sdk';
import type { NoteSearchPage, SearchNote } from '@forge/sdk';
import { useMyProjects, useTagNames } from '@forge/sdk-react';
import { NoteFilters } from '../notes/NoteFilters.tsx';
import { TagFilter } from '../notes/TagFilter.tsx';
import { listParamsFor, type NotesView } from '../notes/notesView.ts';
import { logger } from '../../utils/logger.ts';

const NO_FILTERS: NotesView = { tab: 'all', kind: null, projectId: null, state: 'active', tags: [] };

interface Loaded {
  key: string;
  page: NoteSearchPage | null;
  error: boolean;
}

/**
 * The Notes tab of search (F-07): every kind found by title and body (AC-27), narrowed by
 * kind, project, state and tags with the Notes list's own filters (AC-28), and paged by
 * cursor with Load more (AC-29).
 */
export function NoteSearchResults({ query }: { query: string }) {
  const navigate = useNavigate();
  const projects = useMyProjects();
  const tagNames = useTagNames();
  const [view, setView] = useState<NotesView>(NO_FILTERS);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [more, setMore] = useState(false);

  const params = listParamsFor(view);
  const key = JSON.stringify([query, params]);

  useEffect(() => {
    let live = true;
    searchApi
      .searchNotes(query, JSON.parse(key)[1])
      .then((page) => live && setLoaded({ key, page, error: false }))
      .catch((e) => {
        logger.warn('ui', 'Note search failed', e);
        if (live) setLoaded({ key, page: null, error: true });
      });
    return () => {
      live = false;
    };
  }, [query, key]);

  const current = loaded?.key === key ? loaded : null;

  const loadMore = async () => {
    const page = current?.page;
    if (!page?.nextCursor || more) return;
    setMore(true);
    try {
      const next = await searchApi.searchNotes(query, { ...params, cursor: page.nextCursor });
      setLoaded({ key, error: false, page: { ...next, notes: [...page.notes, ...next.notes] } });
    } catch (e) {
      logger.warn('ui', 'Note search page failed', e);
    } finally {
      setMore(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid items-start gap-2 sm:grid-cols-[minmax(0,16rem)_1fr]">
        <NoteFilters view={view} projects={projects} onChange={setView} />
        <TagFilter known={tagNames.names} picked={view.tags} onChange={(tags) => setView({ ...view, tags })} />
      </div>
      {!current ? (
        <p className="text-sm text-text-muted">Searching...</p>
      ) : current.error ? (
        <p className="text-sm text-error">Search failed. Try again.</p>
      ) : current.page && current.page.notes.length > 0 ? (
        <>
          <ul className="space-y-1" aria-label="Note results">
            {current.page.notes.map((n) => (
              <li key={n.id}>
                <NoteHit note={n} onClick={() => navigate(`/notes/${n.id}`)} />
              </li>
            ))}
          </ul>
          {current.page.hasMore && (
            <button type="button" onClick={() => void loadMore()} disabled={more} className="text-sm text-accent">
              {more ? 'Loading…' : 'Load more'}
            </button>
          )}
        </>
      ) : (
        <p className="text-sm text-text-muted">No results found.</p>
      )}
    </div>
  );
}

export function NoteHit({ note, onClick }: { note: SearchNote; onClick: () => void }) {
  const facts = [
    note.kind ? noteKindLabel(note.kind) : null,
    note.state === 'inbox' ? 'In inbox' : note.state === 'archived' ? 'Archived' : null,
    ...(note.tags ?? []).map((t) => `#${t}`),
    formatDistanceToNow(new Date(note.created_at), { addSuffix: true }),
  ].filter(Boolean);
  return (
    <button onClick={onClick} className="w-full text-left px-3 py-2 rounded-md hover:bg-surface-secondary transition-colors">
      <div className="text-sm font-medium text-text-primary">{note.title}</div>
      {note.snippet && <div className="text-xs text-text-muted line-clamp-1">{note.snippet}</div>}
      <div className="text-xs text-text-muted">{facts.join(' · ')}</div>
    </button>
  );
}
