import { describe, expect, test } from 'vitest';
import type { Game } from '@forge/sdk';
import { gameCardView } from './gameCard.ts';

const game: Game = {
  slug: 'arcane_bastion',
  title: 'Arcane Bastion',
  repo: 'mikeyb20/arcane_bastion',
  live: {
    slug: 'arcane_bastion', title: 'Arcane Bastion', repo: null, commit: 'abc1234def',
    builtAt: '2026-12-13T12:00:00Z', sizeBytes: null, saveVersion: '1', live: true,
  },
  waiting: null,
};

describe('gameCardView (fix item 80)', () => {
  test('points to a computer and shows the live build', () => {
    const v = gameCardView(game);
    expect(v.title).toBe('Play on a computer');
    expect(v.body).toContain('Arcane Bastion plays in the browser');
    expect(v.buildLine).toBe('Build abc1234, 13 Dec 2026');
  });

  test('no live build yet', () => {
    expect(gameCardView({ ...game, live: null }).buildLine).toBe('No build is live yet.');
  });
});
