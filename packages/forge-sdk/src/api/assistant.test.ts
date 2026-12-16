import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import {
  ASSISTANT_WAIT_MS,
  assistantApi,
  assistantModelLine,
  assistantUsageLine,
  localMinute,
  mapAssistantReply,
  mapAssistantUsage,
  formatUsd,
  formatBudgetUsd,
  mapAssistantUsageSummary,
  mapAssistantSettingsView,
  assistantLlmSettingsToRaw,
  mapAssistantLocalModels,
  localModelOptionLabel,
  formatModelSize,
} from './assistant.ts';
import { NetworkError } from '../errors.ts';

beforeEach(() => {
  mockClient.post.mockReset();
  mockClient.get.mockReset();
  mockClient.put.mockReset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const job = { job_id: 'j1', poll_after_ms: 500 };

const navigateReply = {
  status: 'done',
  skill: 'navigate',
  tier: 'read',
  message: 'Opening Calendar.',
  data: { kind: 'navigate', page: { key: 'calendar', path: '/calendar', label: 'Calendar' } },
};

describe('assistantApi.ask', () => {
  test('sends message, local minute and timezone; polls the job; maps the reply', async () => {
    mockClient.post.mockResolvedValue(job);
    mockClient.get
      .mockResolvedValueOnce({ status: 'pending', poll_after_ms: 500 })
      .mockResolvedValueOnce(navigateReply);
    const p = assistantApi.ask({ message: 'open calendar' }, new Date(2026, 10, 22, 9, 5));
    await vi.advanceTimersByTimeAsync(1_000);
    const res = await p;
    expect(mockClient.get).toHaveBeenCalledTimes(2);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/jobs/j1');
    const [url, body] = mockClient.post.mock.calls[0]!;
    expect(url).toBe('/api/v1/assistant');
    expect(body.message).toBe('open calendar');
    expect(body.now_local).toBe('2026-11-22T09:05');
    expect(typeof body.timezone).toBe('string');
    expect(body.history).toBeUndefined();
    expect(res).toEqual({
      status: 'done',
      skill: 'navigate',
      tier: 'read',
      message: 'Opening Calendar.',
      data: navigateReply.data,
      page: { key: 'calendar', path: '/calendar', label: 'Calendar' },
      confirmToken: null,
      expiresIn: null,
      model: null,
      provider: null,
      fellBack: false,
      requestId: null,
    });
  });

  test('keeps only the last 6 history turns', async () => {
    mockClient.post.mockResolvedValue(job);
    mockClient.get.mockResolvedValue(navigateReply);
    const history = Array.from({ length: 9 }, (_, i) => ({ role: 'user' as const, content: String(i) }));
    const p = assistantApi.ask({ message: 'x', history });
    await vi.advanceTimersByTimeAsync(500);
    await p;
    const body = mockClient.post.mock.calls[0]![1];
    expect(body.history).toHaveLength(6);
    expect(body.history[0].content).toBe('3');
  });
});

describe('assistantApi.ask waiting', () => {
  test('gives up with a NetworkError when the model never answers', async () => {
    mockClient.post.mockResolvedValue(job);
    mockClient.get.mockResolvedValue({ status: 'pending', poll_after_ms: 2_000 });
    const p = assistantApi.ask({ message: 'x' });
    const check = expect(p).rejects.toBeInstanceOf(NetworkError);
    await vi.advanceTimersByTimeAsync(ASSISTANT_WAIT_MS + 2_000);
    await check;
  });

  test('a server error from the poll is thrown', async () => {
    mockClient.post.mockResolvedValue(job);
    mockClient.get.mockRejectedValue(new Error('model down'));
    const p = assistantApi.ask({ message: 'x' });
    const check = expect(p).rejects.toThrow('model down');
    await vi.advanceTimersByTimeAsync(500);
    await check;
  });

  test('an abort signal stops the wait', async () => {
    mockClient.post.mockResolvedValue(job);
    mockClient.get.mockResolvedValue({ status: 'pending' });
    const ctrl = new AbortController();
    const p = assistantApi.ask({ message: 'x' }, new Date(), { signal: ctrl.signal });
    const check = expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(600);
    ctrl.abort();
    await check;
  });

  test('a submit without a job id is rejected', async () => {
    mockClient.post.mockResolvedValue({});
    await expect(assistantApi.ask({ message: 'x' })).rejects.toThrow('Invalid assistant reply');
  });
});

describe('assistantApi.confirm', () => {
  test('posts the token and maps the result', async () => {
    mockClient.post.mockResolvedValue({
      status: 'done', skill: 'delete_note', tier: 'confirm', message: 'Note deleted.',
      data: { kind: 'deleted', what: 'note' },
    });
    const res = await assistantApi.confirm('abc');
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/assistant/confirm', { token: 'abc' });
    expect(res.status).toBe('done');
    expect(res.data?.kind).toBe('deleted');
  });
});

describe('mapAssistantReply', () => {
  test('confirmation fields', () => {
    const res = mapAssistantReply({
      status: 'needs_confirmation', skill: 'delete_note', tier: 'confirm',
      message: 'Delete the note "x"?', confirm_token: 't1', expires_in: 300,
    });
    expect(res.confirmToken).toBe('t1');
    expect(res.expiresIn).toBe(300);
    expect(res.data).toBeNull();
  });

  test('rejects malformed replies', () => {
    expect(() => mapAssistantReply(null)).toThrow();
    expect(() => mapAssistantReply({ ...navigateReply, status: 'weird' })).toThrow();
    expect(() => mapAssistantReply({ ...navigateReply, tier: 'admin' })).toThrow();
    expect(() => mapAssistantReply({ ...navigateReply, message: 3 })).toThrow();
  });

  test('drops off-site pages', () => {
    for (const path of ['https://evil.example', '//evil.example', 'javascript:alert(1)']) {
      const res = mapAssistantReply({
        ...navigateReply, data: { kind: 'navigate', page: { key: 'x', path, label: 'X' } },
      });
      expect(res.page).toBeNull();
    }
  });

  test('model label, provider and fallback flag', () => {
    const res = mapAssistantReply({
      ...navigateReply, model: 'Claude Opus 5.5', provider: 'claude', fell_back: false,
    });
    expect(res.model).toBe('Claude Opus 5.5');
    expect(res.provider).toBe('claude');
    expect(res.fellBack).toBe(false);
    const local = mapAssistantReply({
      ...navigateReply, model: 'Qwen3-4B (local)', provider: 'local', fell_back: true,
    });
    expect(local.model).toBe('Qwen3-4B (local)');
    expect(local.fellBack).toBe(true);
    // Unknown or wrong-typed values are dropped, not trusted.
    const odd = mapAssistantReply({ ...navigateReply, model: 7, provider: 'openai', fell_back: 'yes' });
    expect(odd.model).toBeNull();
    expect(odd.provider).toBeNull();
    expect(odd.fellBack).toBe(false);
  });

  test('data without a kind is ignored', () => {
    expect(mapAssistantReply({ ...navigateReply, data: { page: {} } }).data).toBeNull();
  });
});

describe('localMinute', () => {
  test('pads fields', () => {
    expect(localMinute(new Date(2026, 0, 2, 3, 4))).toBe('2026-01-02T03:04');
  });
});

describe('assistantApi.usage', () => {
  const raw = {
    month: '2026-12', spent_usd: 1.2, budget_usd: 10, provider: 'claude',
    model: 'Claude Opus 5.5', claude_configured: true,
  };

  test("gets and maps a member's own month", async () => {
    mockClient.get.mockResolvedValue(raw);
    const res = await assistantApi.usage();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/usage');
    expect(res).toEqual({
      month: '2026-12', spentUsd: 1.2, budgetUsd: 10, totalUsd: null, ceilingUsd: null,
      provider: 'claude', model: 'Claude Opus 5.5', claudeConfigured: true,
      requestsToday: null, requestsMonth: null,
    });
  });

  test('admins also get the total and the ceiling', () => {
    expect(mapAssistantUsage({ ...raw, budget_usd: 150, total_usd: 30, ceiling_usd: 200 })).toMatchObject({
      budgetUsd: 150, totalUsd: 30, ceilingUsd: 200,
    });
  });

  test('money helpers: spend to the cent, whole budgets without cents', () => {
    expect(formatUsd(12.4)).toBe('$12.40');
    expect(formatBudgetUsd(150)).toBe('$150');
    expect(formatBudgetUsd(7.5)).toBe('$7.50');
  });

  test('admins also get requests today and this month (AC-135)', () => {
    expect(mapAssistantUsage({ ...raw, requests_today: 4, requests_month: 41 })).toMatchObject({
      requestsToday: 4, requestsMonth: 41,
    });
  });

  test('rejects malformed usage', () => {
    expect(() => mapAssistantUsage(null)).toThrow();
    expect(() => mapAssistantUsage({ ...raw, spent_usd: '1' })).toThrow();
    expect(() => mapAssistantUsage({ ...raw, budget_usd: Number.NaN })).toThrow();
    expect(() => mapAssistantUsage({ ...raw, total_usd: 'x' })).toThrow();
    expect(() => mapAssistantUsage({ ...raw, provider: 'other' })).toThrow();
    expect(() => mapAssistantUsage({ ...raw, claude_configured: 1 })).toThrow();
    expect(() => mapAssistantUsage({ ...raw, requests_today: '4' })).toThrow();
    expect(() => mapAssistantUsage({ ...raw, requests_month: null })).toThrow();
  });
});

describe('assistantApi.usageSummary', () => {
  const raw = {
    range: '7d', from: '2026-12-02', to: '2026-12-08', timezone: 'America/Toronto',
    days: [{ day: '2026-12-08', requests: 3, cost_usd: 0.024, failures: 1 }],
    totals: {
      requests: 3, cost_usd: 0.024, failures: 1, avg_duration_ms: 1200,
      input_tokens: 3000, output_tokens: 600,
    },
    by_model: [{ provider: 'claude', model: 'Claude Opus 5.5', requests: 3, cost_usd: 0.024 }],
    by_skill: [{ skill: 'answer', requests: 3, cost_usd: 0.024 }],
    by_user: [
      { user_id: 1, username: 'michael', requests: 2, cost_usd: 0.016 },
      { user_id: null, username: null, requests: 1, cost_usd: 0.008 },
    ],
  };

  test('gets the range and maps it', async () => {
    mockClient.get.mockResolvedValue(raw);
    const res = await assistantApi.usageSummary('7d');
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/usage/summary?range=7d');
    expect(res.days).toEqual([{ day: '2026-12-08', requests: 3, costUsd: 0.024, failures: 1 }]);
    expect(res.totals.avgDurationMs).toBe(1200);
    expect(res.byModel[0]).toEqual({ provider: 'claude', model: 'Claude Opus 5.5', requests: 3, costUsd: 0.024 });
    expect(res.byUser[1]).toEqual({ userId: null, username: null, requests: 1, costUsd: 0.008 });
  });

  test('defaults to 30 days', async () => {
    mockClient.get.mockResolvedValue({ ...raw, range: '30d' });
    await assistantApi.usageSummary();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/usage/summary?range=30d');
  });

  test('rejects malformed summaries', () => {
    expect(() => mapAssistantUsageSummary(null)).toThrow();
    expect(() => mapAssistantUsageSummary({ ...raw, range: '1y' })).toThrow();
    expect(() => mapAssistantUsageSummary({ ...raw, days: [{ day: 1 }] })).toThrow();
    expect(() => mapAssistantUsageSummary({ ...raw, by_model: [{ ...raw.by_model[0], provider: 'x' }] })).toThrow();
    expect(() => mapAssistantUsageSummary({ ...raw, totals: { ...raw.totals, requests: 'many' } })).toThrow();
  });
});

describe('assistant labels', () => {
  test('model line under an answer', () => {
    const base = mapAssistantReply(navigateReply);
    expect(assistantModelLine(base)).toBeNull();
    expect(assistantModelLine({ ...base, model: 'Claude Opus 5.5' })).toBe('Claude Opus 5.5');
    expect(assistantModelLine({ ...base, model: 'Qwen3-4B (local)', fellBack: true })).toBe(
      'Qwen3-4B (local) · fallback',
    );
  });

  test('usage footer line', () => {
    const u = {
      month: '2026-12', spentUsd: 1.2, budgetUsd: 10, totalUsd: null, ceilingUsd: null,
      provider: 'claude' as const, model: 'Claude Opus 5.5', claudeConfigured: true, requestsToday: null, requestsMonth: null,
    };
    expect(assistantUsageLine(u)).toBe('Claude Opus 5.5 · $1.20 of $10 this month');
    expect(assistantUsageLine({ ...u, spentUsd: 12.345, budgetUsd: 150, totalUsd: 30, ceilingUsd: 200 })).toBe(
      'Claude Opus 5.5 · $12.35 of $150 this month · everyone $30.00 of $200',
    );
    expect(assistantUsageLine({ ...u, budgetUsd: 7.5 })).toBe('Claude Opus 5.5 · $1.20 of $7.50 this month');
    expect(assistantUsageLine({ ...u, claudeConfigured: false })).toBe(
      'Claude not set up · the local model answers',
    );
    expect(assistantUsageLine({ ...u, provider: 'local', model: 'Qwen3-4B (local)' })).toBe(
      'Qwen3-4B (local) · Claude off',
    );
  });
});

describe('Fix 7: routing groups, feedback and LLM settings', () => {
  const rawSettings = {
    routing: true,
    default: { provider: 'claude', model: '' },
    router: { provider: 'local', model: '' },
    groups: { music: { provider: 'local', model: 'qwen3-1.7b' } },
    local: {
      url: 'http://127.0.0.1:8091', model: 'qwen3-4b-instruct-2507', label: 'Qwen3-4B (local)',
      timeout_seconds: 20, max_tokens: 256, temperature: 0, top_p: 1, context_length: 4096,
      system_prompt: '', stop: ['###'],
    },
    claude: { model: 'claude-opus-5-5', max_tokens: 4096, effort: 'low' },
  };
  const rawView = {
    settings: rawSettings,
    defaults_from_config: { ...rawSettings, router: null, groups: {} },
    claude_models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    groups: [{ name: 'music', description: 'Music', skills: ['play_music', 'music_control'] }],
    claude_configured: true,
    budgets: { admin_usd: 150, user_usd: 10, total_usd: 200 },
  };

  test('a reply carries its request id', () => {
    expect(mapAssistantReply({ ...navigateReply, request_id: 'abc' }).requestId).toBe('abc');
    expect(mapAssistantReply(navigateReply).requestId).toBeNull();
  });

  test('summary maps by_group, and is empty from an older server', () => {
    const base = {
      range: '7d', from: '2026-12-02', to: '2026-12-08', timezone: 'UTC', days: [],
      totals: { requests: 0, cost_usd: 0, failures: 0, avg_duration_ms: 0, input_tokens: 0, output_tokens: 0 },
      by_model: [], by_skill: [], by_user: [],
    };
    expect(mapAssistantUsageSummary(base).byGroup).toEqual([]);
    const res = mapAssistantUsageSummary({
      ...base,
      by_group: [{
        group: 'music', provider: 'local', model: 'Qwen3-4B (local)', requests: 4, failures: 1,
        avg_duration_ms: 900, cost_usd: 0, good: 2, bad: 1,
      }],
    });
    expect(res.byGroup[0]).toEqual({
      group: 'music', stage: 'pick', provider: 'local', model: 'Qwen3-4B (local)', requests: 4,
      failures: 1, avgDurationMs: 900, costUsd: 0, good: 2, bad: 1,
    });
    expect(() => mapAssistantUsageSummary({ ...base, by_group: [{ group: 'x' }] })).toThrow();
  });

  test('feedback posts the request id and rating', async () => {
    mockClient.post.mockResolvedValue({ request_id: 'abc', rating: -1 });
    await assistantApi.feedback('abc', -1);
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/assistant/feedback', {
      request_id: 'abc',
      rating: -1,
    });
  });

  test('settings map to camelCase and back to the same server shape', async () => {
    mockClient.get.mockResolvedValue(rawView);
    const view = await assistantApi.settings();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/settings');
    expect(view.settings.defaultModel).toEqual({ provider: 'claude', model: '' });
    expect(view.settings.local.contextLength).toBe(4096);
    expect(view.settings.groups.music).toEqual({ provider: 'local', model: 'qwen3-1.7b' });
    expect(view.defaultsFromConfig.router).toBeNull();
    expect(view.budgets).toEqual({ adminUsd: 150, userUsd: 10, totalUsd: 200 });
    expect(view.groups[0]!.skills).toEqual(['play_music', 'music_control']);
    expect(assistantLlmSettingsToRaw(view.settings)).toEqual(rawSettings);

    mockClient.put.mockResolvedValue(rawView);
    await assistantApi.updateSettings(view.settings);
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/assistant/settings', rawSettings);
  });

  test('rejects malformed settings', () => {
    expect(() => mapAssistantSettingsView(null)).toThrow();
    expect(() => mapAssistantSettingsView({ ...rawView, settings: { ...rawSettings, routing: 'yes' } })).toThrow();
    expect(() =>
      mapAssistantSettingsView({ ...rawView, settings: { ...rawSettings, default: { provider: 'gpt' } } }),
    ).toThrow();
    expect(() =>
      mapAssistantSettingsView({ ...rawView, settings: { ...rawSettings, claude: { ...rawSettings.claude, effort: 'huge' } } }),
    ).toThrow();
    expect(() => mapAssistantSettingsView({ ...rawView, budgets: {} })).toThrow();
  });
});

