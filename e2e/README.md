# forge-e2e — web observation harness

Read-only observer + Claude-driven drive + a re-runnable Calendar smoke for the
Forge web app. This dir is **not** a root npm workspace (keeps `playwright-core`
out of every install) and uses the **system** Chrome — never `playwright install`.

## Install

```bash
npm --prefix e2e install        # from repo root; writes e2e/package-lock.json
```

`e2e/node_modules` is covered by the root `.gitignore` (`node_modules/`).

## Prerequisites

- `./scripts/dev.sh` running: Vite on `http://localhost:3000` (use **localhost**,
  not 127.0.0.1 — Vite binds `[::1]`), proxying `/api` `/storage` `/ws` to
  `127.0.0.1:8080`.
- Seed creds via `/db-seed` → `_seed_admin` / `SeedPassword123!`.
- System Chrome at `/usr/bin/google-chrome` (override with `FORGE_CHROME`).

Env overrides: `FORGE_BASE` (default `http://localhost:3000`), `FORGE_USER`
(`_seed_admin`), `FORGE_PASS` (`SeedPassword123!`), `FORGE_CHROME`.

## Commands

### `npm --prefix e2e run observe` — read-only, tester drives
`node web/observe.mjs [--endpoint http://localhost:9222] [--session <name>]
[--shot-interval <sec>] [--dir .design-audit] [--dark] [--trace]`

Attaches over CDP to the tester's own Chrome and streams one line per event
(`WEB console.*`, `WEB pageerror`, `WEB requestfailed`, `WEB <m> <status> <path>
rid=<id>`, `WEB nav`). Enter in the terminal = on-demand screenshot; Ctrl-C
stops (does NOT close the tester's browser). The tester launches Chrome with:

```bash
google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/forge-observe-profile http://localhost:3000
```

### `npm --prefix e2e run drive` — Claude-driven forward drive
`node web/drive.mjs [--route /calendar] [--shot <label>] [--dir .design-audit]
[--dark] [--headed] [--user <u>] [--pass <p>]`

Launches Chrome, logs in through the real form, visits `--route`, prints the same
`WEB …` lines, screenshots, exits 0 (exit 1 + one-line error if login/nav fails).
Note: `--dark` sets `colorScheme` and the `d` prefix, but the app's theme comes from
the in-app preference (`users.theme_pref`), so switch it in Settings for true dark/light
parity shots.

### `npm --prefix e2e run smoke:calendar` — exit-coded Calendar smoke
`node smoke/calendar.mjs` — headless. Logs in, creates a `_caltest_smoke_<ts>`
event via the UI, asserts the month-grid chip, opens + deletes it, asserts it is
gone, then API-cleans any `_caltest_%` events. Prints `SMOKE PASS` / `SMOKE FAIL
<step>`; screenshot on failure to `.design-audit/l##-smoke-fail.png`.

### `npm --prefix e2e run smoke:calendar-api` — exit-coded REST smoke
`bash smoke/calendar-api.sh` — pure bash + curl + jq, no browser. Verifies the
events/reminders vertical end-to-end (auth, CRUD + `start_utc` recompute, keyset
pagination, recurring-instance expansion + `truncated`, reminder set/cap/dedupe/
range/clear, delete cascade, `_seed_user1` isolation). One `✓ PASS`/`✗ FAIL` line
per check with a `rid=` (correlate via `tail-http.sh`); uses only the
`_caltest_api_` prefix, trap-cleans it, exit 1 on any FAIL. Env: `FORGE_API`,
`FORGE_USER`, `FORGE_PASS`.

## Correlating with the server log

Every server response carries an `X-Request-Id` header; the harness prints its
first 12 chars as `rid=`. The server-log tailer
`scripts/observe/tail-http.sh [--events-only] [--errors-only] [--user <id>]`
prints matching `rid=` values, so a `WEB POST 201 /api/v1/events rid=ab12…` line
lines up 1:1 with an `EVT … rid=ab12…` line from the tailer.

## Conventions

- Evidence goes to the tracked `.design-audit/` using the existing prefixes:
  `d##` (dark web), `l##` (light web), `m##` (mobile). Numbers auto-increment
  from existing files.
- Test data is titled with the `_caltest_` prefix and cleaned up at the end.
- Login is cookie-based (access token in memory, HttpOnly `refresh_token`
  cookie), so browser flows must drive the real form (`formLogin`); `apiLogin`
  is for REST calls only.

### `node e2e/smoke/core.mjs` — exit-coded core smoke (runs in CI)
Headless. Logs in through the form, visits every main page (fails on page
errors, console errors or any `/api` 5xx), uploads a file through the Files UI,
and sends a chat message through the UI then checks the API stored it. Prints
`SMOKE PASS` / `SMOKE FAIL <step>: <reason>`; screenshot on failure to
`$SMOKE_DIR` (default `.design-audit/`). `.github/workflows/e2e.yml` runs it
against `forge-server` serving the built frontend (`frontend_dist_path`), with
the admin created by `bootstrap_admin_*`, so no Vite or seeding is needed.
