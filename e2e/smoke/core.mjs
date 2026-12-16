#!/usr/bin/env node
// core.mjs — headless, exit-coded smoke of the core Forge web flows against a
// real server + built frontend. Run by .github/workflows/e2e.yml on every PR
// that touches server, frontend or SDK code; also runnable locally.
//
//   1. Log in through the real form.
//   2. Visit every main page and check it is still on that route afterwards
//      (unknown routes redirect to /, which would otherwise pass silently);
//      fail on uncaught page errors, console errors, or any /api response
//      >= 400 that is not in ALLOWED_API_4XX.
//   3. Upload a file through the Files UI and see it listed.
//   4. Send a chat message through the UI (REST + WebSocket path) and see it
//      rendered and stored.
//   5. Open Library from the side menu: same tab, books or "Library is not set up".
//   6. Upload a short MP3 (made with ffmpeg at runtime), open the Music
//      library, play it, and check the player clock advances.
//   7. Game demos (fix item 80): put a stub game build in the server's games_path,
//      open its project's Play page, click to start and wait for the game's ready
//      message. Runs when FORGE_GAMES_PATH (the server's games_path) is set. With
//      FORGE_GAMES_ORIGIN (audit S-03) the game must run on that origin, and the stub
//      tries to use the login from there: refresh and /users/me must give it nothing.
//
// Prints `SMOKE PASS` / `SMOKE FAIL <step>: <reason>`; exits 0/1. Screenshot on
// failure to $SMOKE_DIR (default .design-audit/). Env: FORGE_BASE, FORGE_USER,
// FORGE_PASS, FORGE_CHROME (see ../web/lib/*.mjs), FORGE_GAMES_PATH, FORGE_GAMES_ORIGIN;
// needs `ffmpeg` on PATH.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, newContext, BASE_URL } from '../web/lib/browser.mjs';
import { formLogin, apiLogin, authedFetch } from '../web/lib/login.mjs';

const DIR = process.env.SMOKE_DIR ?? '.design-audit';
const ROUTES = [
  '/',
  '/files',
  '/music',
  '/photos',
  '/chat',
  '/calendar',
  '/notes',
  '/projects',
  '/search',
  '/settings',
  '/activity',
  '/admin/users',
];

// Where a visit may legitimately end up other than the route itself.
const LANDS_ON = {
  // The chat page opens the first channel when there is one.
  '/chat': /^\/chat(\/\d+)?$/,
  // Admin pages moved into Settings > Admin (fix item 57); the old URL redirects there.
  '/admin/users': /^\/settings$/,
};

// /api responses >= 400 that are expected in a healthy run. Everything else
// fails the smoke. Keep each entry narrow and say why it is not a defect.
const ALLOWED_API_4XX = [
  // On first load the app tries a silent refresh before anyone has logged in;
  // with no refresh cookie the server answers 401 and the login form shows.
  { method: 'POST', status: 401, path: /^\/api\/v1\/auth\/refresh$/ },
];

function allowedApiError(method, status, pathname) {
  return ALLOWED_API_4XX.some(
    (a) => a.status === status && a.method === method && a.path.test(pathname),
  );
}

// Console noise that is not a defect: favicon misses.
const IGNORED_CONSOLE = [
  /favicon/i,
  // The stub game's probe (audit S-03): its tries at the app's API are meant to be refused,
  // and the games CSP (connect-src 'self') says so in the console.
  /^Connecting to '[^']*\/api\/v1\/(auth\/refresh|users\/me)' violates the following Content Security Policy directive: "connect-src 'self'"/,
  /^Fetch API cannot load \S*\/api\/v1\/(auth\/refresh|users\/me)\. Refused to connect because it violates the document's Content Security Policy\.$/,
];
// The browser's own line for a failed request; the URL is in msg.location().
const FAILED_RESOURCE = /Failed to load resource: the server responded with a status of (\d+)/i;

let step = 'start';
const problems = [];

