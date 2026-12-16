import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test } from 'vitest';
import type { AssistantUsage } from '@forge/sdk';
import { AssistantHeaderStatus } from './AssistantHeaderStatus.tsx';
import { budgetBarClass, budgetShare } from './budget.ts';

function usage(over: Partial<AssistantUsage> = {}): AssistantUsage {
  return {
    month: '2026-12', spentUsd: 0, budgetUsd: 150, totalUsd: 0, ceilingUsd: 200,
    provider: 'claude', model: 'Claude Opus 5.5', claudeConfigured: true,
    requestsToday: 0, requestsMonth: 0, ...over,
  };
}

function renderStatus(u: AssistantUsage | null) {
  return render(<MemoryRouter><AssistantHeaderStatus usage={u} /></MemoryRouter>);
}

describe('fix item 58: Assistant header status', () => {
  test('"$0 of $150" with a bar and the model chip', () => {
    renderStatus(usage());
    expect(screen.getByTestId('assistant-budget-text').textContent).toBe('$0 of $150');
    expect(screen.getByTestId('assistant-model-chip').textContent).toBe('Claude Opus 5.5');
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toBe('$0 of $150');
  });

  test('a local model: its name in the chip and "Claude off", no bar', () => {
    renderStatus(usage({ provider: 'local', model: 'Qwen3-14B (local)' }));
    expect(screen.getByTestId('assistant-model-chip').textContent).toBe('Qwen3-14B (local)');
    expect(screen.getByTestId('assistant-budget-text').textContent).toBe('Claude off');
    expect(screen.queryByRole('meter')).toBeNull();
  });

  test('no Claude key: "Claude not set up"', () => {
    renderStatus(usage({ claudeConfigured: false }));
    expect(screen.getByTestId('assistant-budget-text').textContent).toBe('Claude not set up');
  });

  test('before usage loads only the ⚙ shows, linking to Settings > Assistant', () => {
    renderStatus(null);
    expect(screen.queryByTestId('assistant-model-chip')).toBeNull();
    expect(screen.getByRole('link', { name: 'Assistant settings' }).getAttribute('href')).toBe('/settings?tab=assistant');
  });

  test('budgetShare is clamped to 0-1', () => {
    expect(budgetShare({ spentUsd: 0, budgetUsd: 150 })).toBe(0);
    expect(budgetShare({ spentUsd: 75, budgetUsd: 150 })).toBe(0.5);
    expect(budgetShare({ spentUsd: 300, budgetUsd: 150 })).toBe(1);
    expect(budgetShare({ spentUsd: 1, budgetUsd: 0 })).toBe(1);
    expect([0.5, 0.8, 0.95].map(budgetBarClass)).toEqual(['bg-accent', 'bg-warning', 'bg-error']);
  });
});
