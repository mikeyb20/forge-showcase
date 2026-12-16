import { describe, expect, test } from 'vitest';
import { noteCardFacts } from '@forge/sdk';
import { noteCardLabel } from './noteCardLabel.ts';

describe('phone note cards (AC-149)', () => {
  test('AC-149: the card carries title, kind, short date and one preview line', () => {
    const facts = noteCardFacts(
      {
        title: 'Idea board',
        bodyMd: 'Try **hat** tiles\nfor the header',
        kind: 'idea',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2025-06-02T15:00:00Z',
      },
      new Date(2026, 11, 8),
    );
    expect(noteCardLabel(facts)).toBe('Idea board, Idea, Jun 2, 2025, Try hat tiles for the header');
  });

  test('AC-149: an empty body leaves the preview out', () => {
    expect(noteCardLabel({ title: 'T', preview: '', kindLabel: 'Note', date: 'Dec 8' })).toBe('T, Note, Dec 8');
  });
});
