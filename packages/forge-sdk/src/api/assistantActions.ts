import { getApiClient } from '../configure.ts';
import { NetworkError } from '../errors.ts';
import type { AngleMode } from '../math/functions.ts';
import { FONT_NAMES, THEME_NAMES, type FontName, type ThemeName } from '../design/tokens.ts';
import { toCalculatorHandoff, type CalculatorHandoff } from '../math/handoffRoute.ts';
import type { AssistantReply } from '../types/assistant.ts';
import type { Track } from '../types/media.ts';
import { libraryApi, libraryReaderRoute, type LibraryBook, type LibrarySuggestion } from './library.ts';
import { mediaApi } from './media.ts';
import { mapTodo, TODO_JOB_WAIT_MS, type Todo } from './todos.ts';

/**
 * Client actions of the M-26 skills (F-31, D-68). The server picks the skill and reads the
 * hub; the device does the rest: its own player plays, its own math engine calculates, and
 * the reader opens on it. Nothing here talks to the model.
 */
export type AssistantAction =
  | { type: 'play'; tracks: Track[] }
  | { type: 'player'; action: 'pause' | 'resume' | 'next' }
  | { type: 'calculate'; expression: string; angle: AngleMode }
  | { type: 'open'; path: string }
  | { type: 'todo_job'; jobId: string; pollAfterMs: number }
  // Fix list 5/6. The web app runs these once, for a fresh reply; a stored reply only shows them.
  | { type: 'library_search'; query: string; book?: string; fallbackPath: string }
  | { type: 'open_article'; title: string; book?: string; fallbackPath: string }
  | { type: 'appearance'; theme?: ThemeName; mode?: AssistantThemeMode; font?: FontName }
  | { type: 'now_playing' }
  | ({ type: 'calculator' } & CalculatorHandoff);

/** set_theme's mode: ThemeContext's light, dark or follow the device. */
export type AssistantThemeMode = 'light' | 'dark' | 'system';

/** One of up to 5 items to tap (AC-205, AC-210). */
export interface AssistantChoice {
  label: string;
  subtitle?: string;
  /** play_music: the queue the tap plays. */
  tracks?: Track[];
  /** done_todo: tapping confirms exactly this item with its own one-time token. */
  confirmToken?: string;
}

/** At most this many choices are shown, whatever the server sends. */
export const ASSISTANT_MAX_CHOICES = 5;

type Raw = Record<string, unknown>;

function rec(v: unknown): Raw {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Raw) : {};
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function inAppPath(v: unknown): string | undefined {
  const s = str(v);
  return s && s.startsWith('/') && !s.startsWith('//') ? s : undefined;
}

/** Server track rows (snake_case) to player tracks; rows without a valid file id are dropped. */
export function assistantTracks(raw: unknown): Track[] {
  if (!Array.isArray(raw)) return [];
  const out: Track[] = [];
  for (const item of raw) {
    const t = rec(item);
    const id = t.file_id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue;
    out.push(
      mediaApi.buildTrackFromPlaylist({
        file_id: id,
        filename: typeof t.filename === 'string' ? t.filename : '',
        title: typeof t.title === 'string' ? t.title : null,
        artist: typeof t.artist === 'string' ? t.artist : null,
        album: typeof t.album === 'string' ? t.album : null,
        duration_seconds: typeof t.duration_seconds === 'number' ? t.duration_seconds : null,
        cover_art_url: typeof t.cover_art_url === 'string' ? t.cover_art_url : null,
        size_bytes: 0,
        mime_type: null,
      }),
    );
  }
  return out;
}

