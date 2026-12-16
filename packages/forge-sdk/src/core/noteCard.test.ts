import { describe, expect, it } from 'vitest';
import { noteCardFacts, noteCardKindLabel, noteShortDate } from './noteCard.ts';

const now = new Date(2026, 11, 8, 12, 0);

describe('note cards (AC-148)', () => {
  it('AC-148: kind labels are Note, Idea, Bookmark, How-to, Config, Brief', () => {
    const kinds = ['note', 'idea', 'bookmark', 'howto', 'config', 'report'] as const;
    expect(kinds.map(noteCardKindLabel)).toEqual(['Note', 'Idea', 'Bookmark', 'How-to', 'Config', 'Brief']);
    expect(noteCardKindLabel(undefined)).toBe('Note');
  });

  it('AC-148: short date drops the year only for this year', () => {
    expect(noteShortDate(new Date(2026, 10, 3, 9).toISOString(), 'note', now)).toBe('Nov 3');
    expect(noteShortDate(new Date(2025, 0, 30, 9).toISOString(), 'idea', now)).toBe('Jan 30, 2025');
    expect(noteShortDate('2026-12-08T05:00:00Z', 'report', now)).toBe('Dec 8');
    expect(noteShortDate('nope', 'note', now)).toBe('');
  });

  it('AC-148: a card has title, one preview line without the repeated title, kind and date', () => {
    const facts = noteCardFacts(
      {
        title: 'Shopping',
        bodyMd: '# Shopping\n\n- **milk**\n- eggs\n\nand [bread](https://x.test)',
        kind: 'howto',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: new Date(2026, 11, 7, 18).toISOString(),
      },
      now,
    );
    expect(facts).toEqual({ title: 'Shopping', preview: 'milk eggs and bread', kindLabel: 'How-to', date: 'Dec 7' });
  });

  it('AC-148: a bookmark with no body previews its link', () => {
    const f = noteCardFacts(
      { title: 'Docs', bodyMd: '', url: 'https://example.test/a', kind: 'bookmark', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
      now,
    );
    expect(f.preview).toBe('https://example.test/a');
  });

  it('AC-148: untitled notes and reports', () => {
    const r = noteCardFacts(
      { title: '', bodyMd: 'x', kind: 'report', createdAt: '2026-12-08T05:00:00Z', updatedAt: '2026-12-08T10:00:00Z' },
      now,
    );
    expect(r.title).toBe('Untitled');
    expect(r.kindLabel).toBe('Brief');
    expect(r.date).toBe('Dec 8');
  });
});
