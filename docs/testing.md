# How Forge is tested

What each test layer is for, how to tell whether the tests cover enough (and not too much),
and the hands-on harnesses for web and phone. Commands for building and the merge gate are in
[`BUILD.md`](BUILD.md); test counts and coverage numbers are in [`STATUS.md`](STATUS.md).
Companion docs: [`manual_testing.md`](manual_testing.md) (REST and WebSocket curl recipes),
[`mobile/testing.md`](mobile/testing.md) (emulator and device runbook).

## The layers and what each one owns

A rule is tested once, at the lowest layer that can see it. A higher layer only checks that the
pieces are wired together.

| Layer | Where | Owns | Runs in |
|---|---|---|---|
| Server (Catch2) | `server/tests/`, one `test_<area>.cpp` per service or controller | Every rule the server enforces: auth and roles, SQL, validation, quotas, paths, byte ranges, WebSocket messages, migrations. Most cases hit a real Postgres and many go through real HTTP on a test server. | `scripts/ci.sh` (`forge-tests`) |
| SDK (Vitest) | `packages/forge-sdk/src/**/*.test.ts` | Client logic shared by web and phone: API wrappers, WebSocket validators, the calculator and graph engines, formatting. | `npm test` |
| SDK React (Vitest) | `packages/forge-sdk-react/src/*.test.ts*` | Shared hooks and providers: auth, socket state, REST fallback. | `npm test` |
| Web (Vitest + Testing Library) | `frontend/src/**/*.test.ts*` | What a page shows and does with a given API answer: rendering, forms, menus, error and empty states. The API is mocked. | `npm test` |
| Phone (Vitest) | `mobile/src/state/**/*.test.ts` and other plain-TS tests | Phone logic kept out of screens: list state, offline queue, sync, settings. | `npm test` |
| Browser smoke | `e2e/smoke/core.mjs` via `scripts/e2e-smoke.sh` | One real login and a walk through the main pages against a real server, plus a sanitizer check of the server log. | `scripts/ci.sh --e2e` |
| End-to-end (pytest) | `tests/e2e/` | Multi-user journeys over HTTP (sign-up, sharing, file life cycle). | by hand, server running |
| Security sweep | `tests/security/route_sweep.py`, fuzz targets | Every route with no token, a member token and a media token; malformed input. | by hand, see its README |
| Hand checks | [`testing/ac-manual.md`](testing/ac-manual.md), the release record in [`spec/05-release.md`](spec/05-release.md) | Things only a person can judge: real phone, real Tailscale, look and feel. | before a release |

**Deliberately not tested by code:**

- Phone screens (`mobile/src/screens`, `mobile/src/components`). React Native screens need a
  device or a heavy renderer, so screen code stays thin and the logic lives in `mobile/src/state`,
  which is tested (93% of its lines). Screens are checked by hand on the A54 and in the Expo web
  harness. This is why the phone workspace shows about 21% line coverage overall.
- Third-party services (Anthropic, GitHub, Bank of Canada, weather). Tests use local fakes that
  answer slowly, wrongly or not at all; the real services are checked once after a deploy.
- The systemd sandbox and host scripts (`scripts/hosting/`). They are checked on homebox with
  their own `check` mode, since the cloud has no systemd.

## How we know it is enough

Three measures, each answering a different question.

**1. Does every requirement have a test? Traceability.** Every acceptance criterion in
`docs/spec/` (AC-01 to AC-282) should be named in a test title or a test file, or be listed as
a hand check. `scripts/ac-trace.py` checks this and writes
[`testing/ac-trace.md`](testing/ac-trace.md):

```bash
python3 scripts/ac-trace.py            # counts only
python3 scripts/ac-trace.py --write    # also rewrite docs/testing/ac-trace.md
```

On 2026-12-14: 282 ACs, 274 named by a test, 7 hand checks, 1 retired (AC-132, by D-79), 0
untraced. A new AC with no test shows as `untraced`; fix that by naming the AC in a test title
(`describe('... (AC-123)')`) or by adding a row to `ac-manual.md` with the reason.

