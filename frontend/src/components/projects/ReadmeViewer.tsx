import { useEffect, useState } from 'react';
import { Markdown } from '../ui/Markdown.tsx';
import { Star, Code2, AlertCircle } from 'lucide-react';
import { NotFoundError, projectsApi } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';

interface ReadmeViewerProps {
  projectId: number;
  githubUrl: string;
}

export function ReadmeViewer({ projectId, githubUrl }: ReadmeViewerProps) {
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [stats, setStats] = useState<{ stars: number; language: string; description: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Fix list 32: the server is still asking GitHub (202 pending); the SDK asks again.
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function fetchData() {
      setLoading(true);
      setError(null);
      setAsking(false);
      const onPending = () => {
        if (!cancelled) setAsking(true);
      };

      try {
        const [readmeRes, statsRes] = await Promise.allSettled([
          projectsApi.getReadme(projectId, onPending),
          projectsApi.getRepoStats(projectId, onPending),
        ]);

        if (cancelled) return;

        if (readmeRes.status === 'fulfilled') {
          setMarkdown(readmeRes.value.markdown);
        } else if (readmeRes.reason instanceof NotFoundError) {
          // The repository has no README (or no longer exists): not an error.
          setMarkdown(null);
        } else {
          setError('Failed to load README');
          logger.warn('ui', 'Failed to fetch README', readmeRes.reason);
        }

        if (statsRes.status === 'fulfilled') {
          setStats(statsRes.value);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    fetchData();
    return () => { cancelled = true; };
  }, [projectId]);

  if (loading) {
    return (
      <div className="p-6 text-sm text-text-muted">{asking ? 'Asking GitHub…' : 'Loading README...'}</div>
    );
  }

  if (error) {
    return (
      <div className="p-6 flex items-center gap-2 text-sm text-text-muted">
        <AlertCircle size={16} />
        {error}
      </div>
    );
  }

  return (
    <div>
      {/* Stats badges */}
      {stats && (
        <div className="flex items-center gap-3 mb-4 px-1">
          {stats.stars > 0 && (
            <span className="inline-flex items-center gap-1 text-xs bg-surface-tertiary text-text-muted px-2 py-1 rounded">
              <Star size={12} className="text-warning" />
              {stats.stars.toLocaleString()}
            </span>
          )}
          {stats.language && (
            <span className="inline-flex items-center gap-1 text-xs bg-surface-tertiary text-text-muted px-2 py-1 rounded">
              <Code2 size={12} />
              {stats.language}
            </span>
          )}
          {stats.description && (
            <span className="text-xs text-text-muted truncate max-w-md" title={stats.description}>
              {stats.description}
            </span>
          )}
        </div>
      )}

      {/* README content */}
      {markdown ? (
        <Markdown>{markdown}</Markdown>
      ) : (
        <div className="p-4 text-sm text-text-muted">No README available</div>
      )}

      {/* Source link */}
      <div className="mt-4 pt-3 border-t border-border-default">
        <a
          href={githubUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-text-muted hover:text-accent transition-colors"
        >
          View on GitHub
        </a>
      </div>
    </div>
  );
}
