#!/usr/bin/env node
// calendar.mjs — headless, exit-coded Calendar smoke. Creates an event through
// the real UI, asserts it renders as a month-grid chip, opens + deletes it,
// asserts it is gone, then API-cleans any leftover _caltest_ events. Prints
// `SMOKE PASS` / `SMOKE FAIL <step>` and exits 0/1 accordingly.
//
// Selector provenance (read from source; NOT yet exercised against a live app
// in this environment — the server can't be started here):
//   * "New event" button  -> frontend/src/components/calendar/CalendarView.tsx:173
//   * Title input label "Title" (id event-title) -> EventEditor.tsx:179
//   * "Save" button (create+edit) -> EventEditor.tsx:242
//   * "Delete" button, NO confirm dialog (immediate) -> EventEditor.tsx:234
//   * Month chip carries title attr == exact title (getByTitle) -> MonthGrid.tsx:19
//   * List GET /api/v1/events -> {events, has_more, next_cursor}; limit/cursor
//     only; DELETE /api/v1/events/:id -> packages/forge-sdk/src/api/events.ts
// UNVERIFIED against a running render: exact label/text matching, chip timing
// after refetch, and that the new event (today 09:00 default) lands in the
// current month window. Kept robust via auto-waits + polling.
import { launchBrowser, newContext, BASE_URL } from '../web/lib/browser.mjs';
import { formLogin, apiLogin, authedFetch, DEFAULT_USER, DEFAULT_PASS } from '../web/lib/login.mjs';
import { wirePageListeners, screenshot } from '../web/lib/cdp.mjs';

const DIR = '.design-audit';
const USER = DEFAULT_USER;
const PASS = DEFAULT_PASS;

// Poll until the locator resolves to zero elements, or throw on timeout.
async function waitGone(locator, timeout = 10000) {
  const start = Date.now();
  for (;;) {
    if ((await locator.count()) === 0) return;
    if (Date.now() - start >= timeout) throw new Error('element still present');
    await new Promise((r) => setTimeout(r, 250));
  }
}

// Delete every event whose title starts with `_caltest_`, paginating the list.
async function cleanupCaltest(baseUrl, token) {
  let cursor = null;
  let deleted = 0;
  do {
    const qs = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100';
    const res = await authedFetch(baseUrl, token, `/api/v1/events${qs}`);
    if (!res.ok) throw new Error(`list events HTTP ${res.status}`);
    const body = await res.json();
    const events = Array.isArray(body.events) ? body.events : [];
    for (const ev of events) {
      if (typeof ev.title === 'string' && ev.title.startsWith('_caltest_')) {
        const del = await authedFetch(baseUrl, token, `/api/v1/events/${ev.id}`,
          { method: 'DELETE' });
        if (del.ok) deleted++;
      }
    }
    cursor = body.has_more ? body.next_cursor : null;
  } while (cursor);
  return deleted;
}

async function main() {
  const title = `_caltest_smoke_${Date.now()}`;
  let step = 'init';
  let exitCode = 1;
  let token = null;
  let page = null;

  const browser = await launchBrowser({ headless: true });
  try {
    const context = await newContext(browser, { dark: false });
    page = await context.newPage();
    wirePageListeners(page);

    // Bearer token for API cleanup (also a fast fail if the server is down).
    step = 'api-login';
    ({ accessToken: token } = await apiLogin(BASE_URL, USER, PASS));

    step = 'form-login';
    await formLogin(page, USER, PASS);

    step = 'goto-calendar';
    await page.goto(new URL('/calendar', BASE_URL).href, { waitUntil: 'networkidle' });

    step = 'open-editor';
    await page.getByRole('button', { name: 'New event' }).click();

    step = 'fill-title';
    await page.getByLabel('Title').fill(title);

    step = 'save';
    await page.getByRole('button', { name: 'Save' }).click();

    step = 'verify-chip';
    // Chip carries title attr == exact title; getByTitle avoids the timed-event
    // time-prefix problem. Wait for the refetch to render it.
    await page.getByTitle(title).first().waitFor({ state: 'visible', timeout: 10000 });

    step = 'open-chip';
    await page.getByTitle(title).first().click();

    step = 'delete';
    await page.getByRole('button', { name: 'Delete' }).click();

    step = 'verify-gone';
    await waitGone(page.getByTitle(title));

    process.stdout.write('SMOKE PASS\n');
    exitCode = 0;
  } catch (err) {
    process.stderr.write(`smoke error at ${step}: ${err.message}\n`);
    if (page) {
      try {
        await screenshot(page, DIR, 'l', 'smoke-fail');
      } catch { /* ignore screenshot failure */ }
    }
    process.stdout.write(`SMOKE FAIL ${step}\n`);
    exitCode = 1;
  } finally {
    // Always attempt API cleanup so re-runs start clean, even on failure.
    if (token) {
      try {
        const n = await cleanupCaltest(BASE_URL, token);
        process.stdout.write(`smoke cleanup: deleted ${n} _caltest_ event(s)\n`);
      } catch (e) {
        process.stderr.write(`smoke cleanup failed: ${e.message}\n`);
      }
    }
    try { await browser.close(); } catch { /* ignore */ }
  }
  process.exit(exitCode);
}

main().catch((err) => {
  process.stderr.write(`smoke: fatal ${err.stack || err.message}\n`);
  process.exit(1);
});
