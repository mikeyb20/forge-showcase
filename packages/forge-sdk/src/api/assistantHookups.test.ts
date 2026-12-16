// Fix list 5 ("more hookups") and 6 (calculator handoff): reading the new replies into client
// actions and rows, the Library lookups, and the storage map API.
import { afterEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import {
  assistantAction,
  bestArticleSuggestion,
  defaultLibraryBook,
  libraryBookForHint,
  librarySearchRoute,
  librarySearchTarget,
  nowPlayingLine,
  resolveArticleTarget,
  type AssistantAction,
  type LibraryLookup,
} from './assistantActions.ts';
import { assistantItems } from './assistantItems.ts';
import { assistantApi, mapAssistantFolderBrowse, mapAssistantReply, mapAssistantStorageMap } from './assistant.ts';
import type { LibraryBook, LibrarySuggestion } from './library.ts';
import type { Track } from '../types/media.ts';

function reply(data: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return mapAssistantReply({ status: 'done', skill: 's', tier: 'read', message: 'm', data, ...extra });
}

function book(name: string, title: string, language = 'eng'): LibraryBook {
  return { id: name, name, title, summary: '', language, category: null, articleCount: null, sizeBytes: null, iconUrl: null };
}

const BOOKS = [
  book('foss.cooking_en_all_2025-11', 'Cooking'),
  book('wikispecies_en_all_maxi_2025-10', 'Wikispecies'),
  book('wikipedia_en_all_nopic_2024-01', 'Wikipedia'),
  book('wikipedia_en_all_maxi_2024-01', 'Wikipedia'),
  book('wikipedia_fr_all_maxi_2024-01', 'Wikipédia', 'fra'),
];

afterEach(() => vi.clearAllMocks());

describe('Fix 5: Library replies', () => {
  test('library_search and open_article become client actions with a fallback page', () => {
    const s = assistantAction(reply({ kind: 'library_search', query: 'black holes', page: { path: '/library?q=black%20holes' } }));
    expect(s).toEqual({ type: 'library_search', query: 'black holes', fallbackPath: '/library?q=black%20holes' });
    const a = assistantAction(reply({ kind: 'open_article', title: 'Photosynthesis', book: 'wikipedia' }));
    expect(a).toEqual({ type: 'open_article', title: 'Photosynthesis', book: 'wikipedia', fallbackPath: '/library?q=Photosynthesis' });
    // A page outside the app is never followed.
    const evil = assistantAction(reply({ kind: 'open_article', title: 'x', page: { path: '//evil.test/' } }));
    expect(evil).toMatchObject({ fallbackPath: '/library?q=x' });
    expect(assistantAction(reply({ kind: 'open_article', title: '' }))).toBeNull();
  });

  test('a book hint finds the book by name, prefix or title', () => {
    expect(libraryBookForHint(BOOKS, 'cooking')?.name).toBe('foss.cooking_en_all_2025-11');
    expect(libraryBookForHint(BOOKS, 'wikispecies')?.name).toBe('wikispecies_en_all_maxi_2025-10');
    expect(libraryBookForHint(BOOKS, 'Wikipedia')?.name).toBe('wikipedia_en_all_nopic_2024-01');
    expect(libraryBookForHint(BOOKS, 'gardening')).toBeNull();
    expect(libraryBookForHint(BOOKS, '  ')).toBeNull();
  });

  test('the default book is the fullest English Wikipedia, else an English book', () => {
    expect(defaultLibraryBook(BOOKS)?.name).toBe('wikipedia_en_all_maxi_2024-01');
    expect(defaultLibraryBook(BOOKS.slice(0, 2))?.name).toBe('foss.cooking_en_all_2025-11');
    expect(defaultLibraryBook([book('x', 'X', 'fra')])?.name).toBe('x');
    expect(defaultLibraryBook([])).toBeNull();
  });

  test('library_search opens the named book\'s search, else the Library\'s', () => {
    const base = { type: 'library_search' as const, query: 'basil pesto', fallbackPath: '/library?q=x' };
    expect(librarySearchTarget({ ...base, book: 'cooking' }, BOOKS)).toBe('/library/book/foss.cooking_en_all_2025-11?q=basil+pesto');
    expect(librarySearchTarget({ ...base, book: 'nothing' }, BOOKS)).toBe('/library?q=basil+pesto');
    expect(librarySearchTarget(base, BOOKS)).toBe(librarySearchRoute('basil pesto'));
  });

  test('the best suggestion is the same title, else the first article', () => {
    const sugg: LibrarySuggestion[] = [
      { label: 'Search for "photo"', kind: 'search', path: null, term: 'photo' },
      { label: 'Photosynthesis (biology)', kind: 'article', path: 'A/Photosynthesis_(biology)', term: 'x' },
      { label: 'photosynthesis', kind: 'article', path: 'A/Photosynthesis', term: 'x' },
    ];
    expect(bestArticleSuggestion(sugg, 'Photosynthesis')?.path).toBe('A/Photosynthesis');
    expect(bestArticleSuggestion(sugg, 'Photo')?.path).toBe('A/Photosynthesis_(biology)');
    expect(bestArticleSuggestion(sugg.slice(0, 1), 'x')).toBeNull();
  });

  test('open_article opens the first match in the reader, else the book search, else the fallback', async () => {
    const action = { type: 'open_article' as const, title: 'Basil', fallbackPath: '/library?q=Basil' };
    const lookup = (books: LibraryBook[] | Error, suggestions: LibrarySuggestion[]): LibraryLookup & { asked: string[] } => {
      const asked: string[] = [];
      return {
        asked,
        books: () => (books instanceof Error ? Promise.reject(books) : Promise.resolve(books)),
        suggest: (b, term) => {
          asked.push(`${b}:${term}`);
          return Promise.resolve(suggestions);
        },
      };
    };
    const hit: LibrarySuggestion = { label: 'Basil', kind: 'article', path: 'Basil', term: 'Basil' };
    const wiki = lookup(BOOKS, [hit]);
    expect(await resolveArticleTarget(action, wiki)).toEqual({
      path: '/library/read/wikipedia_en_all_maxi_2024-01/Basil', found: true,
    });
    expect(wiki.asked).toEqual(['wikipedia_en_all_maxi_2024-01:Basil']);

    const cooking = lookup(BOOKS, [hit]);
    await resolveArticleTarget({ ...action, book: 'cooking' }, cooking);
    expect(cooking.asked).toEqual(['foss.cooking_en_all_2025-11:Basil']);

    expect(await resolveArticleTarget(action, lookup(BOOKS, []))).toEqual({
      path: '/library/book/wikipedia_en_all_maxi_2024-01?q=Basil', found: false,
    });
    expect(await resolveArticleTarget(action, lookup(new Error('down'), []))).toEqual({
      path: '/library?q=Basil', found: false,
    });
    expect(await resolveArticleTarget(action, lookup([], []))).toEqual({ path: '/library?q=Basil', found: false });
  });
});

describe('Fix 5: appearance, now playing and widgets', () => {
  test('appearance keeps only real theme, mode and font names', () => {
    expect(assistantAction(reply({ kind: 'appearance', theme: 'night-forge', mode: 'dark' }))).toEqual({
      type: 'appearance', theme: 'night-forge', mode: 'dark',
    });
    expect(assistantAction(reply({ kind: 'appearance', font: 'lexend' }))).toEqual({ type: 'appearance', font: 'lexend' });
    expect(assistantAction(reply({ kind: 'appearance', theme: 'hotdog', mode: 'sepia', font: 'comic' }))).toBeNull();
  });

  test('now_playing reads this device\'s player', () => {
    expect(assistantAction(reply({ kind: 'now_playing' }))).toEqual<AssistantAction>({ type: 'now_playing' });
    const t = { fileId: 1, filename: 'a.mp3', title: 'Song', artist: 'Band' } as Track;
    expect(nowPlayingLine({ currentTrack: t, isPlaying: true })).toBe('Playing: Song by Band');
    expect(nowPlayingLine({ currentTrack: { ...t, title: null, artist: null }, isPlaying: false })).toBe('Paused: a.mp3');
    expect(nowPlayingLine({ currentTrack: null, isPlaying: false })).toBe('Nothing is playing.');
    expect(nowPlayingLine(null)).toBe('Nothing is playing.');
  });

  test('widget replies become rows', () => {
    const weather = assistantItems(reply({
      kind: 'widget', widget: 'weather', units: 'metric',
      weather: {
        current: { temp: -3.4, feels_like: -8.1, conditions: 'Partly cloudy', location: 'Toronto, Ontario' },
        forecast: [{ date: '2026-12-08', temp_min: -5, temp_max: 1, conditions: 'Clear' }],
      },
    }));
    expect(weather[0]).toEqual({ title: '-3°C Partly cloudy', subtitle: 'Toronto, Ontario · feels like -8°C' });
    expect(weather[1]).toEqual({ title: '2026-12-08 Clear', subtitle: '-5°C to 1°C' });

    const sys = assistantItems(reply({
      kind: 'widget', widget: 'system',
      stats: { cpu_percent: 12.4, memory_percent: 50, memory_used_bytes: 1024 ** 3, memory_total_bytes: 2 * 1024 ** 3,
        disk_percent: 70.2, disk_used_bytes: 700, disk_total_bytes: 1000, uptime_seconds: 90061 },
    }));
    expect(sys.map((i) => i.title)).toEqual(['CPU 12%', 'Memory 50%', 'Disk 70%', 'Up 1d 1h']);

    const rates = assistantItems(reply({
      kind: 'widget', widget: 'rates',
      rates: [{ series: 'FXUSDCAD', rate: 1.4, date: '2026-12-07' }, { series: 'FXJPYCAD', rate: 0.009312, date: '2026-12-07', stale: true },
        { series: 'FXXXXCAD', error: 'Series not found' }],
    }));
    expect(rates).toEqual([
      { title: '1 USD = 1.4000 CAD', subtitle: '2026-12-07' },
      { title: '1 JPY = 0.009312 CAD', subtitle: '2026-12-07 · last known rate' },
      { title: 'XXX: unavailable', subtitle: 'Series not found' },
    ]);

    const backup = assistantItems(reply({ kind: 'widget', widget: 'backup', backup: { last_success: null, overdue: true } }));
    expect(backup).toEqual([{ title: 'No backup recorded', subtitle: 'Overdue (over 26 hours)' }]);
  });
});

describe('Fix 5: notes search and the storage map', () => {
  test('note_search rows link to the note; bookmarks show their URL', () => {
    const items = assistantItems(reply({
      kind: 'note_search', query: 'sourdough',
      notes: [
        { id: 7, title: 'Guide', kind: 'bookmark', url: 'https://example.com/s', snippet: 'body' },
        { id: 8, title: 'Starter', kind: 'howto', url: null, snippet: 'feed it' },
      ],
    }));
    expect(items).toEqual([
      { title: 'Guide', subtitle: 'https://example.com/s', route: '/notes/7' },
      { title: 'Starter', subtitle: 'feed it', route: '/notes/8' },
    ]);
  });

  test('storage_map rows name the place and its path', () => {
    const items = assistantItems(reply({
      kind: 'storage_map', thing: 'library', matched: true,
      entries: [{ name: 'Library packs', path: '/mnt/storage/library', note: 'ZIM files' }, { name: 'Broken' }],
    }));
    expect(items).toEqual([{ title: 'Library packs: /mnt/storage/library', subtitle: 'ZIM files' }]);
  });

  test('storage map API maps both ways', async () => {
    mockClient.get.mockResolvedValueOnce({
      entries: [{ name: 'Backups', path: '/var/backups/forge', note: '', admin_only: true }, { name: 'bad' }],
      limits: { max_entries: 50, max_name: 60, max_path: 200, max_note: 200 },
    });
    const got = await assistantApi.storageMap();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/storage-map');
    expect(got.entries).toEqual([{ name: 'Backups', path: '/var/backups/forge', note: '', adminOnly: true }]);
    expect(got.limits).toEqual({ maxEntries: 50, maxName: 60, maxPath: 200, maxNote: 200 });

    mockClient.put.mockResolvedValueOnce({ entries: [], limits: {} });
    await assistantApi.updateStorageMap([{ name: 'Models', path: '/srv/models', note: 'GGUF', adminOnly: false }]);
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/assistant/storage-map', {
      entries: [{ name: 'Models', path: '/srv/models', note: 'GGUF', admin_only: false }],
    });
    expect(mapAssistantStorageMap(null)).toEqual({
      entries: [], limits: { maxEntries: 50, maxName: 60, maxPath: 200, maxNote: 200 }, browseEnabled: false,
    });
    expect(mapAssistantStorageMap({ browse_enabled: true }).browseEnabled).toBe(true);
  });
});

