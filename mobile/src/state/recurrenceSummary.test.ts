import { describe, expect, it } from 'vitest';
import type { RRuleParts } from '@forge/sdk';
import { recurrenceSummary } from './recurrenceSummary.ts';

function parts(p: Partial<RRuleParts>): RRuleParts {
  return { freq: 'none', interval: 1, byDay: [], ends: 'never', count: null, until: null, ...p };
}

describe('recurrenceSummary', () => {
  it('handles non-repeating', () => {
    expect(recurrenceSummary(parts({}))).toBe('Does not repeat');
  });

  it('humanizes weekly BYDAY codes', () => {
    expect(recurrenceSummary(parts({ freq: 'weekly', byDay: ['TH'] as RRuleParts['byDay'] }))).toBe(
      'Repeats every week on Thursday',
    );
  });

  it('joins multiple days with names', () => {
    expect(
      recurrenceSummary(parts({ freq: 'weekly', byDay: ['MO', 'FR'] as RRuleParts['byDay'] })),
    ).toBe('Repeats every week on Monday, Friday');
  });

  it('pluralizes intervals and appends count', () => {
    expect(recurrenceSummary(parts({ freq: 'daily', interval: 3, ends: 'count', count: 5 }))).toBe(
      'Repeats every 3 days, 5 times',
    );
  });
});