**2. Does the code run under test? Coverage.** `scripts/coverage.sh` builds an instrumented
server in `server/build-cov`, runs `forge-tests` and every Vitest workspace with coverage, and
prints one line per suite. It is slow (about 20 minutes, mostly the build), so it is not part
of the merge gate. Read it by folder, not by the total: a low number in a folder that holds
rules is a gap, a low number in screen code is expected. The numbers and the weakest files are
in [`STATUS.md`](STATUS.md#coverage).

**3. Does a bug that got through get a test? Escapes.** Every bug found after merge (by
Michael, a pre-test pass, or an audit) gets a failing test first, then the fix, in the same PR.
If the first fix did not hold, add a row to [`fixes/attempts.md`](fixes/attempts.md). A run of
escapes in one area is the signal that the area needs more tests, which coverage alone will not
show.

## How we know it is not too much

- **Same rule at several layers.** A rule should be asserted where it is enforced. The trace
  shows 105 ACs named in two or more layers (68 in two, 37 in three). Most are a server rule plus
  a web or phone screen showing its result, which is wiring, not repetition. Repetition is when
  two layers check the same branch with the same inputs: keep the lower one.
- **Slow tests.** The whole server suite takes about 2 minutes even in the instrumented build;
  the slowest cases (3 to 6 s) prove that a slow upstream never blocks the event loop, which is
  the point of those tests. JavaScript runs in under 2 minutes across all four workspaces; the
  slowest files are the calculator panels (4 to 5 s). Revisit a test when it passes 10 s or
  when a whole suite passes 5 minutes.
- **Tests that never fail.** A test that has not failed in months and checks the same thing as
  a neighbour is a candidate to merge into it. Do this only in files a change already touches
  (the debt rule in `CLAUDE.md`).

## Running the tests

```bash
scripts/ci.sh                        # the merge gate: server build + tests, all JS, lint, types, ratchet
scripts/ci.sh --e2e                  # plus the browser smoke
scripts/test.sh server "[todos]"     # one Catch2 tag while fixing
scripts/test.sh web frontend         # one Vitest workspace
scripts/coverage.sh                  # coverage, see above
python3 scripts/ac-trace.py          # traceability, see above
```

Migrations run when `forge-server` starts, not in `forge-tests`, so after a pull that adds a
migration start the server once (`scripts/ci.sh` does this). `forge-tests` shares the dev
`forge` database; each test area uses its own name prefix (`_eventtest_`, `_remtest_` and so
on) and cleans up after itself. Container setup and traps (Postgres `max_connections`, ffmpeg)
are in [`BUILD.md`](BUILD.md).

The `validate-change` skill starts a throwaway server and checks a server change end to end
over real HTTP before the PR is opened.

---

## Dev server

```bash
./scripts/dev.sh          # forge-server :8080 (cwd server/build) + Vite :3000
```

Open **`http://localhost:3000`** — *not* `127.0.0.1` (Vite binds `[::1]`; the loopback
name resolves, the numeric IP may not). `listen_address` defaults to `127.0.0.1`
(`Server.cpp:260`); set `0.0.0.0` only for LAN/phone. Logs go to **stderr and**
`server/build/forge-server.log` (JSON lines — see below). For an isolated second
instance, pass `--config <path>`, `--port <n>`, or `FORGE_CONFIG=<path>` (precedence:
`--config` → `FORGE_CONFIG` → dev default). Seed the dev DB once with **`/db-seed`**
(creates `_seed_admin` / `SeedPassword123!`, `_seed_user1`/`_seed_user2`,
`#_seed_general`); the tester logs in as `_seed_admin` on web and phone.

---

## Observation harness

Three **read-only** channels let Claude watch a human drive without touching their
browser or phone. Scripts live in `scripts/observe/` and `e2e/`.

**Channel 1 — server request log (universal; web + mobile).** Every request is one
JSON line in `server/build/forge-server.log` (`log_file` in `server/config/server.conf`;
`request_id` == the `X-Request-Id` response header for 1:1 correlation).

```bash
scripts/observe/tail-http.sh [--file <path>] [--events-only] [--errors-only] [--user <id>] [--from-start]
# EVT  ! 14:05:01.123 POST 400    8ms /api/v1/events u=12 rid=ab12cd…
# HTTP   14:05:02.001 GET  200     3ms /api/v1/auth/me u=12 rid=…
# ERROR [db] <message>            WARN …
```
`EVT` = `/api/v1/events*`, else `HTTP`; leading `!` = status ≥ 400; `rid=` is the
first 12 chars of `request_id`. Point the `Monitor` tool at this to watch a session live.

**Channel 2 — the tester's own Chrome (web), via CDP attach.** The tester launches:
```bash
google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/forge-observe-profile http://localhost:3000
```
```bash
node e2e/web/observe.mjs [--endpoint http://localhost:9222] [--session n] [--shot-interval 5] [--dark] [--trace]
# WEB console.<level> …    WEB pageerror …    WEB <method> <status> <path> rid=…    SHOT <path>
```
Claude-driven variants (system Chrome, `FORGE_CHROME` default `/usr/bin/google-chrome`):
```bash
node e2e/web/drive.mjs --route /calendar [--shot <label>] [--dark] [--headed]   # login + navigate + shot
node e2e/smoke/calendar.mjs             # headless, exit-coded, _caltest_ data, self-cleaning
```
`e2e/` is **not** an npm workspace — install it on its own: `npm --prefix e2e install`.
Env: `FORGE_BASE` (default `http://localhost:3000`), `FORGE_USER`/`FORGE_PASS`
(default `_seed_admin`/`SeedPassword123!`).

**Channel 3 — the phone (mobile), via adb.** See [Mobile on-device](#mobile-on-device).

### Session protocol (human-in-the-loop)

1. **Announce** one checklist item ("Create a weekly Tue/Thu event with a 10-min reminder").
2. **Tester acts** (browser or phone).
3. **Claude reads the streams** (`tail-http.sh` + `observe.mjs`, or `mobile-observe.sh watch`)
   and matches the `EVT`/`rid=`/screenshot.
4. **Claude confirms** back ("saw `POST /api/v1/events 201 rid=…`, chips on Tue+Thu in `d07` — agree?").
5. **Record** with `session.sh pass|fail` and an evidence path; FAILs become fix-loop items.

```bash
scripts/observe/session.sh start <name>                              # → .design-audit/session-<date>-<name>.md
scripts/observe/session.sh pass|fail|skip <#> "<item>" <surface> "<evidence>"
scripts/observe/session.sh note "<text>"
scripts/observe/session.sh summary
```

**Evidence conventions.** Screenshots go to the **tracked** `.design-audit/`,
auto-incremented: `d##` = dark web, `l##` = light web, `m##` = mobile. Test data uses
prefixes: `_caltest_` (calendar drive), `_seed_` (`/db-seed`), `_valtest_`
(validate-change), `_e2e_` (pytest). Clean `_caltest_%` events at the end of a pass
(reminders cascade).

Two facts verified during the harness smoke (2026-08-23): (1) the web app's theme
comes from the **in-app preference** (`users.theme_pref`), not `prefers-color-scheme`,
so `--dark` only picks the screenshot prefix — switch the theme in Settings for real
dark/light parity shots; (2) the refresh token is an **HttpOnly `refresh_token`
cookie** (`Path=/api/v1/auth`) and the access token lives in memory — there is no
localStorage key to inject, so the browser path must use the real login form
(`formLogin`); `apiLogin` is for REST calls only.

---

---

## Phone on a real device

The A54 plugs into homebox over USB (adb authorized). Wireless pairing also works:

```bash
scripts/observe/mobile-observe.sh pair <ip:port>       # then:
scripts/observe/mobile-observe.sh connect <ip:port>
scripts/observe/mobile-observe.sh logcat [--session n]        # ReactNativeJS + AndroidRuntime
scripts/observe/mobile-observe.sh shot <label>                # → .design-audit/mNN-<label>.png
scripts/observe/mobile-observe.sh watch [--interval 8] [--session n]
scripts/observe/mobile-observe.sh dump                        # uiautomator dump (clip/bounds checks)
scripts/observe/mobile-observe.sh a11y-on | a11y-off | a11y-status   # 300 weight + 1.3× font ↔ 0 / 1.0
```

The server URL lives in the app's storage (`forge.baseUrl`). To point the phone at a test
server, `scripts/observe/mobile-observe.sh reset-app --yes` (wipes the URL and login), onboard
to the test URL, and afterwards reset again and onboard to the live
`https://forge.example.ts.net`.

The installed APK is a release build (no Metro, `console.log` stripped), so a phone JS fix can
only be checked on the device after a new APK is built from the deployed commit
([`hosting-homebox.md`](hosting-homebox.md#phone-app-downloads-homebox)). Log such a fix
as "pending on device" until then.

**Without the phone:** the phone app can be exported for the web with Expo and driven in
Chromium, with native modules stubbed. It catches layout and logic bugs, not native ones. The
recipe is in [`mobile/testing.md`](mobile/testing.md).

## History

The June to August 2026 tab-by-tab sweep (Home, Files, Chat, Music, Notes, Photos, Calendar) and
its regression record are archived in [`archive/`](archive/README.md). The two-machine setup it
describes (a devbox dev box and a "homebox" host) is retired: Forge runs as `forge.service` on
homebox ([`operations.md`](operations.md)).
