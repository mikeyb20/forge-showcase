import { getApiClient } from '../configure.ts';

export interface AdminConfigResponse {
  config: Record<string, string>;
}

/**
 * Audit S-08: the runtime_config keys PUT /api/v1/admin/config accepts; any other key is
 * refused (400) and nothing is written. Must equal DashboardService::editableConfigKeys() on
 * the server (server/tests/test_dashboard.cpp checks). Empty today: every key the server keeps
 * is state owned by one feature and changed on that feature's own page.
 */
export const ADMIN_CONFIG_EDITABLE_KEYS: readonly string[] = [];

/** True when the Server config page may edit `key` (S-08). */
export function isEditableConfigKey(key: string): boolean {
  return ADMIN_CONFIG_EDITABLE_KEYS.includes(key);
}

export const adminConfigApi = {
  get(): Promise<AdminConfigResponse> {
    return getApiClient().get<AdminConfigResponse>('/api/v1/admin/config');
  },

  // Upserts the given key/value pairs and returns the full config. Only keys on
  // ADMIN_CONFIG_EDITABLE_KEYS are accepted.
  update(patch: Record<string, string>): Promise<AdminConfigResponse> {
    return getApiClient().put<AdminConfigResponse>('/api/v1/admin/config', patch);
  },
};

/**
 * Audit S-01: a version of the automation repo's scripts/todos.py that Forge will not run
 * until an admin approves it. `sha256` is "missing" when the script is gone (can't be approved).
 */
export interface TodoScriptReview {
  sha256: string;
  commit: string | null;
  commitUrl: string | null;
  seenAt: string;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

function isRecord(v: unknown): v is { [key: string]: unknown } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function mapTodoScriptReview(raw: unknown): TodoScriptReview | null {
  if (!isRecord(raw)) return null;
  const r = raw;
  const sha256 = str(r.sha256);
  if (!sha256) return null;
  return { sha256, commit: str(r.commit), commitUrl: str(r.commit_url), seenAt: str(r.seen_at) ?? '' };
}

export const todoScriptApi = {
  /** The version waiting for review, or null. */
  async review(): Promise<TodoScriptReview | null> {
    const res = await getApiClient().get<{ review?: unknown }>('/api/v1/admin/todo-sync/review');
    return mapTodoScriptReview(res?.review);
  },

  /** Approve that exact version; needs the admin's password and a two-step code. */
  approve(sha256: string, password: string, code: string): Promise<void> {
    return getApiClient().post<void>('/api/v1/admin/todo-sync/approve', { sha256, password, code });
  },
};
