import { getApiClient } from '../configure.ts';
import { ServerError, ServiceUnavailableError } from '../errors.ts';
import { adminConfigApi } from './adminConfig.ts';
import { isPending, pendingRetryTiming } from './pending.ts';
import type { Pending } from './pending.ts';

/** What one briefs-import check did (POST /api/v1/admin/automation/check). */
export interface AutomationCheckResult {
  created: number;
  updated: number;
  unchanged: number;
  skippedTooLarge: string[];
  newTitles: string[];
  treeUnchanged: boolean;
  /** False when the check ran out of its in-request budget and continues on the scheduler. */
  complete: boolean;
}

interface RawCheckResult {
  created?: number;
  updated?: number;
  unchanged?: number;
  skipped_too_large?: string[];
  new_titles?: string[];
  tree_unchanged?: boolean;
  complete?: boolean;
}

function mapCheckResult(r: RawCheckResult | undefined | null): AutomationCheckResult {
  return {
    created: r?.created ?? 0,
    updated: r?.updated ?? 0,
    unchanged: r?.unchanged ?? 0,
    skippedTooLarge: Array.isArray(r?.skipped_too_large) ? r.skipped_too_large : [],
    newTitles: Array.isArray(r?.new_titles) ? r.new_titles : [],
    treeUnchanged: r?.tree_unchanged ?? false,
    complete: r?.complete ?? true,
  };
}

/**
 * The last import check, from runtime config key `automation_import_status`
 * (D-32). Admins read it through GET /api/v1/admin/config.
 */
export interface AutomationImportStatus {
  lastRunAt: string | null;
  ok: boolean;
  error: string | null;
  lastSuccessAt: string | null;
  result: AutomationCheckResult | null;
}

export const AUTOMATION_IMPORT_STATUS_KEY = 'automation_import_status';

/** Parse the stored status value; null when missing or not the expected JSON. */
export function parseAutomationImportStatus(
  raw: string | null | undefined,
): AutomationImportStatus | null {
  if (!raw) return null;
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
  return {
    lastRunAt: str(o.last_run_at),
    ok: o.ok === true,
    error: str(o.error),
    lastSuccessAt: str(o.last_success_at),
    result:
      o.result && typeof o.result === 'object' ? mapCheckResult(o.result as RawCheckResult) : null,
  };
}

/** One line for the admin: what the last check found, or why it failed. */
export function describeAutomationCheck(r: AutomationCheckResult): string {
  const parts: string[] = [];
  if (r.created > 0) parts.push(`${r.created} new`);
  if (r.updated > 0) parts.push(`${r.updated} updated`);
  if (r.skippedTooLarge.length > 0) parts.push(`${r.skippedTooLarge.length} too large, skipped`);
  let line = parts.length > 0 ? parts.join(', ') : 'Nothing new';
  if (!r.complete) line += ' (still checking, more to come)';
  return line;
}

/**
 * How long Check now waits for its check, in status reads about a second apart (fix list
 * 32). A check holds the scheduler for at most ~30 s (20 s of work plus a 10 s GitHub
 * timeout); a busy scheduler can add a little.
 */
export const CHECK_NOW_POLLS = 90;

type QueuedCheck = Pending & { previous_run_at?: string | null };

export const automationApi = {
  /**
   * Admin only. Runs one briefs-import check now (AC-59). Since fix list 32 the server
   * queues it on its scheduler and answers 202; this then reads the import status until
   * a newer check shows up, and returns its result (or throws its error). An older server
   * answers 200 with the result straight away.
   */
  async check(): Promise<AutomationCheckResult> {
    const res = await getApiClient().post<RawCheckResult | QueuedCheck>('/api/v1/admin/automation/check', {});
    if (!isPending(res)) return mapCheckResult(res as RawCheckResult);
    const previous = (res as QueuedCheck).previous_run_at ?? null;
    const wait = Math.min(Math.max(res.retry_after_ms ?? 1000, 100), 2000);
    for (let i = 0; i < CHECK_NOW_POLLS; i++) {
      await pendingRetryTiming.sleep(wait);
      const { config } = await adminConfigApi.get();
      const status = parseAutomationImportStatus(config[AUTOMATION_IMPORT_STATUS_KEY]);
      if (!status || !status.lastRunAt || status.lastRunAt === previous) continue;
      if (!status.ok) throw new ServerError(500, status.error ?? 'Check failed');
      return status.result ?? mapCheckResult(null);
    }
    throw new ServiceUnavailableError('The check is still running. Look again in a minute.');
  },
};
