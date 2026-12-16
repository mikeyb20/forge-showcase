import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { dashboardApi } from '@forge/sdk';
import type { FocusProjectsResponse } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { AUTOMATION_REFRESH_MS, automationErrorMessage, daysSince } from './automationState.ts';

const MATURITY_LABEL: Record<string, string> = {
  demo: 'demo',
  product: 'real product',
  production: 'in production',
};

function updatedLabel(iso: string): string {
  const d = daysSince(iso);
  if (d === null) return 'no note';
  return d === 0 ? 'updated today' : `updated ${d}d ago`;
}

/** Read-only view of the focus projects in the automation repo
 *  (state/project-focus.json + state/project-notes.json). */
export function FocusProjectsWidget() {
  const [data, setData] = useState<FocusProjectsResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await dashboardApi.getFocusProjects());
      setError('');
    } catch (err) {
      setError(automationErrorMessage(err));
      logger.error('dashboard', 'Focus projects fetch failed', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, AUTOMATION_REFRESH_MS);
    return () => clearInterval(interval);
  }, [load]);

  return (
    <div className="flex flex-col h-full gap-2">
      <div className="flex items-center justify-between text-xs text-text-muted">
        <span>
          {data ? `${data.projects.length} in focus` : ''}
          {data?.stale && <span className="ml-1 text-warning">(not updated)</span>}
        </span>
        <button
          onClick={load}
          disabled={loading}
          className="p-1 hover:text-text-primary disabled:opacity-50"
          aria-label="Refresh focus projects"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {error && !data ? (
        <div className="flex-1 flex items-center justify-center text-sm text-text-muted text-center">
          {error}
        </div>
      ) : !data ? (
        <div className="flex-1 flex items-center justify-center text-sm text-text-muted">Loading...</div>
      ) : data.projects.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-sm text-text-muted">No focus projects</div>
      ) : (
        <ul className="flex-1 overflow-auto space-y-2">
          {data.projects.map((p) => (
            <li key={p.name} className="px-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-text-primary truncate">{p.name}</span>
                {p.maturity && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/15 text-accent">
                    {MATURITY_LABEL[p.maturity] ?? p.maturity}
                  </span>
                )}
                <span className="ml-auto flex-shrink-0 text-[10px] text-text-muted">
                  {updatedLabel(p.updated_at)}
                </span>
              </div>
              <p className="text-xs text-text-secondary">
                {p.next_step ? `Next: ${p.next_step}` : p.note || 'No next step noted'}
              </p>
            </li>
          ))}
        </ul>
      )}
      {error && data && <p className="text-[10px] text-error">{error}</p>}
    </div>
  );
}
