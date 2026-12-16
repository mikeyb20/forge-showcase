Forge Hub (Forge v2) · Stage 4 Build plan · Status: approved (D-28); M-01 to M-13 merged, released 2026-12-08 (05-release.md) · Updated 2026-12-08 · Owner: Michael

# 4 · Build plan

Phase 1. Thirteen milestones, each a vertical slice sized for one autonomous Opus run, each its own pull request from `main`. Sizes are estimates: S about 30 minutes, M about 60, L may need a second run. M-01 is the smallest thing that runs end to end: a brief written by a Routine shows up in Forge.

## Rules for every run

Every run prompt below assumes these. The agent reads this section first.

1. Read `CLAUDE.md`, `.claude/skills/http-server-platform/SKILL.md`, `.claude/skills/implement-chunk/SKILL.md`, then `docs/spec/02-product.md`, `docs/spec/03-technical.md` and `docs/spec/decisions.md`. The spec wins over older docs. Decisions D-22 to D-26 override the earlier text they name.
2. Build only the listed AC IDs. If something needed is not in the spec, stop and ask; do not invent requirements.
3. Extend what exists. Before adding a function, type, table or helper, search for one to reuse. No second system for tags, tokens, notes, Markdown rendering or process spawning.
4. Server: parameterized SQL only, `SvcResult<T>` with `ServiceError` factories, `mapServiceError()` in controllers, cursor pagination on every list, auth on every mutating route. No new `throw`.
5. Web and phone: theme tokens from `packages/forge-sdk/src/design/tokens.ts` only, no hard-coded colours. Never delete or replace a theme.
6. No new WebSocket messages (D-19). No new dependencies unless the prompt names one.
7. Tests: add tests for every AC in scope. Run the server suite (`cd server/build && make -j$(nproc) && ./forge-tests`) and `npm test` in each JS workspace you touched. Run in the Claude cloud, never GitHub Actions. Update the baselines in `CLAUDE.md`.
8. Migrations: one numbered file per change, starting at 020, forward-only, safe on the live database. Add a case to `server/tests/test_migrations.cpp`.
9. Do not touch: the live server, `/etc/forge`, anything on homebox, `mobile/app.json` unless the prompt says so, the assistant PRs 26 to 29, `web_project`, `arc_os`.
10. Finish with one pull request against `main` that lists the AC IDs covered, what was run and its result, and anything not done. Update `docs/api_reference.md` for any API change. Since 2026-12-08 (D-56) the thread merges its own pull request, by squash, once every line of "Merge checks" in `phase-6-next-version.md` passes; it never deploys.

## Milestones

| M-ID | Deliverable | Covers F / AC | Done when | Depends on | Size |
|---|---|---|---|---|---|
| M-01 | Briefs import: a brief in `outputs/` becomes a report note, at set check times and on demand, with one notification | F-10, F-11: AC-41 to AC-50, AC-59 (server side); migration 020 | Import tests with a fake GitHub pass; migration test passes; server suite green; with config set, a brief shows in today's Notes page | none | L |
| M-02 | Report reader on web and phone, Reports list, Today's brief card, Check now button | F-16: AC-53 to AC-58; AC-59 (button); AC-52 | Web and phone tests pass; screenshot of a brief in the reader in each theme | M-01 | M |
| M-03 | Note kinds, states, link field and project link in the API and SDK | F-01, F-02, F-04 server: AC-01 to AC-09, AC-15, AC-18 | Server and SDK tests pass | M-01 | M |
| M-04 | Web: Inbox view with capture box and triage; Notes list with kind, state and project filters; quick-notes widget captures to the inbox | F-02, F-06, F-12 web: AC-06, AC-07, AC-08, AC-25, AC-26, AC-51 | Frontend tests pass; e2e smoke: capture, triage, find | M-03 | M |
| M-05 | Phone: Inbox screen under Apps with a Home shortcut and count; note screens gain kind, link, state, project | F-02, F-12 phone: AC-06, AC-07, AC-51 | Mobile tests pass | M-03 | M |
| M-06 | Phone: share text and links into the inbox | F-05: AC-19 to AC-24 | Mobile tests pass; A54 check of AC-24 handed to Michael with a release APK | M-05 | M |
| M-07 | One tag system on the server: tags, note tags, project tags migrated | F-03 server: AC-10 (API), AC-12, AC-13, AC-14 | Migration test proves project tags kept; public project responses unchanged; server and SDK tests pass | M-03 | L |
| M-08 | Tags in the web and phone UI, and tag filters | F-03 UI: AC-10, AC-11 | Frontend and mobile tests pass | M-07, M-04, M-05 | M |
| M-09 | Note to project links in the UI, both sides, and the public leak test | F-04: AC-15, AC-16, AC-17 | Leak test passes; frontend and mobile tests pass | M-04, M-05 | S |
| M-10 | API tokens with scopes on the server | F-08, F-09 server: AC-31 to AC-34, AC-36 to AC-39 | Auth tests pass, including query-string and WebSocket refusal | M-03 | L |
| M-11 | Tokens in web Settings; "Use Forge from Claude on homebox" doc page | F-08, F-09: AC-30, AC-35, AC-40 | Frontend tests pass; doc check block ends with a "works if" line | M-10 | S |
| M-12 | Search: note filters and cursor pagination, on server, SDK, web and phone | F-07: AC-27 to AC-29 | Server, SDK, frontend and mobile tests pass | M-07 | M |
| M-13 | Wrap-up: docs, baselines, debt logged, full suites and e2e on the final tree | Definition of done in 01-brief.md | All suites green on main; `docs/overview.md` and `docs/api_reference.md` current | all | S |

