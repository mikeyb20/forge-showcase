/**
 * Game demos (fix item 80): a project's game, built to WebAssembly on the home server and
 * served by Forge under `/games/<slug>/`. Shapes follow the API contract in docs/games.md.
 */

/** One build's manifest.json (`/games/<slug>/manifest.json` is the live one). */
export interface GameManifest {
  slug: string;
  title: string;
  /** "owner/name" of the repo, when the manifest says. */
  repo: string | null;
  /** Full or short git commit the build came from; also its folder name under `b/`. */
  commit: string;
  /** ISO time the build finished, or null when the build did not say. */
  builtAt: string | null;
  /** Bytes of the whole build folder, or null when unknown. */
  sizeBytes: number | null;
  /** The game's save format version; a change waits for an admin's OK before going live. */
  saveVersion: string | null;
  /** True for the build players get now. */
  live: boolean;
}

/** One game as GET /api/v1/games lists it. */
export interface Game {
  slug: string;
  title: string;
  /** "owner/name" of the GitHub repo the game is built from. */
  repo: string;
  /** The live build; null before the first build has gone live. */
  live: GameManifest | null;
  /** A build that passed its checks but changes the save version, waiting for an admin. */
  waiting: GameManifest | null;
}

/** The last build run (admin). */
export interface GameLastBuild {
  at: string | null;
  commit: string | null;
  ok: boolean;
  /** Step that failed or finished last (e.g. "build", "check"), when the service said. */
  step: string | null;
  /** Last lines of the build log. */
  logTail: string;
}

/** A request an admin made of the build service; pending while `doneAt` is null. */
export interface GameBuildRequest {
  id: string | null;
  /** "rebuild", "make-live" or "rollback" (unknown actions from a newer server are kept). */
  action: string;
  commit: string | null;
  at: string | null;
  doneAt: string | null;
  /** Result once done; null while pending. */
  ok: boolean | null;
  message: string | null;
}

/** GET /api/v1/games/:slug/builds (admin). */
export interface GameBuilds {
  live: GameManifest | null;
  waiting: GameManifest | null;
  /** Kept builds, newest first (the server keeps 3). */
  builds: GameManifest[];
  lastBuild: GameLastBuild | null;
  requests: GameBuildRequest[];
  nextCursor: string | null;
}
