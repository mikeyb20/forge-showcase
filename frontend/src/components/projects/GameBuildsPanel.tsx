import { gameBuildLine, pendingGameRequests, shortCommit, type GameManifest } from '@forge/sdk';
import { useGameBuilds } from '@forge/sdk-react';
import { Button } from '../ui/Button.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { formatDateTime, formatRelative } from '../../utils/formatDate.ts';

interface GameBuildsPanelProps {
  slug: string;
  /** Called after an action so the page can check the live build again. */
  onChanged?: () => void;
}

const ACTION_LABELS: Record<string, string> = {
  rebuild: 'Rebuild',
  'make-live': 'Make live',
  rollback: 'Roll back',
};

function saveLine(m: GameManifest): string | null {
  return m.saveVersion ? `save version ${m.saveVersion}` : null;
}

/**
 * Admin Builds panel on a game's Play page (fix item 80, G4): the live build, the kept ones,
 * a build waiting for an OK (its save version changed), the last build's result and log, and
 * Rebuild now / Make live / Roll back. The build service on the home server does the work.
 */
export function GameBuildsPanel({ slug, onChanged }: GameBuildsPanelProps) {
  const state = useGameBuilds(slug, true);
  const { builds, loading, error, busy, actionError } = state;

  const run = async (a: Parameters<typeof state.run>[0]) => {
    await state.run(a);
    onChanged?.();
  };

  if (loading && !builds) {
    return <section className="mt-6 text-sm text-text-muted" role="status">Loading builds…</section>;
  }
  if (!builds) {
    return (
      <section className="mt-6">
        <ErrorState title="Couldn't load the builds" description={error ?? ''} onRetry={state.refresh} />
      </section>
    );
  }

  const pending = pendingGameRequests(builds);
  const others = builds.builds.filter((b) => b.commit !== builds.live?.commit);
  const last = builds.lastBuild;

  return (
    <section className="mt-6 border border-border-default rounded-lg p-4" data-testid="game-builds">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold text-text-primary">Builds</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="tonal" loading={busy === 'rebuild'} onClick={() => void run({ kind: 'rebuild' })}>
            Rebuild now
          </Button>
          <Button
            variant="tonal"
            loading={busy === 'rollback'}
            disabled={others.length === 0}
            onClick={() => void run({ kind: 'rollback' })}
          >
            Roll back
          </Button>
        </div>
      </div>

      {actionError && <p className="text-sm text-error mb-2" role="alert">{actionError}</p>}

      <dl className="text-sm space-y-2">
        <div>
          <dt className="text-text-muted">Live</dt>
          <dd className="text-text-primary">
            {builds.live ? [gameBuildLine(builds.live), saveLine(builds.live)].filter(Boolean).join(', ') : 'No build is live yet'}
          </dd>
        </div>

        {builds.waiting && (
          <div>
            <dt className="text-text-muted">Waiting for your OK (save version changed)</dt>
            <dd className="flex flex-wrap items-center gap-2 text-text-primary">
              <span>{[gameBuildLine(builds.waiting), saveLine(builds.waiting)].filter(Boolean).join(', ')}</span>
              <Button
                variant="primary"
                loading={busy === 'make-live'}
                onClick={() => void run({ kind: 'make-live', commit: builds.waiting!.commit })}
              >
                Make live
              </Button>
            </dd>
            <dd className="text-xs text-text-muted mt-1">
              Players' saves are backed up in their browser when they first open it.
            </dd>
          </div>
        )}

        {others.length > 0 && (
          <div>
            <dt className="text-text-muted">Earlier builds</dt>
            {others.map((b) => (
              <dd key={b.commit} className="flex flex-wrap items-center gap-2 text-text-primary">
                <span>{[gameBuildLine(b), saveLine(b)].filter(Boolean).join(', ')}</span>
                {b.commit !== builds.waiting?.commit && (
                  <button
                    type="button"
                    className="text-xs text-accent hover:underline disabled:opacity-50"
                    disabled={busy !== null}
                    onClick={() => void run({ kind: 'make-live', commit: b.commit })}
                  >
                    Make live
                  </button>
                )}
              </dd>
            ))}
          </div>
        )}

        {pending.length > 0 && (
          <div>
            <dt className="text-text-muted">Waiting on the build service</dt>
            {pending.map((r, i) => (
              <dd key={r.id ?? i} className="text-text-primary">
                {ACTION_LABELS[r.action] ?? r.action}
                {r.commit ? ` ${shortCommit(r.commit)}` : ''}
                {r.at ? `, asked ${formatRelative(r.at)}` : ''}
              </dd>
            ))}
          </div>
        )}

        {last && (
          <div>
            <dt className="text-text-muted">Last build</dt>
            <dd className={last.ok ? 'text-text-primary' : 'text-error'}>
              {last.ok ? 'Passed' : `Failed${last.step ? ` at ${last.step}` : ''}`}
              {last.commit ? `, ${shortCommit(last.commit)}` : ''}
              {last.at ? <span title={formatDateTime(last.at)}>, {formatRelative(last.at)}</span> : null}
            </dd>
            {last.logTail && (
              <dd>
                <details className="mt-1" open={!last.ok}>
                  <summary className="text-xs text-text-muted cursor-pointer">Log</summary>
                  <pre className="mt-1 max-h-60 overflow-auto text-xs bg-surface-tertiary rounded p-2 whitespace-pre-wrap">
                    {last.logTail}
                  </pre>
                </details>
              </dd>
            )}
          </div>
        )}
      </dl>
    </section>
  );
}
