import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { assistantApi } from '@forge/sdk';
import type { AssistantUsage } from '@forge/sdk';
import { AssistantTab } from './AssistantTab.tsx';

vi.mock('@forge/sdk', async (orig) => ({
  ...(await orig<typeof import('@forge/sdk')>()),
  assistantApi: { usage: vi.fn() },
}));
const auth = vi.hoisted(() => ({ role: 'member' }));
vi.mock('../../hooks/useAuth.ts', () => ({ useAuth: () => ({ user: { id: 1, role: auth.role } }) }));

const api = vi.mocked(assistantApi);

function usage(over: Partial<AssistantUsage> = {}): AssistantUsage {
  return {
    month: '2026-12', spentUsd: 1.2, budgetUsd: 10, totalUsd: null, ceilingUsd: null,
    provider: 'claude', model: 'Claude Opus 5.5', claudeConfigured: true,
    requestsToday: null, requestsMonth: null, ...over,
  };
}

function renderTab() {
  return render(<MemoryRouter><AssistantTab /></MemoryRouter>);
}

beforeEach(() => {
  auth.role = 'member';
  api.usage.mockReset();
});

describe('fix items 56-57: Settings > Assistant', () => {
  test('members: the model and their own budget bar, no admin links', async () => {
    api.usage.mockResolvedValue(usage());
    renderTab();
    expect(await screen.findByText('Claude Opus 5.5')).toBeTruthy();
    const bar = screen.getByRole('meter', { name: 'Your budget this month' });
    expect(bar.getAttribute('aria-valuenow')).toBe('1.2');
    expect(screen.getByText('$1.20 of $10')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'LLM settings' })).toBeNull();
  });

  test("admins: everyone's spend and the way into LLM settings and usage", async () => {
    auth.role = 'admin';
    api.usage.mockResolvedValue(usage({ budgetUsd: 150, totalUsd: 30, ceilingUsd: 200 }));
    renderTab();
    expect(await screen.findByRole('meter', { name: 'Everyone together' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'LLM settings' }).getAttribute('href')).toBe('/settings?tab=llm');
    expect(screen.getByRole('link', { name: 'Assistant usage' }).getAttribute('href')).toBe('/settings?tab=usage');
  });

  test('a local model: no budget bar, says Claude is not spending', async () => {
    api.usage.mockResolvedValue(usage({ provider: 'local', model: 'Qwen3-14B (local)' }));
    renderTab();
    expect(await screen.findByText(/Claude isn't spending/)).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  test('a load error shows an error state that can retry', async () => {
    api.usage.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(usage());
    renderTab();
    expect(await screen.findByText("Couldn't load your Assistant usage")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Claude Opus 5.5')).toBeTruthy();
  });
});
