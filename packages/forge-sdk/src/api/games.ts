import { getApiClient } from '../configure.ts';
import { SdkError } from '../errors.ts';
import { formatBytes } from '../core/byteSize.ts';
import type {
  Game,
  GameBuildRequest,
  GameBuilds,
  GameLastBuild,
  GameManifest,
} from '../types/game.ts';

/**
 * Game demos (fix item 80). Forge serves each game build under `/games/<slug>/`, on its own
 * games origin when the server has one (audit S-03); the files need the `forge_game_pass`
 * cookie, which the start page from {@link gamesApi.ticket} sets on that origin. Responses
 * are checked here, so a value that could break a URL (slug, commit) never reaches the page.
 */

/** How often an open Play page asks whether a newer build went live. */
export const GAME_UPDATE_CHECK_MS = 10 * 60 * 1000;
/** How long the Play page waits for the game's ready message before saying it did not start. */
export const GAME_READY_TIMEOUT_MS = 60 * 1000;
/** The message a game posts to its parent page once its main menu is up. */
export const GAME_READY_MESSAGE = { type: 'forge-game', event: 'ready' } as const;
/** What the start page (public/games-start.js) posts once it has looked after the saves. */
export const GAME_SAVES_MESSAGE_TYPE = 'forge-game-saves';
export interface GameSavesMessage {
  /** Short commit the saves were backed up under, or null. */
  backedUpAs: string | null;
  /** An older build's saves were put back (a rollback). */
  restored: boolean;
  /** The backup failed (play went on). */
  error: string | null;
}
/** The start page's saves message, or null for anything else. */
export function parseGameSavesMessage(data: unknown): GameSavesMessage | null {
  if (!isObj(data) || data.type !== GAME_SAVES_MESSAGE_TYPE) return null;
  return {
    backedUpAs: typeof data.backedUpAs === 'string' ? data.backedUpAs.slice(0, 12) : null,
    restored: data.restored === true,
    error: typeof data.error === 'string' ? data.error.slice(0, 200) : null,
  };
}

/** A one-use link to a build's start page (60 s), and the origin it is on. */
export interface GameTicket {
  /** Absolute on the games origin, or a path on Forge's own origin. */
  url: string;
  /** The games origin, or null when games are served from Forge's own origin. */
  origin: string | null;
}

const SLUG_RE = /^[a-z0-9_-]{1,64}$/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** True for a slug safe to put in a `/games/<slug>/` path. */
export function isGameSlug(v: unknown): v is string {
  return typeof v === 'string' && SLUG_RE.test(v);
}

/** True for a git commit (7-40 hex) safe to put in a `/b/<commit>/` path. */
export function isGameCommit(v: unknown): v is string {
  return typeof v === 'string' && COMMIT_RE.test(v);
}

/** A manifest from the server or a manifest.json file; null when it is not a usable one. */
export function parseGameManifest(raw: unknown): GameManifest | null {
  if (!isObj(raw)) return null;
  if (!isGameSlug(raw.slug) || !isGameCommit(raw.commit)) return null;
  const sv = raw.save_version;
  return {
    slug: raw.slug,
    title: str(raw.title) ?? raw.slug,
    repo: str(raw.repo),
    commit: raw.commit.toLowerCase(),
    builtAt: str(raw.built_at),
    sizeBytes: num(raw.size_bytes),
    saveVersion: typeof sv === 'number' && Number.isFinite(sv) ? String(sv) : str(sv),
    live: raw.live === true,
  };
}

/** One game from GET /api/v1/games; null when slug or repo is missing. */
export function parseGame(raw: unknown): Game | null {
  if (!isObj(raw) || !isGameSlug(raw.slug)) return null;
  const repo = str(raw.repo);
  if (!repo) return null;
  return {
    slug: raw.slug,
    title: str(raw.title) ?? raw.slug,
    repo,
    live: parseGameManifest(raw.live),
    waiting: parseGameManifest(raw.waiting),
  };
}

/** The games list: a bare array or `{games: [...]}`. Bad entries are dropped. */
export function parseGameList(raw: unknown): Game[] {
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.games) ? raw.games : null;
  if (!list) throw new SdkError(502, 'The server sent a games list Forge could not read');
  return list.map(parseGame).filter((g): g is Game => g !== null);
}

function parseLastBuild(raw: unknown): GameLastBuild | null {
  if (!isObj(raw)) return null;
  return {
    at: str(raw.at),
    commit: isGameCommit(raw.commit) ? raw.commit.toLowerCase() : null,
    ok: raw.ok === true,
    step: str(raw.step),
    logTail: typeof raw.log_tail === 'string' ? raw.log_tail : '',
  };
}

function parseRequest(raw: unknown): GameBuildRequest | null {
  if (!isObj(raw)) return null;
  const action = str(raw.action);
  if (!action) return null;
  return {
    id: typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id) : null,
    action,
    commit: isGameCommit(raw.commit) ? raw.commit.toLowerCase() : null,
    at: str(raw.at),
    doneAt: str(raw.done_at),
    ok: typeof raw.ok === 'boolean' ? raw.ok : null,
    message: str(raw.message),
  };
}