/** What the device should do for this reply, or null. */
export function assistantAction(reply: AssistantReply | null | undefined): AssistantAction | null {
  const d = rec(reply?.data);
  switch (d.kind) {
    case 'play': {
      const tracks = assistantTracks(d.tracks);
      return tracks.length > 0 ? { type: 'play', tracks } : null;
    }
    case 'player':
      return d.action === 'pause' || d.action === 'resume' || d.action === 'next'
        ? { type: 'player', action: d.action }
        : null;
    case 'calculate': {
      const expression = str(d.expression);
      if (!expression) return null;
      return { type: 'calculate', expression, angle: d.angle === 'deg' ? 'deg' : 'rad' };
    }
    case 'open_report': {
      const path = inAppPath(rec(d.page).path);
      return path ? { type: 'open', path } : null;
    }
    case 'todo_job': {
      const jobId = str(d.job_id);
      if (!jobId) return null;
      return { type: 'todo_job', jobId, pollAfterMs: typeof d.poll_after_ms === 'number' ? d.poll_after_ms : 500 };
    }
    case 'library_search':
    case 'open_article': {
      const text = str(d.kind === 'library_search' ? d.query : d.title);
      if (!text) return null;
      const book = str(d.book);
      const fallbackPath = inAppPath(rec(d.page).path) ?? librarySearchRoute(text);
      if (d.kind === 'library_search') {
        return book ? { type: 'library_search', query: text, book, fallbackPath } : { type: 'library_search', query: text, fallbackPath };
      }
      return book ? { type: 'open_article', title: text, book, fallbackPath } : { type: 'open_article', title: text, fallbackPath };
    }
    case 'appearance': {
      const out: Extract<AssistantAction, { type: 'appearance' }> = { type: 'appearance' };
      if (typeof d.theme === 'string' && (THEME_NAMES as readonly string[]).includes(d.theme)) out.theme = d.theme as ThemeName;
      if (d.mode === 'light' || d.mode === 'dark' || d.mode === 'system') out.mode = d.mode;
      if (typeof d.font === 'string' && (FONT_NAMES as readonly string[]).includes(d.font)) out.font = d.font as FontName;
      return out.theme || out.mode || out.font ? out : null;
    }
    case 'now_playing':
      return { type: 'now_playing' };
    case 'calculator_open': {
      const h = toCalculatorHandoff(d.mode, d.expressions);
      return h ? { type: 'calculator', ...h } : null;
    }
    default:
      return null;
  }
}

/** Items to tap when several matched (play_music, done_todo). */
export function assistantChoices(reply: AssistantReply | null | undefined): AssistantChoice[] {
  const d = rec(reply?.data);
  if (d.kind !== 'choices' || !Array.isArray(d.choices)) return [];
  const out: AssistantChoice[] = [];
  for (const item of d.choices.slice(0, ASSISTANT_MAX_CHOICES)) {
    const c = rec(item);
    const label = str(c.label);
    if (!label) continue;
    const choice: AssistantChoice = { label };
    const subtitle = str(c.subtitle);
    if (subtitle) choice.subtitle = subtitle;
    if (d.action === 'play') {
      const tracks = assistantTracks(c.tracks);
      if (tracks.length === 0) continue;
      choice.tracks = tracks;
    } else if (d.action === 'todo_done') {
      const token = str(c.confirm_token);
      if (!token) continue;
      choice.confirmToken = token;
    } else {
      continue;
    }
    out.push(choice);
  }
  return out;
}

/** The parts of a player (web or phone) the Assistant drives. */
export interface AssistantPlayer {
  currentTrack: Track | null;
  queue: Track[];
  isPlaying: boolean;
  playTrack: (track: Track, trackQueue?: Track[]) => void;
  togglePlay: () => void;
  nextTrack: () => void;
}

/**
 * Do a player action on this device's player (AC-204, AC-206). Returns false when there is
 * nothing to act on ("Nothing is playing").
 */
