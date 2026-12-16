import { describe, expect, test, vi } from 'vitest';
import {
  configureSdk,
  createScientificState,
  parseGraph,
  mapAssistantReply,
  type AssistantPlayer,
  type AuthStore,
  type ScientificState,
  type Track,
} from '@forge/sdk';
import { libraryActionTarget, mobileCalculation, openCalculatorWith, runMobileAssistantAction } from './assistantActions.ts';

configureSdk({
  baseUrl: 'https://forge.test',
  credentialsMode: 'omit',
  authStore: { getAccessToken: () => 'tok', getMediaToken: () => null } as unknown as AuthStore,
});

function reply(data: Record<string, unknown>) {
  return mapAssistantReply({ status: 'done', skill: 's', tier: 'read', message: 'm', data });
}

const track: Track = {
  fileId: 1, filename: 'a.mp3', title: 'A', artist: null, album: null,
  durationSeconds: null, coverArtUrl: null, streamUrl: 'u',
};

function player(over: Partial<AssistantPlayer> = {}): AssistantPlayer {
  return {
    currentTrack: track, queue: [track], isPlaying: true,
    playTrack: vi.fn(), togglePlay: vi.fn(), nextTrack: vi.fn(), ...over,
  };
}

describe('runMobileAssistantAction (M-26)', () => {
  test("today's brief opens the reader (AC-217)", () => {
    const open = vi.fn(() => true);
    const r = reply({ kind: 'open_report', page: { key: 'brief', path: '/notes/3?kind=report', label: 'Brief' } });
    expect(runMobileAssistantAction(r, { player: null, open })).toBeNull();
    expect(open).toHaveBeenCalledWith('/notes/3?kind=report');
  });

  test('the phone player pauses, skips; nothing loaded says so (AC-206)', () => {
    const p = player();
    expect(runMobileAssistantAction(reply({ kind: 'player', action: 'pause' }), { player: p, open: () => true })).toBeNull();
    expect(p.togglePlay).toHaveBeenCalled();
    expect(runMobileAssistantAction(reply({ kind: 'player', action: 'next' }), { player: p, open: () => true })).toBeNull();
    expect(p.nextTrack).toHaveBeenCalled();
    const empty = player({ currentTrack: null, queue: [] });
    expect(runMobileAssistantAction(reply({ kind: 'player', action: 'resume' }), { player: empty, open: () => true }))
      .toEqual({ note: 'Nothing is playing.' });
  });

  test('play hands the queue to the phone player (AC-204)', () => {
    const p = player({ currentTrack: null });
    const r = reply({ kind: 'play', tracks: [{ file_id: 7, filename: 'x.mp3', title: 'X' }] });
    expect(runMobileAssistantAction(r, { player: p, open: () => true })).toBeNull();
    const [first, queue] = vi.mocked(p.playTrack).mock.calls[0]!;
    expect(first.fileId).toBe(7);
    expect(queue).toHaveLength(1);
  });

  test('other replies do nothing', () => {
    expect(runMobileAssistantAction(reply({ kind: 'notes' }), { player: null, open: () => true })).toBeNull();
    expect(runMobileAssistantAction(null, { player: null, open: () => true })).toBeNull();
  });
});

describe('mobileCalculation (AC-215, AC-216)', () => {
  test('works the expression out on the phone with calculate()', () => {
    expect(mobileCalculation('0.15*80', 'rad')).toEqual({ ok: true, line: '= 12' });
    expect(mobileCalculation('sin(30)', 'deg')).toEqual({ ok: true, line: '= 0.5' });
  });
  test('complex result: sqrt(-1) is i', () => {
    expect(mobileCalculation('sqrt(-1)', 'rad')).toEqual({ ok: true, line: '= i' });
  });
  test('lines joined with ";", lists and matrices', () => {
    expect(mobileCalculation('a = [[1,2],[3,4]]; det(a)', 'rad')).toEqual({ ok: true, line: '= -2' });
  });
  test('a failure shows the error kind and message, never throws', () => {
    const d = mobileCalculation('1/0', 'rad');
    expect(d).toMatchObject({ ok: false, kind: 'DivideByZero' });
    expect(d.line).toMatch(/^Divide by zero/);
    expect(mobileCalculation('sqrt(2', 'rad')).toMatchObject({ ok: false, kind: 'Syntax' });
    expect(mobileCalculation('nosuchfn(2)', 'rad')).toMatchObject({ ok: false, kind: 'Undefined' });
  });
});

describe('openCalculatorWith (AC-215)', () => {
  test('adds the expression to the scientific history and opens the Calculator', async () => {
    let saved: ScientificState | null = null;
    const store = {
      hydrate: async () => ({ scientific: createScientificState() }),
      setScientific: (s: ScientificState) => { saved = s; },
      setMode: vi.fn(),
    };
    const open = vi.fn(() => true);
    await openCalculatorWith(store, 'sin(30)', 'deg', open);
    expect(saved!.history.at(-1)).toMatchObject({ input: 'sin(30)', ok: true, output: '0.5' });
    expect(saved!.session.angle).toBe('rad');
    expect(store.setMode).toHaveBeenCalledWith('scientific');
    expect(open).toHaveBeenCalledWith('/calculator');
  });
});

