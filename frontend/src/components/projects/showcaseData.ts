// The job-application showcase on the Projects page (thread "Showcase my projects for job
// applications", 2026-12-13). Static copy, written from each repo as it stood that day. Every
// number here was read from the repo or counted by running its tests; nothing is estimated.
// When a number changes, change it here and say where it came from in the PR.
//
// The gaps that weaken these cards (private repos, no screenshots, paused CI) are listed in
// docs/showcase/GAPS.md.

export interface ShowcaseLink {
  label: string;
  href: string;
}

export interface ShowcaseProject {
  /** Stable key, also used to find the matching Forge project by GitHub repo name. */
  slug: string;
  /** GitHub repo name (owner mikeyb20) the card is about. */
  repo: string;
  title: string;
  /** One line, at most 15 words. */
  pitch: string;
  /** Screenshot or GIF under frontend/public; absent until one exists (see GAPS.md). */
  media?: { src: string; alt: string };
  stack: string[];
  /** 2-3 bullets, framed as systems and integration work. */
  shows: string[];
  /** 2-3 bullets, each "problem → how it was solved (where)". */
  hard: string[];
  /** Proof the reader can check: tests run, commit count, how it ships. */
  proof: string[];
  /**
   * Outside links (a live demo). The repos are private: the way in is the project's own page in
   * Forge (README, screenshots, demo), reached from the card, never a GitHub link.
   */
  links: ShowcaseLink[];
}

export const SHOWCASE_HEADLINE = 'A developer who makes systems work together';

export const SHOWCASE_INTRO =
  'Before software I worked in the field on elevators and building systems: CSA B44 code, ' +
  'controllers and building management systems. These three projects are where I do the same ' +
  'job in code: getting separate parts to talk to each other and keep working.';

export const SHOWCASE: ShowcaseProject[] = [
  {
    slug: 'forge',
    repo: 'forge',
    title: 'Forge',
    pitch: 'A home server I built from raw sockets up: files, media, chat, notes, phone app.',
    // TODO: add a GIF of the dashboard, then a song playing on the phone (GAPS.md, Forge 2).
    stack: [
      'C++20',
      'epoll',
      'PostgreSQL',
      'WebSocket',
      'React + TypeScript',
      'Expo / React Native',
      'Shared TypeScript SDK',
    ],
    shows: [
      'One server, two clients: the web app and the Android app share one TypeScript SDK, so a REST or WebSocket change lands once for both.',
      'Talks to outside systems without stalling: GitHub, RSS feeds, weather and exchange rates, a local LLM server, the Anthropic API and an offline Kiwix library.',
      'Two-way sync with a system it does not own: to-dos live in Forge’s database and sync in batches to another repo through that repo’s own writer, newest change wins, no change applied twice.',
    ],
    hard: [
      'HTTP/1.1 on raw sockets → the parser keeps the bytes after one request as the start of the next (pipelining) and streams multipart uploads to disk in 64 KB writes instead of memory (server/src/core/HttpParser).',
      'Seeking in songs and videos → Range requests with exact Content-Range arithmetic, 206 and 416 answers and files sent in chunks (server/src/core/Middleware, HttpResponse).',
      'Slow upstream calls froze the single-threaded loop → one keyed, bounded BackgroundWorker queue: repeat requests share one upstream call and a full queue serves the last good value (server/src/util/BackgroundWorker.h).',
    ],
    proof: [
      'Tests run 2026-12-13: server 1,085 cases (Debug + AddressSanitizer), SDK 1,230, web 703, phone 498.',
      '506 commits, 175 merged pull requests since February 2026.',
      'Runs every day on my home PC; every merge passes the full suite first.',
    ],
    links: [],
  },
  {
    slug: 'arcane_industry',
    repo: 'arcane_industry',
    title: 'Arcane Industry',
    pitch: 'A factory-automation game on my own C++ engine, with a bot that plays it through.',
    // TODO: add a GIF of belts feeding the depot, then the hero clearing a wall (GAPS.md, Arcane Industry 2).
    stack: ['C++17', 'SDL2', 'OpenGL 3.3', 'CMake', 'JSON game data', 'Python checks'],
    shows: [
      'A bot that plays the game as a test harness: headless runs from a seed drive the real simulation through an action API, check invariants and save and reload mid-run. 9 of 11 seeds reach the end.',
      'Layers kept apart: the simulation builds with no SDL or OpenGL, so it and its tests run headless; the renderer and UI sit on top.',
      'Determinism guarded: a per-module state hash is checked against a golden file, and any change that moves it has to say so.',
    ],
    hard: [
      'Proving a run can be finished → a commander walks the 35-step winning path, builds a belt supply line for each missing item and reports any step that stalls (src/Harness: HarnessRunner, FloorCommander, CriticalPath).',
      'Ground and air units need different routes → A* on the ground grid with terrain and building rules, a separate air pathfinder, both behind one interface (src/Pathfinding).',
      'A heap corruption in world generation → found with ASan and UBSan: two different PathNode structs (16 and 28 bytes) shared one name and the linker merged them. Fixed with anonymous namespaces, now a rule.',
    ],
    proof: [
      'Tests run 2026-12-13: 6,053 passing in a build that treats every warning as an error.',
      '1,220 commits, 177 merged pull requests since March 2025.',
      'Game data (buildings, recipes, tech, cards) lives in JSON with its own checks.',
    ],
    links: [],
  },
  {
    slug: 'leakdrill',
    repo: 'poker-trainer',
    title: 'LeakDrill',
    pitch: 'A poker trainer that finds the leaks in your play and drills the fixes.',
    // TODO: add a GIF of a hand played, then the leak report and a drill (GAPS.md, LeakDrill 2).
    stack: ['TypeScript', 'React', 'Vite PWA', 'Capacitor (Android)', 'Dexie / IndexedDB', 'Vitest + fast-check', 'Playwright'],
    shows: [
      'A usable product: play cash games and tournaments against tunable bots, review every decision, then drill the spots you lose money in.',
      'Reads other systems’ data: imports PokerStars, GGPoker and PHH hand histories and replays every hand through its own engine before storing it.',
      'Runs entirely on the device: no server, no accounts. Web app on phone or desktop, and an Android build headed for Google Play.',
    ],
    hard: [
      'Trusting imported hands → pots and side pots are rebuilt apart from the betting state machine, so the validator can recompute every pot and reject a hand that does not add up (packages/engine/src/pots.ts, packages/validator).',
      'Copying a real player → a bot is fitted to their stats and bet sizes and pulled toward the nearest preset where the sample is thin (packages/clone: fit.ts, shrink.ts).',
      'Tournament decisions → ICM-aware push/fold plus table balancing and breaking for 45 to 180 player fields (packages/tournament: icm.ts, balance.ts).',
    ],
    proof: [
      'Tests run 2026-12-13: 2,843 passing, 41 skipped, 0 failing (175 files).',
      '943 commits, 259 merged pull requests since November 2026.',
      'Every merge to main is built and served by Cloudflare a few minutes later.',
    ],
    links: [],
  },
];
