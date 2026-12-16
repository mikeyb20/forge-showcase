import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, assistantApi, formatUsd } from '@forge/sdk';
import type { AssistantGroupUsage, AssistantUsageRange, AssistantUsageSummary } from '@forge/sdk';
import { PageHeader } from '../../ui/PageHeader.tsx';
import { settingsPath } from '../settingsTabs.ts';
import { UsageDayChart } from '../../assistant/UsageDayChart.tsx';
import { logger } from '../../../utils/logger.ts';

const USAGE_RANGES: { value: AssistantUsageRange; label: string }[] = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '3m', label: '3 months' },
  { value: '12m', label: '12 months' },
];

/** Spend in a table cell: cents for normal amounts, more digits for sub-cent ones. */
function cost(n: number): string {
  return n > 0 && n < 0.01 ? `$${n.toFixed(4)}` : formatUsd(n);
}

function duration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

function TotalsTable({
  caption,
  nameHeader,
  rows,
}: {
  caption: string;
  nameHeader: string;
  rows: { key: string; name: string; requests: number; costUsd: number }[];
}) {
  return (
    <section className="bg-surface-secondary rounded-lg border border-border-default p-4 min-w-0">
      <table className="w-full text-sm">
        <caption className="text-left text-sm font-semibold text-text-primary pb-2">{caption}</caption>
        <thead>
          <tr className="text-xs text-text-muted">
            <th scope="col" className="text-left font-medium py-1">{nameHeader}</th>
            <th scope="col" className="text-right font-medium py-1">Requests</th>
            <th scope="col" className="text-right font-medium py-1">Spend</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={3} className="py-2 text-text-muted">No requests in this range</td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.key} className="border-t border-border-subtle">
                <td className="py-1.5 pr-2 text-text-primary break-words">{r.name}</td>
                <td className="py-1.5 text-right tabular-nums text-text-secondary">{r.requests}</td>
                <td className="py-1.5 text-right tabular-nums text-text-secondary">{cost(r.costUsd)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}

/**
 * Requests, failures, time, spend and thumbs per task group and model (Fix 7): which model
 * size each kind of task needs.
 */
function GroupTable({ rows }: { rows: AssistantGroupUsage[] }) {
  const num = 'py-1.5 text-right tabular-nums text-text-secondary';
  const head = 'text-right font-medium py-1';
  return (
    <section className="bg-surface-secondary rounded-lg border border-border-default p-4 min-w-0 overflow-x-auto">
      <table className="w-full text-sm" data-testid="usage-by-group">
        <caption className="text-left text-sm font-semibold text-text-primary pb-2">By task group</caption>
        <thead>
          <tr className="text-xs text-text-muted">
            <th scope="col" className="text-left font-medium py-1">Group</th>
            <th scope="col" className="text-left font-medium py-1">Model</th>
            <th scope="col" className={head}>Requests</th>
            <th scope="col" className={head}>Failures</th>
            <th scope="col" className={head}>Avg time</th>
            <th scope="col" className={head}>Spend</th>
            <th scope="col" className={head}><span aria-hidden="true">👍</span><span className="sr-only">Good</span></th>
            <th scope="col" className={head}><span aria-hidden="true">👎</span><span className="sr-only">Bad</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={8} className="py-2 text-text-muted">No requests in this range</td>
            </tr>
          ) : (
            rows.map((g) => (
              <tr key={`${g.stage}:${g.group}:${g.provider}:${g.model}`} className="border-t border-border-subtle">
                <td className="py-1.5 pr-2 text-text-primary">
                  {g.stage === 'router' ? 'Router' : g.group || '(before groups)'}
                </td>
                <td className="py-1.5 pr-2 text-text-secondary break-words">
                  {g.model || (g.provider === 'local' ? 'Local model' : 'Claude')}
                </td>
                <td className={num}>{g.requests}</td>
                <td className={num}>{g.failures}</td>
                <td className={num}>{duration(g.avgDurationMs)}</td>
                <td className={num}>{cost(g.costUsd)}</td>
                <td className={num}>{g.good}</td>
                <td className={num}>{g.bad}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-surface-secondary rounded-lg border border-border-default px-4 py-3">
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="text-lg font-semibold text-text-primary tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * Assistant usage (F-32, AC-136): spend and requests per day for a chosen range, totals by
 * model, skill and user, failures and average duration. Settings > Admin > Assistant usage since
 * fix item 57 (/assistant/usage redirects here). Admins only (AC-137): the tab is listed only for
 * admins and the summary endpoint answers 403 to anyone else.
 */
export function AssistantUsageSection() {
  const [range, setRange] = useState<AssistantUsageRange>('30d');
  // The last answer and the range it was for: while they differ, the new range is loading
  // and the previous numbers stay on screen, dimmed.
  const [result, setResult] = useState<{
    range: AssistantUsageRange;
    summary: AssistantUsageSummary | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    let live = true;
    assistantApi
      .usageSummary(range)
      .then((s) => {
        if (live) setResult({ range, summary: s, error: null });
      })
      .catch((e) => {
        logger.warn('api', 'Assistant usage summary fetch failed', e);
        if (!live) return;
        setResult({
          range,
          summary: null,
          error:
            e instanceof ApiError && e.status === 403
              ? 'Assistant usage is for admins only.'
              : 'Could not load assistant usage.',
        });
      });
    return () => {
      live = false;
    };
  }, [range]);

  const loading = result?.range !== range;
  const summary = result?.summary ?? null;
  const error = loading ? null : (result?.error ?? null);
  const t = summary?.totals;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        level={2}
        title="Assistant usage"
        purpose="What the Assistant cost and how it did, per day, model, task group, skill and user."
        actions={
          <Link
            to={settingsPath('llm')}
            className="px-3 py-1 rounded-full border border-border-default text-sm text-text-secondary
                       hover:bg-surface-tertiary hover:text-text-primary"
          >
            LLM settings
          </Link>
        }
      />

      <div role="group" aria-label="Range" className="flex flex-wrap gap-2">
        {USAGE_RANGES.map((r) => (
          <button
            key={r.value}
            type="button"
            aria-pressed={range === r.value}
            onClick={() => setRange(r.value)}
            className={`px-3 py-1 rounded-full border text-sm transition-colors ${
              range === r.value
                ? 'bg-accent text-on-accent border-accent'
                : 'border-border-default text-text-secondary hover:bg-surface-tertiary hover:text-text-primary'
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {loading && !summary && !error && <p className="text-sm text-text-muted">Loading...</p>}

      {summary && t && (
        <div className={`flex flex-col gap-4 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
          <p className="text-xs text-text-muted">
            {summary.from} to {summary.to} · {summary.timezone}
          </p>
          <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label="Spend" value={formatUsd(t.costUsd)} />
            <Stat label="Requests" value={String(t.requests)} />
            <Stat label="Failures" value={String(t.failures)} />
            <Stat label="Average duration" value={t.requests > 0 ? duration(t.avgDurationMs) : '—'} />
          </dl>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="bg-surface-secondary rounded-lg border border-border-default p-4">
              <UsageDayChart
                title="Spend per day"
                points={summary.days.map((d) => ({ day: d.day, value: d.costUsd }))}
                format={cost}
              />
            </section>
            <section className="bg-surface-secondary rounded-lg border border-border-default p-4">
              <UsageDayChart
                title="Requests per day"
                points={summary.days.map((d) => ({ day: d.day, value: d.requests }))}
                format={(v) => String(v)}
                color="var(--color-accent-secondary)"
              />
            </section>
          </div>

          <GroupTable rows={summary.byGroup} />

          <div className="grid gap-4 lg:grid-cols-3">
            <TotalsTable
              caption="By model"
              nameHeader="Model"
              rows={summary.byModel.map((m) => ({
                key: `${m.provider}:${m.model}`,
                name: m.model || (m.provider === 'local' ? 'Local model' : 'Claude'),
                requests: m.requests,
                costUsd: m.costUsd,
              }))}
            />
            <TotalsTable
              caption="By skill"
              nameHeader="Skill"
              rows={summary.bySkill.map((k) => ({
                key: k.skill,
                name: k.skill || '(none)',
                requests: k.requests,
                costUsd: k.costUsd,
              }))}
            />
            <TotalsTable
              caption="By user"
              nameHeader="User"
              rows={summary.byUser.map((u, i) => ({
                key: u.userId === null ? `none-${i}` : String(u.userId),
                name: u.username ?? (u.userId === null ? 'Deleted or older' : `User ${u.userId}`),
                requests: u.requests,
                costUsd: u.costUsd,
              }))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