describe('Fix 25: folder picker API', () => {
  test('asks for the roots, then a folder with its cursor', async () => {
    mockClient.get.mockResolvedValueOnce({
      path: '', root: '', parent: null, next_cursor: null,
      folders: [{ name: '/srv/models', path: '/srv/models' }],
    });
    const roots = await assistantApi.browseFolders();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/storage-map/browse');
    expect(roots).toEqual({
      path: '', root: '', parent: null, nextCursor: null,
      folders: [{ name: '/srv/models', path: '/srv/models' }],
    });

    mockClient.get.mockResolvedValueOnce({
      path: '/srv/models', root: '/srv/models', parent: '', next_cursor: 'qwen',
      folders: [{ name: 'qwen', path: '/srv/models/qwen' }, { name: 'bad' }, { name: 'rel', path: 'x' }],
    });
    const page = await assistantApi.browseFolders('/srv/models', 'gemma');
    expect(mockClient.get).toHaveBeenLastCalledWith(
      '/api/v1/assistant/storage-map/browse?path=%2Fsrv%2Fmodels&cursor=gemma',
    );
    expect(page).toEqual({
      path: '/srv/models', root: '/srv/models', parent: '', nextCursor: 'qwen',
      folders: [{ name: 'qwen', path: '/srv/models/qwen' }],
    });
  });

  test('a slow drive reads as pending', () => {
    expect(mapAssistantFolderBrowse({ pending: true, poll_after_ms: 750 })).toEqual({ pending: true, pollAfterMs: 750 });
    expect(mapAssistantFolderBrowse({ pending: true })).toEqual({ pending: true, pollAfterMs: 500 });
  });
});

describe('Fix 4: calculator_open replies', () => {
  test('become a calculator action with the cleaned lines', () => {
    expect(assistantAction(reply({ kind: 'calculator_open', mode: 'graph', expressions: ['y = x^2', ' ', 7, 'sin(x)'] }))).toEqual({
      type: 'calculator', mode: 'graph', expressions: ['y = x^2', 'sin(x)'],
    });
    expect(assistantAction(reply({ kind: 'calculator_open', mode: 'basic', expressions: ['1'] }))).toBeNull();
    expect(assistantAction(reply({ kind: 'calculator_open', mode: 'graph', expressions: [] }))).toBeNull();
  });
});
