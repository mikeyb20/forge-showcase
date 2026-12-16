// cdp.mjs — attach to the tester's own Chrome over CDP (read-only) and stream
// one line per interesting event to stdout, so Claude's Monitor can consume it
// line-by-line. Also drive.mjs reuses wirePageListeners() on a page it owns.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

// Every stdout line is one event. Use process.stdout.write (never console.log,
// which the page's own console listener would otherwise not shadow but keeps
// intent explicit) so Monitor sees exactly one record per newline.
function line(s) {
  process.stdout.write(s + '\n');
}

function truncate(s, n = 300) {
  const str = String(s ?? '');
  return str.length > n ? str.slice(0, n) + '…' : str;
}

// Path-only (no query string), for stable log lines. Returns null on unpar. urls.
function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

function isApiOrWs(p) {
  return typeof p === 'string' && (p.startsWith('/api/') || p.startsWith('/ws'));
}

/**
 * Wire listeners on a single page. Exported so drive.mjs can reuse it on a page
 * it launched itself (rather than one discovered over CDP).
 * @param {import('playwright-core').Page} page
 */
export function wirePageListeners(page) {
  page.on('console', (msg) => {
    line(`WEB console.${msg.type()} ${truncate(msg.text())}`);
  });

  page.on('pageerror', (err) => {
    line(`WEB pageerror ${truncate(err && err.message ? err.message : String(err))}`);
  });

  // Requests that already produced a response. Chrome can still emit `requestfailed`
  // (ERR_ABORTED) for them when body loading is cut short — e.g. a 204 DELETE at
  // browser close — which is not a real failure.
  const responded = new WeakSet();

  page.on('requestfailed', (req) => {
    const failure = req.failure();
    const errorText = failure ? failure.errorText : 'unknown';
    if (responded.has(req)) return;
    // A full navigation aborts in-flight Vite module loads (/src/…, /node_modules/…);
    // that is noise. Only surface aborts for API/WS requests.
    if (errorText === 'net::ERR_ABORTED' && !isApiOrWs(pathOf(req.url()))) return;
    line(`WEB requestfailed ${req.method()} ${req.url()} ${errorText}`);
  });

  page.on('response', (resp) => {
    try {
      responded.add(resp.request());
      const p = pathOf(resp.url());
      if (!isApiOrWs(p)) return; // skip static assets + Vite HMR noise
      const status = resp.status();
      const method = resp.request().method();
      const rid = (resp.headers()['x-request-id'] || '').slice(0, 12) || '-';
      const bang = status >= 400 ? '! ' : '';
      line(`WEB ${method} ${bang}${status} ${p} rid=${rid}`);
    } catch {
      /* ignore transient response-parse errors */
    }
  });

  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      line(`WEB nav ${frame.url()}`);
    }
  });
}

/**
 * Wire every existing page of a context plus any page opened later.
 * @param {import('playwright-core').BrowserContext} context
 */
export function wireContextListeners(context) {
  for (const page of context.pages()) {
    wirePageListeners(page);
  }
  context.on('page', (page) => {
    wirePageListeners(page);
  });
}

/**
 * Connect to a running Chrome's DevTools endpoint (read-only) and wire listeners
 * for every existing context/page and all future pages.
 * @param {string} endpoint
 * @returns {Promise<import('playwright-core').Browser>}
 */
export async function attach(endpoint = 'http://localhost:9222') {
  const browser = await chromium.connectOverCDP(endpoint);
  for (const context of browser.contexts()) {
    wireContextListeners(context);
  }
  return browser;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Next 2-digit screenshot index for `<prefix>NN-` files already in `dir`.
 * Seeds at max+1, or 01 when none match. Missing dir → 1.
 * Exported for unit testing the numbering.
 * @returns {number}
 */
export function nextIndex(dir, prefix) {
  let max = 0;
  try {
    const re = new RegExp('^' + escapeRegExp(prefix) + '([0-9]{2})-');
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(re);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > max) max = n;
      }
    }
  } catch {
    /* dir may not exist yet */
  }
  return max + 1;
}

/**
 * Screenshot the given page into `<dir>/<prefix><NN>-<label>.png` and print
 * `SHOT <path>`. NN is auto-incremented from existing files. Creates dir.
 * @returns {Promise<string>} the written path
 */
export async function screenshot(page, dir, prefix, label) {
  fs.mkdirSync(dir, { recursive: true });
  const nn = String(nextIndex(dir, prefix)).padStart(2, '0');
  const safeLabel = String(label ?? 'shot').replace(/[^a-zA-Z0-9._-]+/g, '-');
  const file = path.join(dir, `${prefix}${nn}-${safeLabel}.png`);
  await page.screenshot({ path: file });
  line(`SHOT ${file}`);
  return file;
}
