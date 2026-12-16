import { useCallback, useEffect, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { FileText, FolderGit2, MessageSquare, StickyNote, Users } from 'lucide-react';
import { AppShell } from '../components/layout/AppShell.tsx';
import { searchApi } from '@forge/sdk';
import type {
  SearchResults,
  SearchProject,
  SearchFile,
  SearchUser,
  SearchMessage,
} from '@forge/sdk';
import { logger } from '../utils/logger.ts';
import { NoteHit, NoteSearchResults } from '../components/search/NoteSearchResults.tsx';
import { Avatar } from '../components/ui/Avatar.tsx';
import { formatDistanceToNow } from 'date-fns';

type SearchType = 'all' | 'projects' | 'files' | 'users' | 'messages' | 'notes';

const tabs: { id: SearchType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'projects', label: 'Projects' },
  { id: 'files', label: 'Files' },
  { id: 'notes', label: 'Notes' },
  { id: 'users', label: 'Users' },
  { id: 'messages', label: 'Messages' },
];

export function SearchPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const query = searchParams.get('q') ?? '';
  const typeParam = (searchParams.get('type') ?? 'all') as SearchType;

  const [activeType, setActiveType] = useState<SearchType>(typeParam);
  // Results are keyed by the (query, type) they belong to so we can derive
  // `loading` — true whenever the in-flight fetch's key doesn't match the
  // currently-displayed state — without flipping a boolean inside useEffect.
  const [resultsState, setResultsState] = useState<{
    query: string;
    type: SearchType;
    data: SearchResults | null;
  } | null>(null);

  const hasValidQuery = query.length >= 2;

  useEffect(() => {
    // The Notes tab has its own filtered, paged search (NoteSearchResults).
    if (!hasValidQuery || activeType === 'notes') return;

    let cancelled = false;

    searchApi.search(query, activeType)
      .then((data) => {
        if (!cancelled) setResultsState({ query, type: activeType, data });
      })
      .catch((e) => {
        logger.warn('ui', 'Search failed', e);
        if (!cancelled) setResultsState({ query, type: activeType, data: null });
      });

    return () => { cancelled = true; };
  }, [query, activeType, hasValidQuery]);

  const matchesCurrent =
    resultsState?.query === query && resultsState?.type === activeType;
  const loading = hasValidQuery && !matchesCurrent;
  const results = matchesCurrent ? resultsState.data : null;

  const handleTabChange = useCallback((type: SearchType) => {
    setActiveType(type);
  }, []);

  return (
    <AppShell>
      <div className="p-6 max-w-3xl mx-auto">
        <h1 className="sr-only">Search</h1>
        {query && (
          <p className="text-sm text-text-muted mb-4">
            Results for &ldquo;{query}&rdquo;
          </p>
        )}

        {/* Tab bar */}
        <div className="flex gap-1 mb-6 border-b border-border-default">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              className={`px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
                activeType === tab.id
                  ? 'border-accent text-accent'
                  : 'border-transparent text-text-muted hover:text-text-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {!query && (
          <p className="text-sm text-text-muted">Enter a search query to get started.</p>
        )}

        {hasValidQuery && activeType === 'notes' && <NoteSearchResults query={query} />}

        {activeType !== 'notes' && loading && (
          <p className="text-sm text-text-muted">Searching...</p>
        )}

        {activeType !== 'notes' && !loading && hasValidQuery && results && (
          <div className="space-y-6">
            {results.projects && results.projects.length > 0 && (
              <ResultSection title="Projects" icon={<FolderGit2 size={16} />}>
                {results.projects.map((p) => (
                  <ProjectResult key={p.id} project={p} onClick={() => navigate(`/projects/${p.id}`)} />
                ))}
              </ResultSection>
            )}

            {results.files && results.files.length > 0 && (
              <ResultSection title="Files" icon={<FileText size={16} />}>
                {results.files.map((f) => (
                  <FileResult key={f.id} file={f} onClick={() => navigate(`/files`)} />
                ))}
              </ResultSection>
            )}

            {results.notes && results.notes.length > 0 && (
              <ResultSection title="Notes" icon={<StickyNote size={16} />}>
                {results.notes.map((n) => (
                  <NoteHit key={n.id} note={n} onClick={() => navigate(`/notes/${n.id}`)} />
                ))}
              </ResultSection>
            )}

            {results.users && results.users.length > 0 && (
              <ResultSection title="Users" icon={<Users size={16} />}>
                {results.users.map((u) => (
                  <UserResult key={u.id} user={u} onClick={() => navigate(`/u/${u.username}`)} />
                ))}
              </ResultSection>
            )}

            {results.messages && results.messages.length > 0 && (
              <ResultSection title="Messages" icon={<MessageSquare size={16} />}>
                {results.messages.map((m) => (
                  <MessageResult key={m.id} message={m} onClick={() => navigate(`/chat/${m.channel_id}`)} />
                ))}
              </ResultSection>
            )}

            {/* Empty state */}
            {!results.projects?.length && !results.files?.length &&
             !results.users?.length && !results.messages?.length &&
             !results.notes?.length && (
              <p className="text-sm text-text-muted">No results found.</p>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}

// ─── Sub-components ───────────────────────────────────────────

function ResultSection({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-text-primary mb-2">
        {icon} {title}
      </h2>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function ProjectResult({ project, onClick }: { project: SearchProject; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full text-left px-3 py-2 rounded-md hover:bg-surface-secondary transition-colors">
      <div className="text-sm font-medium text-text-primary">{project.title}</div>
      <div className="text-xs text-text-muted">
        {project.owner_username} &middot; {formatDistanceToNow(new Date(project.created_at), { addSuffix: true })}
      </div>
    </button>
  );
}

function FileResult({ file, onClick }: { file: SearchFile; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full text-left px-3 py-2 rounded-md hover:bg-surface-secondary transition-colors">
      <div className="text-sm font-medium text-text-primary">{file.filename}</div>
      <div className="text-xs text-text-muted">
        {file.mime_type} &middot; {(file.size_bytes / 1024).toFixed(1)} KB
      </div>
    </button>
  );
}

function UserResult({ user, onClick }: { user: SearchUser; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full text-left px-3 py-2 rounded-md hover:bg-surface-secondary transition-colors flex items-center gap-3">
      <Avatar name={user.display_name ?? user.username} avatarPath={user.avatar_path} userId={user.id} size="sm" decorative />
      <div>
        <div className="text-sm font-medium text-text-primary">{user.display_name ?? user.username}</div>
        <div className="text-xs text-text-muted">@{user.username}</div>
      </div>
    </button>
  );
}

function MessageResult({ message, onClick }: { message: SearchMessage; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full text-left px-3 py-2 rounded-md hover:bg-surface-secondary transition-colors">
      <div className="text-sm text-text-primary line-clamp-2">{message.content}</div>
      <div className="text-xs text-text-muted">
        {message.sender_username} &middot; {formatDistanceToNow(new Date(message.created_at), { addSuffix: true })}
      </div>
    </button>
  );
}