function watch(page) {
  page.on('pageerror', (err) => problems.push(`[${step}] pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (IGNORED_CONSOLE.some((re) => re.test(text))) return;
    const failed = text.match(FAILED_RESOURCE);
    if (failed) {
      // /api failures are judged (and reported once) by the response handler,
      // which knows the method. Anything else (a missing asset) is a defect.
      let pathname = '';
      try {
        pathname = new URL(msg.location().url).pathname;
      } catch {
        /* no URL: report below */
      }
      if (pathname.startsWith('/api/')) return;
      if (/favicon/i.test(pathname)) return;
      problems.push(`[${step}] console.error: ${text} (${pathname || 'unknown url'})`);
      return;
    }
    problems.push(`[${step}] console.error: ${text}`);
  });
  page.on('response', (res) => {
    const url = new URL(res.url());
    const status = res.status();
    if (!url.pathname.startsWith('/api/') || status < 400) return;
    const method = res.request().method();
    if (status < 500 && allowedApiError(method, status, url.pathname)) return;
    problems.push(`[${step}] HTTP ${status} ${method} ${url.pathname}`);
  });
}

function assertClean() {
  if (problems.length > 0) throw new Error(problems.join('\n  '));
}

/** Seconds shown in a m:ss player clock, or NaN. */
function clockSeconds(text) {
  const m = /^(\d+):(\d{2})$/.exec(text.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
}

/**
 * Upload a 4 s, 440 Hz MP3 through the Files UI, play it from the Music
 * library's Tracks tab, and wait for the player bar clock to reach 0:02.
 */
async function playUploadedTone(page, stamp) {
  const name = `smoke-tone-${stamp}`;
  const mp3 = path.join(os.tmpdir(), `${name}.mp3`);
  execFileSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-b:a', '64k', mp3],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );

  await page.goto(new URL('/files', BASE_URL).href, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Upload', exact: true }).first().click();
  await page.locator('input[type="file"]').setInputFiles(mp3);
  await page.getByRole('button', { name: /^Upload \d+ file/ }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByText(`${name}.mp3`).first().waitFor();

  await page.goto(new URL('/music', BASE_URL).href, { waitUntil: 'networkidle' });
  await page.getByRole('tab', { name: 'tracks' }).click();
  // The row shows the title (filename without extension when untagged).
  await page.getByRole('button', { name: new RegExp(name) }).first().click();

  const clock = page.getByTestId('player-time');
  await clock.waitFor();
  const deadline = Date.now() + 15000;
  let last = '';
  while (Date.now() < deadline) {
    last = await clock.innerText();
    if (clockSeconds(last) >= 2) return;
    await page.waitForTimeout(250);
  }
  throw new Error(`player clock did not advance (still ${last || 'empty'} after 15 s)`);
}

const STUB_GAME_SLUG = 'smoke_game';

/**
 * Write a stub game build the way the build service lays one out (docs/games.md):
 * <games_path>/<slug>/builds/<commit>/, a `current` symlink and the live manifest.json.
 * The stub follows the game contract: it posts the ready message once "the menu" is up.
 * Its script is a file, not inline, because /games/* allows scripts from 'self' only.
 */
function writeStubGame(gamesPath, stamp, probe) {
  const commit = (stamp.toString(16) + '0000000').slice(0, 7);
  const root = path.join(gamesPath, STUB_GAME_SLUG);
  const dir = path.join(root, 'builds', commit);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Smoke game</title></head>' +
      '<body><canvas id="canvas" width="320" height="200"></canvas>' +
      '<script src="smoke_game.js"></script></body></html>\n',
  );
  // The probe (audit S-03): from the game, try to get a login out of the page that frames
  // it. Each answer is reported to the parent; anything readable with a token is a leak.
  const probeJs = probe
    ? "const app = location.ancestorOrigins && location.ancestorOrigins[0];\n" +
      "async function tryIt(path, init) {\n" +
      "  try { const r = await fetch(app + path, { credentials: 'include', ...init });\n" +
      "    const t = await r.text(); return /access_token|\"username\"/.test(t) ? 'LEAK ' + r.status : 'no token ' + r.status;\n" +
      "  } catch (e) { return 'blocked'; }\n" +
      "}\n" +
      "(async () => {\n" +
      "  const refresh = await tryIt('/api/v1/auth/refresh', { method: 'POST' });\n" +
      "  const me = await tryIt('/api/v1/users/me', {});\n" +
      "  window.parent.postMessage({ type: 'smoke-probe', refresh, me, origin: location.origin }, '*');\n" +
      "})();\n"
    : '';
  fs.writeFileSync(
    path.join(dir, 'smoke_game.js'),
    "const data = new URLSearchParams(location.search).get('data');\n" +
      "console.log('[forge-game] menu ready', data);\n" +
      probeJs +
      "window.parent.postMessage({ type: 'forge-game', event: 'ready' }, '*');\n",
  );
  const manifest = {
    slug: STUB_GAME_SLUG,
    title: 'Smoke game',
    repo: `smoke/${STUB_GAME_SLUG}`,
    commit,
    built_at: new Date().toISOString(),
    size_bytes: 1024,
    save_version: '1',
    live: true,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
  const current = path.join(root, 'current');
  fs.rmSync(current, { force: true });
  fs.symlinkSync(path.join('builds', commit), current);
  return commit;
}

/** The stub game plays inside the Forge frame on its project's Play page. */
async function playStubGame(page, gamesPath, stamp, gamesOrigin) {
  const commit = writeStubGame(gamesPath, stamp, !!gamesOrigin);
  const { accessToken } = await apiLogin(BASE_URL);
  const res = await authedFetch(BASE_URL, accessToken, '/api/v1/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: `Smoke game ${stamp}`, github_url: `https://github.com/smoke/${STUB_GAME_SLUG}` }),
  });
  if (!res.ok) throw new Error(`create project HTTP ${res.status}`);
  const project = await res.json();

  await page.goto(new URL(`/projects/${project.id}/play`, BASE_URL).href, { waitUntil: 'networkidle' });
  await page.getByTestId('game-version').filter({ hasText: `Build ${commit}` }).waitFor();
  // Catch the stub's probe report (audit S-03), sent by the game from its own origin.
  await page.evaluate(() => {
    window.__probe = null;
    window.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'smoke-probe') window.__probe = e.data;
    });
  });
  await page.getByTestId('game-start').click();
  const frame = page.getByTestId('game-frame');
  await frame.waitFor();
  const src = await frame.getAttribute('src');
  // A one-use start link (audit S-03), on the games origin when there is one.
  const startPath = `/games/${STUB_GAME_SLUG}/start?ticket=`;
  if (!src?.startsWith((gamesOrigin ?? '') + startPath)) {
    throw new Error(`unexpected game URL ${src}`);
  }
  // The overlay goes once the page got the game's ready message.
  await page.getByText('Loading Smoke game…').waitFor({ state: 'detached', timeout: 60000 });
  if (await page.getByText("The game didn't start within a minute.").count()) {
    throw new Error('the stub game never said it was ready');
  }
  if (gamesOrigin) {
    await page.waitForFunction(() => window.__probe !== null, null, { timeout: 15000 });
    const probe = await page.evaluate(() => window.__probe);
    console.log(`SMOKE game probe: ${JSON.stringify(probe)}`);
    if (probe.origin !== gamesOrigin) throw new Error(`game ran on ${probe.origin}, not ${gamesOrigin}`);
    if (String(probe.refresh).startsWith('LEAK') || String(probe.me).startsWith('LEAK')) {
      throw new Error(`the game reached the login: ${JSON.stringify(probe)}`);
    }
    // The page's own session still works after the game's tries.
    const me = await page.evaluate(async () => (await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' })).status);
    if (me !== 200) throw new Error(`the page's own refresh answered ${me} after the game ran`);
  }
}

async function main() {
  const stamp = Date.now();
  const browser = await launchBrowser({ headless: true });
  const context = await newContext(browser);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  watch(page);

  try {
    step = 'login';
    await formLogin(page);
    assertClean();

    for (const route of ROUTES) {
      step = `visit ${route}`;
      await page.goto(new URL(route, BASE_URL).href, { waitUntil: 'networkidle' });
      const landed = new URL(page.url()).pathname;
      if (landed === '/login') throw new Error('bounced to /login');
      // App.tsx sends unknown routes to "/", so a page that stopped existing
      // would otherwise "pass" by rendering the dashboard.
      const ok = LANDS_ON[route] ? LANDS_ON[route].test(landed) : landed === route;
      if (!ok) throw new Error(`expected to stay on ${route}, ended on ${landed}`);
      const text = (await page.locator('body').innerText()).trim();
      if (text.length === 0) throw new Error('blank page');
      assertClean();
    }

    step = 'upload';
    const fileName = `_smoke_${stamp}.txt`;
    const filePath = path.join(os.tmpdir(), fileName);
    fs.writeFileSync(filePath, `forge e2e smoke ${stamp}\n`);
    await page.goto(new URL('/files', BASE_URL).href, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Upload', exact: true }).first().click();
    await page.locator('input[type="file"]').setInputFiles(filePath);
    await page.getByRole('button', { name: /^Upload \d+ file/ }).click();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByText(fileName).first().waitFor();
    assertClean();

    step = 'chat';
    const { accessToken } = await apiLogin(BASE_URL);
    const created = await authedFetch(BASE_URL, accessToken, '/api/v1/chat/channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `smoke-${stamp}`, is_public: false }),
    });
    if (!created.ok) throw new Error(`create channel HTTP ${created.status}`);
    const channel = await created.json();
    const message = `smoke message ${stamp}`;
    await page.goto(new URL(`/chat/${channel.id}`, BASE_URL).href, { waitUntil: 'networkidle' });
    const input = page.getByPlaceholder(/Type a message/);
    await input.fill(message);
    await input.press('Enter');
    await page.getByText(message).first().waitFor();
    const list = await authedFetch(
      BASE_URL,
      accessToken,
      `/api/v1/chat/channels/${channel.id}/messages?limit=10`,
    );
    const body = await list.json();
    const stored = (body.messages ?? []).some((m) => m.content === message);
    if (!stored) throw new Error('message rendered but not returned by the API');
    assertClean();

    // Hub M-04: capture on web, file it, find it by kind filter.
    step = 'notes inbox';
    const thought = `smoke idea ${stamp}`;
    await page.goto(new URL('/notes?view=inbox', BASE_URL).href, { waitUntil: 'networkidle' });
    const capture = page.getByLabel('Capture to inbox');
    await capture.fill(thought);
    await capture.press('Enter');
    await page.getByRole('button', { name: new RegExp(thought) }).click();
    await page.getByLabel('Kind', { exact: true }).selectOption('idea');
    await page.getByLabel('Kind', { exact: true }).and(page.locator(':enabled')).waitFor();
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(thought) }).waitFor({ state: 'detached' });
    await page.goto(new URL('/notes?kind=idea', BASE_URL).href, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: new RegExp(thought) }).waitFor();
    assertClean();

    // F-40 (M-44): Library is a page in the shell, same tab. With no kiwix-serve behind
    // /kiwix/ (the usual smoke run) it must say so instead of breaking; with one, books show.
    step = 'library';
    await page.goto(new URL('/', BASE_URL).href, { waitUntil: 'networkidle' });
    const pagesBefore = context.pages().length;
    await page.getByRole('link', { name: 'Library', exact: true }).first().click();
    await page.waitForURL((u) => u.pathname === '/library');
    if (context.pages().length !== pagesBefore) throw new Error('Library opened a new tab');
    await page
      .getByRole('list', { name: 'Books' })
      .or(page.getByRole('alert').filter({ hasText: 'Library is not set up' }))
      .first()
      .waitFor();
    assertClean();

    step = 'music';
    await playUploadedTone(page, stamp);
    assertClean();

    step = 'game';
    if (process.env.FORGE_GAMES_PATH) {
      await playStubGame(page, process.env.FORGE_GAMES_PATH, stamp, process.env.FORGE_GAMES_ORIGIN || null);
      assertClean();
    } else {
      console.log('SMOKE SKIP game: FORGE_GAMES_PATH not set');
    }

    console.log('SMOKE PASS');
  } catch (err) {
    console.log(`SMOKE FAIL ${step}: ${err instanceof Error ? err.message : String(err)}`);
    try {
      fs.mkdirSync(DIR, { recursive: true });
      await page.screenshot({ path: path.join(DIR, 'smoke-core-fail.png'), fullPage: true });
    } catch {
      /* screenshot is best effort */
    }
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
