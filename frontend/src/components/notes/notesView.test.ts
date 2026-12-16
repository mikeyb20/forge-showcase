import { describe, expect, test } from 'vitest';
import { filterSummary, isFiltered, listParamsFor, matchesView, notesQuery, parseNotesView } from './notesView.ts';

const parse = (q: string) => parseNotesView(new URLSearchParams(q));

describe('notesView', () => {
  test('AC-51: inbox, reports and filtered views round-trip through the URL', () => {
    for (const q of ['?view=inbox', '?kind=report', '', '?kind=idea&project=3&state=all', '?state=archived']) {
      expect(notesQuery(parse(q))).toBe(q);
    }
  });

  test('bad values fall back to the defaults', () => {
    expect(parse('kind=poem&project=-1&state=lost')).toEqual({
      tab: 'all', kind: null, projectId: null, state: 'active', tags: [],
    });
  });

  test('AC-06, AC-08: list params per view', () => {
    expect(listParamsFor(parse('view=inbox'))).toEqual({ state: 'inbox' });
    expect(listParamsFor(parse('kind=report'))).toEqual({ kind: 'report' });
    expect(listParamsFor(parse(''))).toEqual({});
    expect(listParamsFor(parse('state=all&project=2'))).toEqual({ projectId: 2, includeArchived: true });
    expect(isFiltered(parse(''))).toBe(false);
    expect(isFiltered(parse('kind=idea'))).toBe(true);
  });

  test('AC-07: a filed or archived item no longer matches the Inbox', () => {
    const inbox = parse('view=inbox');
    const n = { kind: 'note' as const, state: 'inbox', projectId: null, tags: ['Rust'] };
    expect(matchesView(n, inbox)).toBe(true);
    expect(matchesView({ ...n, state: 'filed' }, inbox)).toBe(false);
    expect(matchesView({ ...n, state: 'archived' }, parse(''))).toBe(false);
    expect(matchesView({ ...n, state: 'archived' }, parse('state=all'))).toBe(true);
    expect(matchesView(n, parse('project=4'))).toBe(false);
  });

  test('AC-11: tag filters round-trip, go to the list and must all match', () => {
    const v = parse('view=inbox&tag=rust&tag=cli');
    expect(notesQuery(v)).toBe('?view=inbox&tag=rust&tag=cli');
    expect(listParamsFor(v)).toEqual({ state: 'inbox', tags: ['rust', 'cli'] });
    expect(isFiltered(v)).toBe(true);
    const n = { kind: 'note' as const, state: 'inbox', projectId: null, tags: ['Rust'] };
    expect(matchesView(n, parse('view=inbox&tag=RUST'))).toBe(true);
    expect(matchesView(n, v)).toBe(false);
    expect(listParamsFor(parse('kind=report&tag=x'))).toEqual({ kind: 'report' });
  });
});

describe('filterSummary (fix 61)', () => {
  const title = (id: number) => (id === 3 ? 'Forge' : null);
  const label = (k: string) => k.toUpperCase();
  test('fix 61: the line beside Filter says what the list shows', () => {
    expect(filterSummary(parseNotesView(new URLSearchParams('')), title, label)).toBe('All kinds · all tags');
    expect(
      filterSummary(parseNotesView(new URLSearchParams('kind=idea&project=3&state=archived&tag=rust')), title, label),
    ).toBe('IDEA · Forge · Archived · #rust');
    expect(filterSummary(parseNotesView(new URLSearchParams('view=inbox&tag=a&tag=b')), title, label)).toBe('#a #b');
    expect(filterSummary(parseNotesView(new URLSearchParams('view=inbox')), title, label)).toBe('all tags');
  });
});
