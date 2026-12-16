import type { AssistantUsage } from '@forge/sdk';

/** Share of the budget spent, 0-1 (a zero budget counts as used up once anything is spent). */
export function budgetShare(u: Pick<AssistantUsage, 'spentUsd' | 'budgetUsd'>): number {
  if (u.budgetUsd <= 0) return u.spentUsd > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, u.spentUsd / u.budgetUsd));
}

/** The fill of a budget bar: accent, then warning from 75 %, error from 90 %. */
export function budgetBarClass(share: number): string {
  return share >= 0.9 ? 'bg-error' : share >= 0.75 ? 'bg-warning' : 'bg-accent';
}
