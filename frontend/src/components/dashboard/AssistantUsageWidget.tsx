import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, assistantApi, formatBudgetUsd, formatUsd } from '@forge/sdk';
import type { AssistantUsage } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { logger } from '../../utils/logger.ts';

/** "December" from "2026-12". */
function monthName(month: string): string {
  const [y, m] = month.split('-').map(Number);
  if (!y || !m) return month;
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long' });
}

/** "Opus 5.5" from "Claude Opus 5.5": the widget line is short. */
function shortModel(model: string): string {
  return model.replace(/^Claude\s+/, '');
}

/**
 * Dashboard "Assistant usage" (AC-135): this month's Claude spend for everyone against the
 * monthly ceiling, the admin's own spend against their cap, requests today and this month,
 * and the model in use. Admins only (AC-137): the widget is not offered to members, and if
 * one still has it (e.g. after a role change) it says so instead of calling the server.
 */
export function AssistantUsageWidget() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [usage, setUsage] = useState<AssistantUsage | null>(null);
  const [error, setError] = useState<'forbidden' | 'failed' | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    let live = true;
    assistantApi
      .usage()
      .then((u) => {
        if (!live) return;
        // The admin-only fields are missing: the server no longer sees this user as admin.
        if (u.totalUsd === null || u.ceilingUsd === null) setError('forbidden');
        else setUsage(u);
      })
      .catch((e) => {
        logger.warn('dashboard', 'Assistant usage fetch failed', e);
        if (live) setError(e instanceof ApiError && e.status === 403 ? 'forbidden' : 'failed');
      });
    return () => {
      live = false;
    };
  }, [isAdmin]);

  if (!isAdmin || error === 'forbidden') {
    return (
      <div className="flex h-full items-center justify-center text-center text-sm text-text-muted">
        Assistant usage is for admins only
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-text-muted">
        Could not load assistant usage
      </div>
    );
  }
  if (!usage) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-text-muted">Loading...</div>
    );
  }

  const total = usage.totalUsd ?? 0;
  const ceiling = usage.ceilingUsd ?? 0;
  const pct = ceiling > 0 ? Math.min(100, (total / ceiling) * 100) : 0;
  const counts: string[] = [];
  if (usage.requestsToday !== null) counts.push(`${usage.requestsToday} requests today`);
  if (usage.requestsMonth !== null) {
    counts.push(`${usage.requestsMonth} ${counts.length ? '' : 'requests '}this month`);
  }
  const modelLabel =
    usage.provider === 'local'
      ? `${usage.model || 'Local model'} (Claude off)`
      : usage.claudeConfigured
        ? shortModel(usage.model)
        : 'Local model (Claude not set up)';

  return (
    <Link
      to="/assistant/usage"
      className="flex h-full flex-col gap-1.5 rounded -m-1 p-1 hover:bg-surface-tertiary transition-colors"
      aria-label={`Assistant usage for ${monthName(usage.month)}: ${formatUsd(total)} of ${formatBudgetUsd(ceiling)} cap. Open usage details`}
    >
      <span className="text-xs text-text-muted">{monthName(usage.month)}</span>
      <span className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold text-text-primary" data-testid="usage-total">
          {formatUsd(total)}
        </span>
        <span className="text-sm text-text-secondary">of {formatBudgetUsd(ceiling)} cap</span>
      </span>
      <div
        role="progressbar"
        aria-label="Share of the monthly cap used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="h-1.5 w-full rounded-full bg-surface-tertiary overflow-hidden"
      >
        <div
          className={`h-full rounded-full ${pct >= 90 ? 'bg-error' : pct >= 75 ? 'bg-warning' : 'bg-accent'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-xs text-text-secondary" data-testid="usage-counts">
        {[...counts, modelLabel].join(' · ')}
      </span>
      <span className="text-xs text-text-muted">
        You: {formatUsd(usage.spentUsd)} of {formatBudgetUsd(usage.budgetUsd)}
      </span>
    </Link>
  );
}