describe('Fix 24: local model list', () => {
  beforeEach(() => mockClient.get.mockReset());

  test('maps the list, skips bad rows and duplicate ids', () => {
    const out = mapAssistantLocalModels({
      models: [
        { id: 'Qwen3-8B', file: 'Qwen3-8B.gguf', on_disk: true, served: true, size_bytes: 5_030_000_000, status: 'loaded' },
        { id: 'tiny', file: 'tiny.gguf', on_disk: true, served: false, size_bytes: 640_000_000, status: null },
        { id: 'Qwen3-8B', served: true },
        { id: '' },
        'junk',
      ],
      endpoint_url: 'http://127.0.0.1:8091',
      endpoint_reachable: true,
      models_dir: '/srv/models',
      folder_error: null,
      pending: false,
    });
    expect(out.models.map((m) => m.id)).toEqual(['Qwen3-8B', 'tiny']);
    expect(out.models[0]).toEqual({
      id: 'Qwen3-8B', file: 'Qwen3-8B.gguf', onDisk: true, served: true, sizeBytes: 5_030_000_000, status: 'loaded',
    });
    expect(out.endpointReachable).toBe(true);
    expect(out.modelsDir).toBe('/srv/models');
    expect(out.pending).toBe(false);
    expect(localModelOptionLabel(out.models[0]!)).toBe('Qwen3-8B · loaded · 5.0 GB');
    expect(localModelOptionLabel(out.models[1]!)).toBe('tiny · on disk only · 640 MB');
  });

  test('no endpoint, pending, and a bad body', () => {
    const out = mapAssistantLocalModels({ models: [], endpoint_reachable: null, pending: true, folder_error: 'x' });
    expect(out.endpointReachable).toBeNull();
    expect(out.pending).toBe(true);
    expect(out.folderError).toBe('x');
    expect(() => mapAssistantLocalModels({})).toThrow();
    expect(() => mapAssistantLocalModels(null)).toThrow();
  });

  test('formatModelSize', () => {
    expect(formatModelSize(0)).toBe('');
    expect(formatModelSize(2_500)).toBe('3 KB');
    expect(formatModelSize(12_400_000)).toBe('12 MB');
    expect(formatModelSize(4_680_000_000)).toBe('4.7 GB');
  });

  test('localModels() calls the admin route, with refresh=1 when asked', async () => {
    mockClient.get.mockResolvedValue({ models: [], pending: false });
    await assistantApi.localModels();
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/assistant/local-models');
    await assistantApi.localModels(true);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/assistant/local-models?refresh=1');
  });
});
