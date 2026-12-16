import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { CHECK_NOW_POLLS, automationApi, describeAutomationCheck, parseAutomationImportStatus } from './automation.ts';
import { pendingRetryTiming } from './pending.ts';
import { ServiceUnavailableError } from '../errors.ts';

beforeEach(() => {
  mockClient.post.mockReset();
  mockClient.get.mockReset();
  vi.spyOn(pendingRetryTiming, 'sleep').mockImplementation(async () => undefined);
});

const statusConfig = (status: Record<string, unknown> | null) => ({
  config: status ? { automation_import_status: JSON.stringify(status) } : {},
});

describe('automationApi.check (AC-59)', () => {
  test('posts to the admin endpoint and maps the counts', async () => {
    mockClient.post.mockResolvedValue({
      created: 1, updated: 0, unchanged: 4, skipped_too_large: [], new_titles: ['Morning brief'],
      created_in_check: 1, tree_unchanged: false, complete: true,
    });
    const r = await automationApi.check();
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/admin/automation/check', {});
    expect(r).toEqual({
      created: 1, updated: 0, unchanged: 4, skippedTooLarge: [], newTitles: ['Morning brief'],
      treeUnchanged: false, complete: true,
    });
  });
});

describe('fix list 32: Check now runs on the server\'s scheduler', () => {
  const result = { created: 2, updated: 0, unchanged: 1, skipped_too_large: [], new_titles: ['A', 'B'], tree_unchanged: false, complete: true };

  test('202 pending: reads the status until a newer check shows up, then returns its result', async () => {
    mockClient.post.mockResolvedValue({ pending: true, retry_after_ms: 1000, state: 'checking', previous_run_at: '2026-12-10T10:00:00Z' });
    mockClient.get
      .mockResolvedValueOnce(statusConfig({ last_run_at: '2026-12-10T10:00:00Z', ok: true, result }))
      .mockResolvedValueOnce(statusConfig({ last_run_at: '2026-12-10T12:00:00Z', ok: true, result }));
    const r = await automationApi.check();
    expect(r.created).toBe(2);
    expect(r.newTitles).toEqual(['A', 'B']);
    expect(mockClient.get).toHaveBeenCalledTimes(2);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/admin/config');
  });

  test('a first-ever check (no previous run) and a failed check throw its error', async () => {
    mockClient.post.mockResolvedValue({ pending: true, previous_run_at: null });
    mockClient.get
      .mockResolvedValueOnce(statusConfig(null))
      .mockResolvedValueOnce(statusConfig({ last_run_at: '2026-12-10T12:00:00Z', ok: false, error: 'GitHub said 401' }));
    await expect(automationApi.check()).rejects.toThrow('GitHub said 401');
  });

  test('gives up after its polls', async () => {
    mockClient.post.mockResolvedValue({ pending: true, previous_run_at: 'x' });
    mockClient.get.mockResolvedValue(statusConfig({ last_run_at: 'x', ok: true }));
    await expect(automationApi.check()).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mockClient.get).toHaveBeenCalledTimes(CHECK_NOW_POLLS);
  });
});

describe('describeAutomationCheck', () => {
  const base = { created: 0, updated: 0, unchanged: 3, skippedTooLarge: [], newTitles: [], treeUnchanged: true, complete: true };
  test('nothing new', () => expect(describeAutomationCheck(base)).toBe('Nothing new'));
  test('counts and incomplete', () => {
    expect(describeAutomationCheck({ ...base, created: 2, updated: 1, skippedTooLarge: ['x'], complete: false }))
      .toBe('2 new, 1 updated, 1 too large, skipped (still checking, more to come)');
  });
});

describe('parseAutomationImportStatus (D-32)', () => {
  test('ok status with a result', () => {
    const s = parseAutomationImportStatus(JSON.stringify({
      last_run_at: '2026-12-08T10:20:00Z', ok: true, error: null,
      last_success_at: '2026-12-08T10:20:00Z', result: { created: 1, complete: true },
    }));
    expect(s?.ok).toBe(true);
    expect(s?.lastRunAt).toBe('2026-12-08T10:20:00Z');
    expect(s?.error).toBeNull();
    expect(s?.result?.created).toBe(1);
  });
  test('failed status keeps the error', () => {
    const s = parseAutomationImportStatus(JSON.stringify({
      last_run_at: '2026-12-08T10:20:00Z', ok: false, error: 'GitHub said 401', last_success_at: null,
    }));
    expect(s?.ok).toBe(false);
    expect(s?.error).toBe('GitHub said 401');
    expect(s?.result).toBeNull();
  });
  test('missing or junk', () => {
    expect(parseAutomationImportStatus(undefined)).toBeNull();
    expect(parseAutomationImportStatus('not json')).toBeNull();
    expect(parseAutomationImportStatus('[1]')).toBeNull();
  });
});
