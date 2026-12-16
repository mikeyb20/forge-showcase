import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '@forge/sdk';
import type { AssistantUsage } from '@forge/sdk';
import { AssistantUsageWidget } from './AssistantUsageWidget.tsx';
import { AddWidgetPanel } from './AddWidgetPanel.tsx';
import { WIDGET_REGISTRY } from '../../widgetRegistry.ts';

const auth = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: auth.role } }),
}));

const { usage } = vi.hoisted(() => ({ usage: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: { usage },
}));

function adminUsage(over: Partial<AssistantUsage> = {}): AssistantUsage {
  return {
    month: '2026-12', spentUsd: 12.4, budgetUsd: 150, totalUsd: 14.9, ceilingUsd: 200,
    provider: 'claude', model: 'Claude Opus 5.5', claudeConfigured: true,
    requestsToday: 41, requestsMonth: 312, ...over,
  };
}

function renderWidget() {
  return render(
    <MemoryRouter>
      <AssistantUsageWidget />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  usage.mockReset();
  auth.role = 'admin';
});

describe('AssistantUsageWidget (AC-135)', () => {
  test("shows this month's spend against the cap, requests today and this month, and the model", async () => {
    usage.mockResolvedValue(adminUsage());
    renderWidget();
    expect((await screen.findByTestId('usage-total')).textContent).toBe('$14.90');
    expect(screen.getByText('of $200 cap')).toBeTruthy();
    expect(screen.getByText('December')).toBeTruthy();
    expect(screen.getByTestId('usage-counts').textContent).toBe(
      '41 requests today · 312 this month · Opus 5.5',
    );
    expect(screen.getByText('You: $12.40 of $150')).toBeTruthy();
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('7');  // 14.90 of 200
    expect(screen.getByRole('link').getAttribute('href')).toBe('/assistant/usage');
  });

  test('says when Claude is off and the local model answers', async () => {
    usage.mockResolvedValue(adminUsage({ provider: 'local', model: 'Qwen3-4B (local)' }));
    renderWidget();
    expect((await screen.findByTestId('usage-counts')).textContent).toContain(
      'Qwen3-4B (local) (Claude off)',
    );
  });

  test('a full cap fills the bar and no more', async () => {
    usage.mockResolvedValue(adminUsage({ totalUsd: 250 }));
    renderWidget();
    expect((await screen.findByRole('progressbar')).getAttribute('aria-valuenow')).toBe('100');
  });

  test('error: says it could not load', async () => {
    usage.mockRejectedValue(new Error('boom'));
    renderWidget();
    expect(await screen.findByText('Could not load assistant usage')).toBeTruthy();
  });

  test('a 403 from the server says admins only (AC-137)', async () => {
    usage.mockRejectedValue(new ApiError(403, 'Admin access required'));
    renderWidget();
    expect(await screen.findByText('Assistant usage is for admins only')).toBeTruthy();
  });

  test('a reply without the admin fields also says admins only', async () => {
    usage.mockResolvedValue(adminUsage({ totalUsd: null, ceilingUsd: null }));
    renderWidget();
    expect(await screen.findByText('Assistant usage is for admins only')).toBeTruthy();
  });

  test('a member never calls the server and sees admins only (AC-137)', () => {
    auth.role = 'member';
    renderWidget();
    expect(screen.getByText('Assistant usage is for admins only')).toBeTruthy();
    expect(usage).not.toHaveBeenCalled();
  });
});

describe('Add widget: Assistant usage is offered to admins only (AC-137)', () => {
  test('the registry marks it admin-only', () => {
    const entry = WIDGET_REGISTRY.find((e) => e.type === 'assistant_usage');
    expect(entry?.adminOnly).toBe(true);
    expect(entry?.label).toBe('Assistant Usage');
  });

  test('admins see it and can add it', () => {
    const onAdd = vi.fn();
    render(<AddWidgetPanel onAdd={onAdd} onClose={() => {}} />);
    const row = screen.getByText('Assistant Usage').closest('div.flex')!;
    fireEvent.click(row.querySelector('button')!);
    expect(onAdd).toHaveBeenCalledWith('assistant_usage');
  });

  test('members do not see it, but still see every other widget', () => {
    auth.role = 'member';
    render(<AddWidgetPanel onAdd={() => {}} onClose={() => {}} />);
    expect(screen.queryByText('Assistant Usage')).toBeNull();
    expect(screen.getByText('Weather')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Add/ })).toHaveLength(
      WIDGET_REGISTRY.filter((e) => !e.adminOnly).length,
    );
  });
});
