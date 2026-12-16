import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '@forge/sdk';
import type { AssistantUsageRange, AssistantUsageSummary } from '@forge/sdk';
import { AssistantUsageSection } from './AssistantUsageSection.tsx';

const { usageSummary } = vi.hoisted(() => ({ usageSummary: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: { usageSummary },
}));


const DAYS: Record<AssistantUsageRange, number> = { '7d': 7, '30d': 30, '3m': 92, '12m': 365 };

function summary(range: AssistantUsageRange): AssistantUsageSummary {
  const n = DAYS[range];
  const days = Array.from({ length: n }, (_, i) => {
    const d = new Date(2026, 11, 8 - (n - 1 - i));
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { day, requests: i % 3, costUsd: (i % 3) * 0.02, failures: i === n - 1 ? 1 : 0 };
  });
  return {
    range, from: days[0]!.day, to: days[n - 1]!.day, timezone: 'America/Toronto', days,
    totals: {
      requests: 12, costUsd: 0.4, failures: 1, avgDurationMs: 1850,
      inputTokens: 1000, outputTokens: 200,
    },
    byModel: [
      { provider: 'claude', model: 'Claude Opus 5.5', requests: 10, costUsd: 0.4 },
      { provider: 'local', model: 'Qwen3-4B (local)', requests: 2, costUsd: 0 },
    ],
    bySkill: [
      { skill: 'answer', requests: 8, costUsd: 0.3 },
      { skill: 'list_events', requests: 4, costUsd: 0.1 },
    ],
    byUser: [
      { userId: 1, username: 'michael', requests: 11, costUsd: 0.39 },
      { userId: null, username: null, requests: 1, costUsd: 0.004 },
    ],
    byGroup: [
      { group: '', stage: 'router', provider: 'claude', model: 'Claude Haiku 5.5', requests: 12,
        failures: 0, avgDurationMs: 300, costUsd: 0.012, good: 0, bad: 0 },
      { group: 'music', stage: 'pick', provider: 'local', model: 'Qwen3-4B (local)', requests: 2, failures: 1,
        avgDurationMs: 800, costUsd: 0, good: 1, bad: 1 },
      { group: 'site', stage: 'pick', provider: 'claude', model: 'Claude Opus 5.5', requests: 10, failures: 0,
        avgDurationMs: 2100, costUsd: 0.4, good: 6, bad: 0 },
    ],
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AssistantUsageSection />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  usageSummary.mockReset();
  usageSummary.mockImplementation((r: AssistantUsageRange) => Promise.resolve(summary(r)));
});

function charts() {
  return screen.getAllByTestId('usage-chart');
}