export function runAssistantPlayerAction(
  player: AssistantPlayer,
  action: Extract<AssistantAction, { type: 'play' | 'player' }>,
): boolean {
  if (action.type === 'play') {
    const first = action.tracks[0];
    if (!first) return false;
    player.playTrack(first, action.tracks);
    return true;
  }
  if (!player.currentTrack) return false;
  switch (action.action) {
    case 'pause':
      if (player.isPlaying) player.togglePlay();
      return true;
    case 'resume':
      if (!player.isPlaying) player.togglePlay();
      return true;
    case 'next':
      if (player.queue.length === 0) return false;
      player.nextTrack();
      return true;
  }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

/**
 * Wait for a queued change to the automation owner's to-do list (AC-209): polls
 * GET /api/v1/todos/jobs/:id until the item comes back ("Saved"); the server's error (the
 * push failed, nothing was written) rejects as the usual SdkError.
 */
export async function waitForTodoJob(
  jobId: string,
  pollAfterMs = 500,
  opts: { signal?: AbortSignal } = {},
): Promise<Todo> {
  const client = getApiClient();
  const path = `/api/v1/todos/jobs/${encodeURIComponent(jobId)}`;
  const deadline = Date.now() + TODO_JOB_WAIT_MS;
  let delay = Math.min(2000, Math.max(200, pollAfterMs));
  for (;;) {
    await wait(delay, opts.signal);
    const res = await client.get<unknown>(path);
    const r = rec(res);
    if (r.pending === true) {
      if (Date.now() >= deadline) throw new NetworkError('The to-do change took too long');
      if (typeof r.poll_after_ms === 'number') delay = Math.min(2000, Math.max(200, r.poll_after_ms));
      continue;
    }
    return mapTodo(res);
  }
}

// ─── Library (fix list 5) ─────────────────────────────────────

/** `/library?q=…`: the Library's search over every English book. */
export function librarySearchRoute(query: string, book?: string): string {
  const q = new URLSearchParams({ q: query }).toString();
  return book ? `/library/book/${encodeURIComponent(book)}?${q}` : `/library?${q}`;
}

function bookWords(b: LibraryBook): string {
  return `${b.name} ${b.title}`.toLowerCase();
}

/**
 * The book a spoken hint names ("wikipedia", "cooking", "wikispecies"): an exact name, then a
 * name that starts with the hint, then a name or title that contains it. Null for no match.
 */
export function libraryBookForHint(books: readonly LibraryBook[], hint: string): LibraryBook | null {
  const h = hint.trim().toLowerCase();
  if (!h) return null;
  const words = h.split(/[\s_]+/).filter(Boolean);
  return (
    books.find((b) => b.name.toLowerCase() === h) ??
    books.find((b) => b.name.toLowerCase().startsWith(h)) ??
    books.find((b) => bookWords(b).includes(h)) ??
    books.find((b) => words.every((w) => bookWords(b).includes(w))) ??
    null
  );
}

/**
 * The book an article is opened in when the user named none: English Wikipedia (the fullest
 * copy first: maxi, then all, then any), else the first English book, else the first book.
 */
export function defaultLibraryBook(books: readonly LibraryBook[]): LibraryBook | null {
  const wiki = books.filter((b) => b.name.startsWith('wikipedia_en'));
  const pick =
    wiki.find((b) => b.name.includes('_maxi')) ??
    wiki.find((b) => b.name.includes('_all')) ??
    wiki[0] ??
    books.find((b) => b.language.split(',').includes('eng')) ??
    books[0];
  return pick ?? null;
}

/** Where a library_search reply goes: the named book's own search, else the Library's. */
export function librarySearchTarget(
  action: Extract<AssistantAction, { type: 'library_search' }>,
  books: readonly LibraryBook[],
): string {
  const book = action.book ? libraryBookForHint(books, action.book) : null;
  return book ? librarySearchRoute(action.query, book.name) : librarySearchRoute(action.query);
}

/** The suggestion that best names the article: same title (any case), else the first article. */
export function bestArticleSuggestion(suggestions: readonly LibrarySuggestion[], title: string): LibrarySuggestion | null {
  const t = title.trim().toLowerCase();
  const articles = suggestions.filter((s) => s.kind === 'article' && !!s.path);
  return articles.find((s) => s.label.toLowerCase() === t) ?? articles[0] ?? null;
}

/** The parts of libraryApi an article lookup needs (tests pass a fake). */
export interface LibraryLookup {
  books(): Promise<LibraryBook[]>;
  suggest(book: string, term: string, count?: number): Promise<LibrarySuggestion[]>;
}

/**
 * Where an open_article reply goes (fix list 5): the named book (or English Wikipedia) asked
 * for title suggestions; the best article opens in the reader. No article: that book's
 * search for the title; no library at all: the reply's own fallback (the Library search).
 * Never throws.
 */
export async function resolveArticleTarget(
  action: Extract<AssistantAction, { type: 'open_article' }>,
  lookup: LibraryLookup = libraryApi,
): Promise<{ path: string; found: boolean }> {
  let books: LibraryBook[];
  try {
    books = await lookup.books();
  } catch {
    return { path: action.fallbackPath, found: false };
  }
  const book = (action.book ? libraryBookForHint(books, action.book) : null) ?? defaultLibraryBook(books);
  if (!book) return { path: action.fallbackPath, found: false };
  let suggestions: LibrarySuggestion[] = [];
  try {
    suggestions = await lookup.suggest(book.name, action.title, 5);
  } catch {
    suggestions = [];
  }
  const hit = bestArticleSuggestion(suggestions, action.title);
  if (hit?.path) return { path: libraryReaderRoute({ book: book.name, path: hit.path }), found: true };
  return { path: librarySearchRoute(action.title, book.name), found: false };
}

// ─── Now playing (fix list 5) ─────────────────────────────────

/** "Playing: Song by Artist" / "Paused: …" / "Nothing is playing." from this device's player. */
export function nowPlayingLine(player: Pick<AssistantPlayer, 'currentTrack' | 'isPlaying'> | null): string {
  const t = player?.currentTrack;
  if (!t) return 'Nothing is playing.';
  const name = t.title || t.filename || 'Unknown track';
  const by = t.artist ? ` by ${t.artist}` : '';
  return `${player.isPlaying ? 'Playing' : 'Paused'}: ${name}${by}`;
}