Order: M-01, M-02 first (Michael's first ask, D-12). Then M-03. After M-03, M-04, M-05, M-07 and M-10 do not depend on each other, but run them one at a time to avoid conflicts in `AppContext.cpp` and the SDK.

Deploys are Michael's, by paste block: after M-02 (briefs readable in Forge), after M-06 (with the APK), and after M-13.

## Run prompts

### M-01
```
Goal: Forge imports Michael's briefs from GitHub. Each new file in outputs/ of the configured repo becomes one note of kind "report", filed, owned by the configured admin user. Checks run at configured clock times and on demand. One notification per check that found something new.

Read first: "Rules for every run" in docs/spec/04-build-plan.md, then 03-technical.md sections "Data model" (020 only), "Interfaces > Automation import", NF-04 to NF-07, and decisions D-18, D-21, D-22, D-24, D-25, D-26.

In scope:
- server/src/db/migrations/020_note_kinds.sql: all columns and indexes listed for 020. Existing rows become kind note, state filed.
- NoteService: noteToJson returns the new fields; add an internal upsert by (owner_id, external_key) for the importer. Do not add the public kind/state API yet (that is M-03).
- GitHubService: list a repo tree (Git Trees API, recursive) and fetch one file raw. Reuse HttpGetFn so tests can fake GitHub. SvcResult errors as the existing methods.
- New AutomationImportService in server/src/services: file name match {kind}-{YYYY-MM-DD}.md for enabled kinds, backfill window, skip when external_rev equals the blob SHA, update on change, skip and log files over the body cap, 20 second work budget per run then continue in a follow-up run.
- Scheduler job "automation_import": queue the next run first (pattern in BackupAlertService.cpp), at the next time in automation_check_times in automation_timezone, computed in Postgres so daylight saving is right. Carry the last tree SHA in the payload.
- POST /api/v1/admin/automation/check (auth + admin): run one check now, return counts.
- NotificationService::createScheduled, type "automation_report", once per check with new reports. Honour the per-type opt-out.
- Config keys from 03-technical.md, added to server/config/server.conf and deploy/homebox/server.conf (repo empty by default = import off). Add a "Briefs import" section to docs/hosting-homebox.md with a paste block that sets the keys and ends with a "works if" line.
- packages/forge-sdk Note type: add the new read fields.

AC: AC-41 to AC-50, AC-59 (endpoint only).
Done when: new Catch2 tests cover each AC with a fake GitHub (new file, no change, changed file, restart between runs, GitHub down, bad token, oversize file, backfill window, time budget, next-run time across a DST change); test_migrations covers 020; full server suite and SDK tests pass; baselines updated.
Do not touch: frontend/, mobile/, tags, tokens, the search code, the process-spawn code in VisualTrackService.
```

### M-02
```
Goal: Michael reads his brief in Forge. A report opens in a reading view on web and phone; there is a Reports list, a "Today's brief" card on Home, and a Check now button for the admin.

Read first: "Rules for every run", 02-product.md F-16 and F-11, decision D-23.

In scope:
- Web: a ReportReader view that reuses react-markdown + rehype-sanitize the way frontend/src/components/projects/ReadmeViewer.tsx does (extract a shared Markdown component if needed; do not add a second renderer). Reading layout: title, report date, section headings, comfortable line width, external links open in a new tab, previous and next. Read-only for notes with source starting "automation:".
- Web: Reports list (notes with kind report, newest first by created_at) reachable from the nav entry for Notes; "Today's brief" dashboard card; Check now button (admin only) calling the M-01 endpoint and showing the result.
- Phone: the same reader with react-native-markdown-display (already a dependency), Reports list under the existing note screens, "Today's brief" card on HomeScreen. The automation_report notification opens the report.
- SDK: api call for the check endpoint; list params for kind (server filter by kind is needed: add the kind query param to GET /api/v1/notes, parameterized, with tests).

- From M-01 (D-32, D-33): show `automation_import_status` (last check time, result or error) beside Check now and on the Today's brief card; route the notification target `/notes?kind=report` on web and phone; add the phone notification-settings label for `automation_report`.

AC: AC-52 to AC-58, AC-59 (button), AC-55.
Done when: frontend and mobile tests cover the reader (sanitizing, read-only, previous/next), the card's empty state, and the admin-only button; screenshots of the web reader in each theme and at phone width are attached to the PR.
Do not touch: inbox, tags, tokens, mobile/app.json, the brief_html.py output in the automation repo.
```

### M-03
```
Goal: the notes API understands kinds, states, links and a project link.

Read first: "Rules for every run", 02-product.md F-01, F-02, F-04, 03-technical.md "Interfaces" rows for /notes.

In scope:
- NoteService and NoteController: accept and validate kind, state, url, project_id on create and update; bookmark needs an http or https url (max 2,048 chars); project must belong to the caller; unknown kind or state is a bad request.
- GET /api/v1/notes filters: state, kind, project_id, include_archived (default hides archived). Keep the created_at,id cursor. GET /api/v1/notes/inbox/count.
- Creating a note with no state keeps today's behaviour (filed) for existing clients; capture paths pass state inbox explicitly.
- SDK: types, api params, tests.

AC: AC-01 to AC-09, AC-15 (API), AC-18.
Done when: Catch2 tests per AC including another user's note returning not found for every verb; SDK tests pass.
Do not touch: frontend/, mobile/, tags (M-07), tokens (M-10).
```

### M-04
```
Goal: web Inbox and filtered Notes list.

Read first: "Rules for every run", 02-product.md flows B, C, D and "UI/UX notes".

In scope: frontend/src/pages/NotesPage.tsx becomes the one notes list with kind, state and project filters and an Inbox view (capture box that saves on Enter with state inbox, per-item kind, project, File, Archive, live count). QuickNotesWidget creates inbox notes. Note editor gains kind, link, project. One nav entry; no second notes page.

AC: AC-06, AC-07, AC-08, AC-25, AC-26, AC-51.
Done when: frontend tests cover each AC; e2e smoke added: capture on web, file it, find it by kind filter.
Do not touch: server code except bug fixes found by these tests (list them in the PR), mobile/, tags UI (M-08).
```

### M-05
```
Goal: phone Inbox and note fields.

Read first: "Rules for every run", 02-product.md "UI/UX notes", decision D-14 (Inbox under Apps with a Home shortcut and count; no sixth tab).

In scope: new Inbox screen reusing the note list components; NoteDetail and NoteEdit gain kind, link (opens in the browser), state actions File and Archive, project picker; Apps sheet tile and HomeScreen shortcut with the inbox count from /notes/inbox/count, refreshed on focus.

AC: AC-06, AC-07, AC-51 (phone).
Done when: mobile tests cover each AC.
Do not touch: BottomTabs tab count, mobile/app.json, share intent code (M-06), server.
```

### M-06
```
Goal: share text or a link from any Android app into the Forge inbox in two taps.

Read first: "Rules for every run", 02-product.md F-05, mobile/src/components/ShareIntentGate.tsx and ShareTargetScreen.tsx.

In scope: ShareIntentGate branch for shares with no files, routing to a new Capture screen pre-filled with text, or link plus title (bookmark). Save creates an inbox note with source "share". Keep the file share path unchanged. Hold the share through sign-in. Clear message when the server is unreachable. Check the expo-share-intent 5.1.1 types for the text, link and title fields before using them. If text shares do not arrive under the current intent filters, add a text/* filter in mobile/app.json (allowed in this milestone) and say so in the PR.

AC: AC-19 to AC-23 by tests; AC-24 is a device check.
Done when: mobile tests pass; PR includes exact steps for Michael to build a release APK and check AC-24 on the Galaxy A54 from Chrome and one other app.
Do not touch: server, web.
```

### M-07
```
Goal: one tag system for notes and projects on the server.

Read first: "Rules for every run", 03-technical.md "022_tags.sql", risks R-01 and R-09, the project_tags read sites in ProjectService.cpp (57-99, 223-232) and UserController.cpp (529, 592).

In scope: migration 022 (tags, note_tags, project_tags rebuilt on tag_id, data copied, counts verified inside the migration); new TagService used by NoteService and ProjectService; the two public queries in UserController read tags through one shared helper; notes accept tags: string[] on create and update and return them; GET /api/v1/notes tag filter (repeatable, all must match); GET /api/v1/tags with use counts and a cursor. SDK types and api.

AC: AC-10 (API), AC-11 (API), AC-12, AC-13, AC-14.
Done when: test_migrations seeds projects with tags (including two that differ only by case) and proves tags kept and merged as specified; a test compares the public project JSON before and after; server and SDK suites pass. The PR lists any case merges the migration would make, with a query Michael can run on the live database first.
Do not touch: frontend/, mobile/, tokens.
```

### M-08
```
Goal: tags in the UI.

Read first: "Rules for every run", 02-product.md F-03.

In scope: one shared tag input and tag filter per client (web and phone), used by notes and by the existing project tag editing; tag filter in the Notes list and Inbox.

AC: AC-10, AC-11.
Done when: frontend and mobile tests pass; no second tag component left for projects.
Do not touch: server.
```

### M-09
```
Goal: notes and projects show their links, and nothing private leaks.

Read first: "Rules for every run", 02-product.md F-04, risk R-04.

In scope: project detail (web, signed-in owner) and phone project detail list linked notes; note screens show and set the project. Server test: every route under /api/v1/public returns no note title, body, count or note-only tag for a project with linked notes.

AC: AC-15, AC-16, AC-17.
Done when: the leak test passes; frontend and mobile tests pass.
Do not touch: public response shapes.
```

### M-10
```
Goal: API tokens with scopes, refused everywhere unless a route opts in.

Read first: "Rules for every run", 02-product.md F-08 and F-09, 03-technical.md "023_api_tokens.sql", "Interfaces" auth rules, decisions D-04, D-07, D-17, D-20, NF-02, NF-03.

In scope: migration 023; ApiTokenService (create returns the secret once, list, revoke, lookup by hash, last_used_at at most once a minute); RequestContext gains tokenId and tokenScopes; makeAuthMiddleware gains an optional scope: a bearer starting with forge_pat_ is only accepted on routes wired with a scope the token holds; header only; the ?token= fallback and the WebSocket handshake refuse API tokens; failed tries rate limited per client IP with the existing RateLimiter. Wire scopes exactly as the Interfaces table: notes:read on GET /notes, /notes/:id, /notes/inbox/count, /tags, /search (type forced to notes); inbox:write on POST /notes (state forced to inbox, source token:{name}, project_id ignored). Token routes /api/v1/tokens are login only. SDK types and api.

AC: AC-31 to AC-34, AC-36 to AC-39.
Done when: Catch2 tests cover each AC, plus a table-driven test that calls every registered route with a full-scope token and expects refusal on all but the opted-in ones; secrets never appear in logs (test greps the log output).
Do not touch: the JWT login flow, frontend/, mobile/.
```

### M-11
```
Goal: Michael can create and revoke tokens, and Claude on homebox can use one.

Read first: "Rules for every run", 02-product.md F-08, F-09.

In scope: web Settings section "API tokens" (list with name, scopes, created, last used; create with scope checkboxes; secret shown once with a copy button; revoke). New doc docs/claude-access.md: how to store the token on homebox outside any repo, curl examples for list, search, read and add-to-inbox against the tailnet URL, and a check block ending with a "works if" line.

AC: AC-30, AC-35, AC-40.
Done when: frontend tests pass; the doc's commands were run against a local server and their output is in the PR.
Do not touch: server auth code, mobile/.
```

### M-12
```
Goal: search finds every kind of note with filters and pages.

Read first: "Rules for every run", 02-product.md F-07, risk R-10.

In scope: SearchService note search gains kind, tag, project and state filters and a cursor (keyset on rank then id) when type is notes; archived hidden unless asked; SDK; web SearchPage and phone SearchScreen filter controls. Other search types keep their current behaviour.

AC: AC-27 to AC-29.
Done when: server test pages through more than two pages with no repeats or gaps; SDK, frontend and mobile tests pass.
Do not touch: search for files, messages, users, projects.
```

### M-13
```
Goal: close Phase 1 cleanly.

Read first: "Rules for every run", 01-brief.md "Definition of done", code-fit.md "Debt that touches this work".

In scope: run every suite and the e2e smoke on main; bring docs/overview.md, docs/api_reference.md and CLAUDE.md baselines up to date; write docs/spec/05-release.md from the skill's Stage 5 headings with each Must AC ticked against the test that proves it; log remaining debt (search pagination for other types, AppContext.cpp size, logActivity in a controller, remaining throws) as items in docs/improvement_plan.md without fixing them.

Done when: all suites green; 05-release.md lists every Must AC with its test.
Do not touch: behaviour. Docs and tests only.
```

## Exit checklist
- [x] M-01 prompt is runnable today (needs only the spec on main)
- [x] Michael approves the plan; M-01 runs in a new thread on Opus (D-28)