describe('Settings > Admin > Assistant usage (AC-136, fix item 57)', () => {
  test('opens on 30 days: two per-day charts with one point per day', async () => {
    renderPage();
    await screen.findByText('By model');
    expect(usageSummary).toHaveBeenCalledWith('30d');
    expect(screen.getByRole('button', { name: '30 days' }).getAttribute('aria-pressed')).toBe('true');
    const [spend, requests] = charts();
    expect(spend!.getAttribute('aria-label')).toMatch(/^Spend per day, 30 days/);
    expect(requests!.getAttribute('aria-label')).toMatch(/^Requests per day, 30 days/);
    for (const c of charts()) {
      expect(c.getAttribute('data-points')).toBe('30');
      expect(c.querySelector('polyline')!.getAttribute('points')!.split(' ')).toHaveLength(30);
      expect(c.querySelectorAll('rect')).toHaveLength(30);  // a tooltip per day
    }
    // The values are in a table for screen readers too.
    const hidden = screen.getByRole('table', { name: 'Spend per day' });
    expect(within(hidden).getAllByRole('row')).toHaveLength(31);  // header + 30 days
  });

  test.each([
    ['7 days', '7d', 7],
    ['3 months', '3m', 92],
    ['12 months', '12m', 365],
  ] as const)('the %s chip asks for range %s and draws %i points', async (label, range, n) => {
    renderPage();
    await screen.findByText('By model');
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(usageSummary).toHaveBeenLastCalledWith(range));
    await waitFor(() => expect(charts()[0]!.getAttribute('data-points')).toBe(String(n)));
    expect(screen.getByRole('button', { name: label }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '30 days' }).getAttribute('aria-pressed')).toBe('false');
  });

  test('totals by model, skill and user, plus failures and average duration', async () => {
    renderPage();
    const byModel = await screen.findByRole('table', { name: 'By model' });
    expect(within(byModel).getByText('Claude Opus 5.5')).toBeTruthy();
    expect(within(byModel).getByText('Qwen3-4B (local)')).toBeTruthy();
    expect(within(byModel).getAllByText('$0.40')).toHaveLength(1);
    const bySkill = screen.getByRole('table', { name: 'By skill' });
    expect(within(bySkill).getByText('list_events')).toBeTruthy();
    const byUser = screen.getByRole('table', { name: 'By user' });
    expect(within(byUser).getByText('michael')).toBeTruthy();
    expect(within(byUser).getByText('Deleted or older')).toBeTruthy();
    expect(within(byUser).getByText('$0.0040')).toBeTruthy();  // sub-cent spend stays visible

    expect(screen.getByText('Failures', { selector: 'dt' }).nextSibling!.textContent).toBe('1');
    expect(screen.getByText('Average duration', { selector: 'dt' }).nextSibling!.textContent).toBe('1.9 s');
    expect(screen.getByText('Requests', { selector: 'dt' }).nextSibling!.textContent).toBe('12');
    expect(screen.getByText('Spend', { selector: 'dt' }).nextSibling!.textContent).toBe('$0.40');
  });

  test('Fix 7: by task group: requests, failures, time, spend and thumbs per group and model', async () => {
    renderPage();
    const table = await screen.findByRole('table', { name: 'By task group' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);  // header + router + 2
    // Item 19: the router's calls get their own line, under the router's model.
    const router = within(rows[1]!).getAllByRole('cell').map((c) => c.textContent);
    expect(router).toEqual(['Router', 'Claude Haiku 5.5', '12', '0', '300 ms', '$0.01', '0', '0']);
    const music = within(rows[2]!).getAllByRole('cell').map((c) => c.textContent);
    expect(music).toEqual(['music', 'Qwen3-4B (local)', '2', '1', '800 ms', '$0.00', '1', '1']);
    const site = within(rows[3]!).getAllByRole('cell').map((c) => c.textContent);
    expect(site).toEqual(['site', 'Claude Opus 5.5', '10', '0', '2.1 s', '$0.40', '6', '0']);
    expect(within(table).getByText('Good')).toBeTruthy();
    // The settings tab is one tap away.
    expect(screen.getByRole('link', { name: 'LLM settings' }).getAttribute('href')).toBe('/settings?tab=llm');
  });

  test('an empty range says so in each table', async () => {
    usageSummary.mockImplementation((r: AssistantUsageRange) =>
      Promise.resolve({ ...summary(r), byModel: [], bySkill: [], byUser: [], byGroup: [] }),
    );
    renderPage();
    await screen.findByText('By model');
    expect(screen.getAllByText('No requests in this range')).toHaveLength(4);
  });

  test('a 403 says admins only (AC-137)', async () => {
    usageSummary.mockRejectedValue(new ApiError(403, 'Admin access required'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('Assistant usage is for admins only.');
    expect(screen.queryAllByTestId('usage-chart')).toHaveLength(0);
  });

  test('other errors say it could not load', async () => {
    usageSummary.mockRejectedValue(new Error('network'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load assistant usage.');
  });

  test('fix item 56: a visible title and one-line purpose, no back button', async () => {
    renderPage();
    await screen.findByText('By model');
    expect(screen.getByRole('heading', { level: 2, name: 'Assistant usage' })).toBeTruthy();
    expect(screen.getByText(/What the Assistant cost and how it did/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Assistant$/ })).toBeNull();
  });
});
