Forge Hub (Forge v2) · Code fit (input to Stages 1 and 3) · Status: draft · Updated 2026-12-07 · Owner: Michael

# Code fit: build on, refactor, or new

Read from the repo at main 822b10b on 2026-12-07. Nothing was built or run. Paths are under server/src unless they start with frontend/, mobile/ or docs/.

| Capability | What exists today | Verdict | Why |
|---|---|---|---|
| Notes | `notes` table: id, owner_id, title, body_md, timestamps (db/migrations/009_notes.sql); full-text index (014_notes_search.sql); CRUD at /api/v1/notes (core/AppContext.cpp:699-703); cursor pagination (services/NoteService.cpp:98-147); owner-only; 100 KB body cap (NoteService.h:32); web page, three phone screens, SDK types | Build on | Clean and typed. Missing: tags, kind, state, url, project link |
| Quick-notes widget | Writes to the same notes table (frontend QuickNotesWidget.tsx:27,50) | Build on | Already a capture box; point it at the inbox |
| Projects | `projects` with area, status, sort_order (001, 016); `project_tags`; GitHub README and stats; web and read-only phone screens | Build on | No link to notes. Projects default to public (001:143), see trap 4 |
| Reminders | `events`, `event_reminders`, util/Recurrence; fired by scheduler job `event_reminder` (AppContext.cpp:147) | Build on, later | Reminders attach only to events. "Remind me about this note" is not in Phase 1 scope |
| Scheduler | One-shot queue `scheduled_jobs` (011); handlers registered in code only (services/SchedulerService.h:41); retry with backoff; one worker thread, 30 s tick | Build on for the GitHub pull. Refactor before Phase 2 jobs | No job definitions, no cron, no run history or captured output. A long job blocks reminders |
| Search | /api/v1/search over projects, files, users, messages, notes (services/SearchService.cpp:18-162) | Build on | New kinds inside `notes` need no new search code. No tag filter, no cursor pagination (breaks the repo rule) |
| Auth | JWT access plus rotating refresh sessions (auth/AuthService.cpp); middleware sets userId and userRole (auth/AuthMiddleware.cpp:11-41); `?token=` fallback (:17) | New table, extend middleware | No API token code exists. Request context has no scopes |
| Rate limiting | Token bucket keyed by IP, auth routes only (core/Middleware.cpp:271-280) | Build on | `allow(key)` takes any string, so per-token keys fit |
| GitHub | README and repo stats only (services/GitHubService.cpp:104,168); PAT from config `github_api_token`; in-memory cache; test seam `HttpGetFn` | Build on | Add a contents call. No ETag support, so last-seen state goes in the DB |
| Notifications | `NotificationService::create` and worker-safe `createScheduled` (NotificationService.h:30-38); per-type opt-out | Build on | One call with a new type |
| Tags | `project_tags` only; older generic tag tables were dropped in 018 | New, plus migrate project_tags | See trap 1 |
| Inbox, bookmarks, reports | Not found | New, as columns on notes | See trap 2 |
| Phone share | expo-share-intent 5.1.1, Android filters image/* and */* (mobile/app.json:54-58); text and URL shares are dropped today (mobile ShareIntentGate.tsx:23-25) | Build on | Plumbing exists; needs a text and URL branch and a new APK |
| Sharing with members | `folder_permissions` and `share_links`, files only | New, later | Out of Phase 1 |
| Activity log | `logActivity` lives on ActivityController and is called from services (api/ActivityController.h:22) | Small refactor, then build on | Notes log no activity today; controller-owned helper called from services and worker threads |
| Migrations | One numbered .sql per migration, auto-scanned; latest 019; tests exist | Build on | Next is 020 |
| Spec docs | No docs/spec/. Older docs/roadmap-track-4-superapp.md uses chunks | New | This folder |

## Automation repo output (read 2026-12-07, mikeyb20/automation main 6485e99)

| Fact | Value |
|---|---|
| Where | `outputs/` on branch `main`, flat folder, committed and pushed by each cloud Routine run |
| Naming | `{kind}-{YYYY-MM-DD}.md`; monthly ones use `{kind}-{YYYY-MM}.md` |
| Format | Markdown, first line is an H1 title, then `##` sections |
| Recurring kinds (file count) | brief (145), dispatch (105), inbox-triage (105), weekend-brief (57), inbox-triage-shadow (49, last 2026-10-24), calendar-audit (27), calendar-recap (25) |
| Other files | 4 `brief-*.html` copies, 2 monthly ai-usage-audit, 4 one-offs |
| Total | 519 files |
| Size | median 5,254 bytes, largest 29,838 bytes, so all fit under the 100 KB note cap |
| State | `state/*.json` holds the Routines' own state; not output, not imported |

Fit: a file maps to one note with kind = report, source = `automation:{kind}`, title from the H1, date from the file name. The file path plus its git blob SHA is a natural idempotency key (trap 6). The Forge `github_api_token` must be able to read this private repo.

## Design traps
1. Two tag systems. `project_tags` is also read directly by api/UserController.cpp:529,592 for the public showcase. Note tags as a separate table would be a second system.
2. Separate tables for inbox, bookmarks and reports would each need CRUD, a search function, SDK types, a web page and a phone screen. Columns on `notes` get all of that for free. The 100 KB cap and the created_at ordering need a check for long reports.
3. Token scopes have no carrier. Without a scopes field and per-route checks, any token is a full member login. Query-string and WebSocket auth must refuse API tokens, since URLs get logged.
4. Showcase leak. Projects are public by default and served at /api/v1/public/users/:username/projects (AppContext.cpp:749). Notes linked to a project must never appear there.
5. The scheduler is a queue, not a job runner. Phase 2 needs job definitions, run history with output, timeouts, and long runs kept off the reminder worker. services/VisualTrackService.cpp:326-362 already has a hardened process-spawn wrapper; lift it to util/ instead of writing a second one.
6. GitHub polling has no conditional GET and only an in-memory cache.

## Debt that touches this work
- ProjectService, MediaService and ImageService still throw (2 each) instead of returning SvcResult.
- Search has no cursor pagination.
- All routes are wired in one 861-line AppContext.cpp.
- Public project queries are duplicated in UserController instead of going through ProjectService.

## Not checked
- Frontend and phone note screens were located but not read in full.
- Whether text shares already reach the app under the */* filter (needs the A54).
- Assistant PRs 26-29 were not reviewed.
