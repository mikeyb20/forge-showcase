#!/usr/bin/env node
// Headless boot check for one game build folder (docs/games.md).
//
//   node check-game-build.mjs <folder> [--timeout 60]
//
// Serves the folder on 127.0.0.1 (random port, correct wasm MIME type), opens
// index.html?data=forge-check in headless Chromium with software WebGL
// (SwiftShader), and waits for the game's console line `[forge-game] menu ready`
// (the game contract in docs/games.md). Exit 0 = the menu came up, 1 = it didn't
// in time or the page crashed, 2 = usage or Playwright/Chromium missing.
//
// Playwright: uses playwright-core from deploy/games/node_modules (npm ci in the
// installed copy, see docs/games.md), else a global `playwright`. The browser comes
// from PLAYWRIGHT_BROWSERS_PATH, or GAMES_CHROMIUM (path to a chromium binary).

import { createServer } from 'node:http';
import { createReadStream, statSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const READY = '[forge-game] menu ready';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function usage(msg) {
  if (msg) console.error(`check-game-build: ${msg}`);
  console.error('usage: node check-game-build.mjs <folder> [--timeout seconds]');
  process.exit(2);
}

const args = process.argv.slice(2);
let folder = null;
let timeoutS = 60;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--timeout') {
    timeoutS = Number(args[++i]);
    if (!Number.isFinite(timeoutS) || timeoutS <= 0) usage('bad --timeout');
  } else if (!folder) folder = args[i];
  else usage(`unexpected argument ${args[i]}`);
}
if (!folder) usage();
let root;
try {
  root = realpathSync(folder);
  if (!statSync(root).isDirectory()) usage(`${folder} is not a folder`);
} catch {
  usage(`no such folder ${folder}`);
}

function loadChromium() {
  const req = createRequire(import.meta.url);
  for (const name of ['playwright-core', 'playwright']) {
    try {
      return req(name).chromium;
    } catch {
      /* try the next one */
    }
  }
  console.error('check-game-build: Playwright is not installed (run npm ci in the tooling folder, docs/games.md)');
  process.exit(2);
}

// Flat folder only: no sub-paths, no dot files, nothing outside root.
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const name = decodeURIComponent(url.pathname.replace(/^\/+/, '')) || 'index.html';
  if (name.includes('/') || name.includes('\\') || name.startsWith('.') || name.includes('\0')) {
    res.writeHead(404).end();
    return;
  }
  const file = path.join(root, name);
  let st;
  try {
    st = statSync(file);
  } catch {
    res.writeHead(404).end();
    return;
  }
  if (!st.isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(name)] ?? 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': 'no-store',
  });
  createReadStream(file).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const chromium = loadChromium();

const started = Date.now();
let browser;
let result = 1;
try {
  const launch = {
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  };
  if (process.env.GAMES_CHROMIUM) launch.executablePath = process.env.GAMES_CHROMIUM;
  try {
    browser = await chromium.launch(launch);
  } catch (e) {
    console.error(`check-game-build: cannot start Chromium: ${String(e.message).split('\n')[0]}`);
    console.error('  install it once: see docs/games.md, "Headless browser"');
    process.exit(2);
  }
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  let failed = null;
  const ready = new Promise((resolve) => {
    page.on('console', (msg) => {
      const text = msg.text();
      console.log(`console.${msg.type()}: ${text.slice(0, 500)}`);
      if (text.includes(READY)) resolve(true);
    });
  });
  page.on('pageerror', (err) => {
    console.log(`page error: ${String(err.message).slice(0, 500)}`);
    failed ??= `page error: ${String(err.message).split('\n')[0].slice(0, 200)}`;
  });
  page.on('crash', () => {
    failed ??= 'the page crashed';
  });
  page.on('requestfailed', (r) => console.log(`request failed: ${r.url()} ${r.failure()?.errorText ?? ''}`));
  page.on('response', (r) => {
    if (r.status() >= 400) console.log(`HTTP ${r.status()}: ${r.url()}`);
  });

  await page.goto(`http://127.0.0.1:${port}/index.html?data=forge-check`, { waitUntil: 'load', timeout: timeoutS * 1000 });
  const timer = new Promise((resolve) => setTimeout(() => resolve(false), Math.max(1, timeoutS * 1000 - (Date.now() - started))));
  const crashed = new Promise((resolve) => {
    const iv = setInterval(() => {
      if (failed === 'the page crashed') {
        clearInterval(iv);
        resolve(false);
      }
    }, 250);
    timer.then(() => clearInterval(iv));
  });
  const ok = await Promise.race([ready, timer, crashed]);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (ok) {
    console.log(`check passed: menu ready after ${secs} s${failed ? ` (note: ${failed})` : ''}`);
    result = 0;
  } else {
    console.log(`check FAILED: no '${READY}' within ${timeoutS} s${failed ? ` (${failed})` : ''}`);
  }
} catch (e) {
  console.log(`check FAILED: ${String(e.message).split('\n')[0]}`);
} finally {
  await browser?.close().catch(() => {});
  server.close();
}
process.exit(result);