/** GET /api/v1/games/:slug/builds. */
export function parseGameBuilds(raw: unknown): GameBuilds {
  if (!isObj(raw)) throw new SdkError(502, 'The server sent a builds list Forge could not read');
  const builds = Array.isArray(raw.builds) ? raw.builds : [];
  const requests = Array.isArray(raw.requests) ? raw.requests : [];
  return {
    live: parseGameManifest(raw.live),
    waiting: parseGameManifest(raw.waiting),
    builds: builds.map(parseGameManifest).filter((m): m is GameManifest => m !== null),
    lastBuild: parseLastBuild(raw.last_build),
    requests: requests.map(parseRequest).filter((r): r is GameBuildRequest => r !== null),
    nextCursor: str(raw.next_cursor),
  };
}

/** "name" from "owner/name", a GitHub URL, or a bare name; lower case, no ".git". */
export function gameRepoName(repoOrUrl: string | null | undefined): string | null {
  const s = repoOrUrl?.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!s) return null;
  const last = s.split('/').pop();
  return last ? last.toLowerCase() : null;
}

/** The game built from a project's GitHub repo, matched by repo name; null when none. */
export function gameForProject(
  games: readonly Game[],
  githubUrl: string | null | undefined,
): Game | null {
  const name = gameRepoName(githubUrl);
  if (!name) return null;
  return games.find((g) => gameRepoName(g.repo) === name) ?? null;
}

/**
 * Name the game stores its saves under (IDBFS at `/<name>`, so the IndexedDB database is
 * `/<name>`). One per user and game, so two users on one computer, or two games, never share.
 */
export function gameDataName(userId: number, slug: string): string {
  // The games take [a-z0-9-] only, so arcane_bastion becomes arcane-bastion.
  return `forge-${userId}-${slug.replace(/_/g, '-')}`;
}

// Save database names and build paths now live where they are used: the start page
// (frontend/public/games-start.js) and the server's start route (audit S-03).

export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Build abc1234, 13 Dec 2026, 41.2 MB" (parts missing from the manifest are left out). */
export function gameBuildLine(m: GameManifest): string {
  const parts = [`Build ${shortCommit(m.commit)}`];
  if (m.builtAt) {
    const d = new Date(m.builtAt);
    if (!Number.isNaN(d.getTime())) {
      parts.push(`${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`);
    }
  }
  if (m.sizeBytes !== null) parts.push(formatBytes(m.sizeBytes));
  return parts.join(', ');
}

/** Requests the build service has not finished yet. */
export function pendingGameRequests(b: GameBuilds): GameBuildRequest[] {
  return b.requests.filter((r) => r.doneAt === null);
}

/** True when `next` is a different build from `current` (the live build moved on or back). */
export function isOtherBuild(current: GameManifest | null, next: GameManifest | null): boolean {
  return !!current && !!next && current.commit !== next.commit;
}

/** True when build `a` was made before build `b` (by built time; unknown times count as not older). */
export function isOlderBuild(a: { builtAt: string | null }, b: { builtAt: string | null }): boolean {
  if (!a.builtAt || !b.builtAt) return false;
  const ta = Date.parse(a.builtAt);
  const tb = Date.parse(b.builtAt);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta < tb;
}

function slugPath(slug: string): string {
  if (!isGameSlug(slug)) throw new SdkError(400, 'Not a game name');
  return `/api/v1/games/${slug}`;
}

export const gamesApi = {
  /** Every game, with its live and waiting builds (signed in). */
  async list(): Promise<Game[]> {
    return parseGameList(await getApiClient().get<unknown>('/api/v1/games'));
  },

  /**
   * A one-use start link for a build (audit S-03). Frame `url`: its page sets the 12-hour
   * `forge_game_pass` cookie on the games origin, backs the saves up and opens the build.
   */
  async ticket(slug: string, build: { commit: string; builtAt: string | null; dataName: string }): Promise<GameTicket> {
    const path = slugPath(slug);
    if (!isGameCommit(build.commit)) throw new SdkError(400, 'Not a build');
    const raw = await getApiClient().post<unknown>(`${path}/ticket`, {
      commit: build.commit,
      data: build.dataName,
      built_at: build.builtAt ?? '',
    });
    const url = isObj(raw) ? str(raw.url) : null;
    if (!url || !/^(https?:\/\/[^/]+)?\/games\//.test(url)) throw new SdkError(502, 'The game link could not be read');
    return { url, origin: isObj(raw) ? str(raw.origin) : null };
  },

  /** The live manifest, asked fresh (signed in). */
  async manifest(slug: string): Promise<GameManifest> {
    const m = parseGameManifest(await getApiClient().get<unknown>(`${slugPath(slug)}/manifest`));
    if (!m) throw new SdkError(502, 'The game manifest could not be read');
    return m;
  },

  /** Live, waiting and kept builds, the last build's log and open requests (admin). */
  async builds(slug: string): Promise<GameBuilds> {
    return parseGameBuilds(await getApiClient().get<unknown>(`${slugPath(slug)}/builds`));
  },

  /** Ask the build service on the home server to build the repo's main now (admin). */
  async rebuild(slug: string): Promise<void> {
    await getApiClient().post<void>(`${slugPath(slug)}/rebuild`);
  },

  /** Put a kept or waiting build live (admin). */
  async makeLive(slug: string, commit: string): Promise<void> {
    if (!isGameCommit(commit)) throw new SdkError(400, 'Not a build');
    await getApiClient().post<void>(`${slugPath(slug)}/builds/${commit}/make-live`);
  },

  /** Put the build before the live one back (admin). */
  async rollback(slug: string): Promise<void> {
    await getApiClient().post<void>(`${slugPath(slug)}/rollback`);
  },
};
