import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { assistantApi, errorMessage, formatBudgetUsd } from '@forge/sdk';
import type { AssistantUsage } from '@forge/sdk';
import { Spinner } from '../common/Spinner.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { budgetBarClass, budgetShare } from '../assistant/budget.ts';
import { SettingsPanel } from './SettingsPanel.tsx';
import { settingsPath } from './settingsTabs.ts';
import { useAuth } from '../../hooks/useAuth.ts';
import { logger } from '../../utils/logger.ts';

function BudgetBar({ label, spent, budget }: { label: string; spent: number; budget: number }) {
  const share = budgetShare({ spentUsd: spent, budgetUsd: budget });
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-text-secondary">{label}</span>
        <span className="text-text-primary tabular-nums">
          {formatBudgetUsd(spent)} of {formatBudgetUsd(budget)}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={budget}
        aria-valuenow={Math.min(spent, budget)}
        className="h-2 rounded-full bg-surface-tertiary overflow-hidden"
      >
        <div
          className={`h-full rounded-full ${budgetBarClass(share)}`}
          style={{ width: `${Math.max(share * 100, 1)}%` }}
        />
      </div>
    </div>
  );
}

const linkClass =
  'inline-flex items-center px-4 py-2 rounded-md text-sm font-medium bg-tonal hover:bg-tonal-hover text-on-tonal ' +
  'ring-1 ring-inset ring-tonal-border transition-colors';

/**
 * Settings > Assistant (fix items 56-57): which model answers you and this month's Claude spend
 * against your budget. Admins also see everyone's spend and get the way into the admin
 * Assistant pages (LLM settings with routing, models and the storage map; usage), which used to
 * hang off the Assistant page's header.
 */
export function AssistantTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [usage, setUsage] = useState<AssistantUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    assistantApi
      .usage()
      .then((u) => live && setUsage(u))
      .catch((e) => {
        logger.warn('api', 'Assistant usage fetch failed', e);
        if (live) setError(errorMessage(e, 'Could not load your Assistant usage.'));
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  return (
    <div className="space-y-8">
      <SettingsPanel title="Your Assistant" hint="The model that answers you and this month's Claude spend.">
        {error ? (
          <ErrorState title="Couldn't load your Assistant usage" description={error} onRetry={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }} />
        ) : !usage ? (
          <Spinner />
        ) : (
          <div className="flex flex-col gap-4" data-testid="assistant-tab-usage">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-text-muted">Model</dt>
              <dd className="text-text-primary">{usage.model || 'Local model'}</dd>
              <dt className="text-text-muted">Month</dt>
              <dd className="text-text-primary">{usage.month}</dd>
            </dl>
            {usage.provider === 'local' ? (
              <p className="text-sm text-text-secondary">A local model answers, so Claude isn't spending.</p>
            ) : !usage.claudeConfigured ? (
              <p className="text-sm text-text-secondary">Claude isn't set up on this server; the local model answers.</p>
            ) : (
              <BudgetBar label="Your budget this month" spent={usage.spentUsd} budget={usage.budgetUsd} />
            )}
            {isAdmin && usage.totalUsd !== null && usage.ceilingUsd !== null && (
              <BudgetBar label="Everyone together" spent={usage.totalUsd} budget={usage.ceilingUsd} />
            )}
            {!isAdmin && (
              <p className="text-xs text-text-muted">The budget is set by the server's admin.</p>
            )}
          </div>
        )}
      </SettingsPanel>

      {isAdmin && (
        <SettingsPanel
          title="Admin"
          hint="Models, routing, local models, budgets and the storage map, and what the Assistant has cost."
        >
          <div className="flex flex-wrap gap-2">
            <Link to={settingsPath('llm')} className={linkClass}>
              LLM settings
            </Link>
            <Link to={settingsPath('usage')} className={linkClass}>
              Assistant usage
            </Link>
          </div>
        </SettingsPanel>
      )}
    </div>
  );
}