describe('runMobileAssistantAction: fix list 4/5 actions (bug audit 2026-12-09)', () => {
  function store() {
    const s = {
      scientific: createScientificState(),
      graph: null as unknown,
      mode: '' as string,
      hydrate: vi.fn(async () => ({ scientific: s.scientific, graph: s.graph ?? parseGraph(null) })),
      setScientific: vi.fn((x: ScientificState) => { s.scientific = x; }),
      setGraph: vi.fn((g: unknown) => { s.graph = g; }),
      setMode: vi.fn((m: string) => { s.mode = m; }),
    };
    return s;
  }

  test('calculator_open puts the lines on the graph and opens the Calculator', async () => {
    const open = vi.fn(() => true);
    const s = store();
    const r = reply({ kind: 'calculator_open', mode: 'graph', expressions: ['x^2', 'sin(x)'] });
    expect(runMobileAssistantAction(r, { player: null, open, calculator: s as never })).toBeNull();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith('/calculator'));
    expect(s.mode).toBe('graph');
    const texts = (s.graph as { entries: { text: string }[] }).entries.map((e) => e.text);
    expect(texts.slice(0, 2)).toEqual(['x^2', 'sin(x)']);
  });

  test('calculator_open in scientific mode runs the lines into history', async () => {
    const open = vi.fn(() => true);
    const s = store();
    const r = reply({ kind: 'calculator_open', mode: 'scientific', expressions: ['2+3'] });
    runMobileAssistantAction(r, { player: null, open, calculator: s as never });
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith('/calculator'));
    expect(s.mode).toBe('scientific');
    expect(s.setScientific).toHaveBeenCalled();
  });

  test('library search opens the Library search page; now playing names the track', () => {
    const open = vi.fn(() => true);
    const r = reply({ kind: 'library_search', query: 'basil', page: { key: 'library', path: '/library?q=basil', label: 'Library' } });
    expect(runMobileAssistantAction(r, { player: null, open })).toBeNull();
    expect(open).toHaveBeenCalledWith('/library?q=basil');
    const np = runMobileAssistantAction(reply({ kind: 'now_playing' }), { player: player(), open });
    expect(np?.note).toContain('A');
  });
});

describe('M-45 library replies open the in-app Library', () => {
  const books = [
    { id: '1', name: 'wikipedia_en_all_maxi', title: 'Wikipedia', summary: '', language: 'eng', category: null, articleCount: null, sizeBytes: null, iconUrl: null },
    { id: '2', name: 'foss_cooking_en', title: 'FOSS Cooking', summary: '', language: 'eng', category: null, articleCount: null, sizeBytes: null, iconUrl: null },
  ];
  const lookup = (suggest: { label: string; kind: 'article' | 'search'; path: string | null; term: string }[] = []) => ({
    books: vi.fn(async () => books),
    suggest: vi.fn(async () => suggest),
  });

  test('a search naming a book opens that book\'s search', async () => {
    const r = mapAssistantReply({ status: 'done', skill: 's', tier: 'read', message: 'm', data: { kind: 'library_search', query: 'basil', book: 'cooking' } });
    const open = vi.fn(() => true);
    const later = vi.fn();
    expect(runMobileAssistantAction(r, { player: null, open, library: lookup(), later })).toBeNull();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith('/library/book/foss_cooking_en?q=basil'));
    expect(later).not.toHaveBeenCalled();
  });

  test('an article title opens the article in the in-app reader', async () => {
    const r = reply({ kind: 'open_article', title: 'Water' });
    const open = vi.fn(() => true);
    runMobileAssistantAction(r, { player: null, open, library: lookup([{ label: 'Water', kind: 'article', path: 'A/Water', term: 'Water' }]) });
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith('/library/read/wikipedia_en_all_maxi/A/Water'));
  });

  test('no such article: the book\'s search, with a note; no library: the note says where to look', async () => {
    const action = { type: 'open_article' as const, title: 'Zzz', fallbackPath: '/library?q=Zzz' };
    expect(await libraryActionTarget(action, lookup())).toEqual({
      path: '/library/book/wikipedia_en_all_maxi?q=Zzz',
      note: 'No article is titled "Zzz"; showing the search.',
    });
    const down = { books: vi.fn(async () => { throw new Error('down'); }), suggest: vi.fn(async () => []) };
    expect(await libraryActionTarget({ type: 'library_search', query: 'x', book: 'y', fallbackPath: '/library?q=x' }, down))
      .toEqual({ path: '/library?q=x' });
    const later = vi.fn();
    runMobileAssistantAction(reply({ kind: 'open_article', title: 'Zzz' }), { player: null, open: () => false, library: lookup(), later });
    await vi.waitFor(() => expect(later).toHaveBeenCalledWith({ note: 'Open it from the Library.' }));
  });
});
