Forge Hub (Forge v2) · Stage 1 Brief · Status: approved (GO, D-01) · Updated 2026-12-07 · Owner: Michael

# 1 · Brief

Sources: Michael's picks on 2026-12-07 (six scoping defaults), and a read of the code at main 822b10b (see code-fit.md). Anything else is marked [ASSUMED].

## Goal and success metric
Goal: Forge is where Michael captures and finds his ideas, information and automation output.

Success metric (D-08): by 2027-01-31, a phone share reaches the inbox in two taps, and the automation report shows up in Forge daily with no manual step for 14 days running.

## Scope in / scope out

"Phase 1" and "Phase 2" below are the two steps Michael picked for automations (collect first, run later).

| Area | In (Phase 1) | Out (later or never) |
|---|---|---|
| What is kept | Ideas, project notes, bookmarks, how-tos and configs, automation output | Receipts, journal, trading notes (not picked) |
| Capture | Phone share into a Forge inbox; web capture box second | Email-in, browser extension |
| Organize | Tags, note-to-project links, inbox triage (file, tag, archive) | Folders, note-to-note backlinks graph [ASSUMED out, Q-09] |
| Find | Existing search, plus filter by tag and kind | Semantic or AI search |
| Imports | None | Keep, Obsidian, Notion |
| Automations | Forge pulls automation output (Markdown files in `outputs/` on main of mikeyb20/automation) on a schedule; which kinds and how far back is Q-11 | Phase 2: Forge runs small jobs on homebox (Q-05) |
| Privacy | Everything private to Michael | Sharing items with members (later) |
| Claude access | Scoped API token, used only from homebox | Assistant PRs 26-29, bot accounts (they reuse the token work later) |
| Hosting | homebox, tailnet only | Any cloud or public endpoint |

## Constraints
- Hosting in-house on homebox, tailnet only. No Cloudflare, Funnel or cloud hosting.
- Forge must not depend on arc_os.
- Tests run in the Claude cloud or on homebox, not GitHub Actions.
- Michael pastes commands on his boxes himself. Ask before changing the live DB or restarting services.
- Clean codebase: extend what exists; no parallel systems (D-02 to D-05 below).
- Repo rules in CLAUDE.md apply: parameterized SQL, SvcResult errors, cursor pagination on every list, auth on every mutating endpoint, WS state has a REST fallback.
- [ASSUMED, relayed from the brand theme thread on 2026-12-07, not yet confirmed by Michael] New hub screens use theme tokens only (packages/forge-sdk/src/design/tokens.ts), no hard-coded colours. Themes are only ever added, never deleted or replaced. Navigation leaves room for an About page (Settings on web, More on phone) that the brand work adds. See Q-10.
- Time and money: not stated.

## Risks

| ID | Risk | Mitigation |
|---|---|---|
| R-01 | A second tag system grows next to project_tags | One tag table for notes and projects; migrate project_tags in the same milestone (D-03) |
| R-02 | Inbox, bookmarks and reports become three tables with three sets of CRUD, search and screens | Keep them in the notes table with a kind and a state (D-02) |
| R-03 | A scoped token gets the full member API, because RequestContext carries no scopes today | Add scopes to the request context and a per-route scope check; tokens rejected on query-string and WebSocket auth (D-04) |
| R-04 | Private notes leak through the public project endpoints once notes link to projects | Notes never joined in public queries; a test asserts it |
| R-05 | Secrets end up in "configs" notes in plain text in the DB and backups | Q-08; default is no secrets in Forge |
| R-06 | GitHub pull re-imports or misses reports after a restart (cache is in memory, no ETag) | Store last-seen commit or file SHA in the DB; import is idempotent |
| R-07 | Phase 2 job runner blocks the single scheduler worker that also fires reminders | Phase 2 is its own spec stage with a scheduler refactor first (Q-05) |
| R-08 | Share-to-Forge of text and links needs a new APK and may need a text/* intent filter | Device check on the A54 is part of that milestone's done-when |

## Rough effort
[ASSUMED] About 10 milestones, one to two runs each, so 10 to 15 Opus runs for Phase 1. Draft order, to be fixed in Stage 4:

| # | Slice |
|---|---|
| 1 | API tokens with scopes (server, settings UI to create and revoke) |
| 2 | Notes gain kind, state (inbox, filed, archived), url and source; SDK types |
| 3 | One tag system for notes and projects; project_tags migrated |
| 4 | Web: inbox view, triage, tag and kind filters; quick-notes widget captures to inbox |
| 5 | Phone: share text and links into the inbox; inbox screen |
| 6 | Note-to-project links, shown on both sides |
| 7 | Automation pull from GitHub into kind = report, with a notification |
| 8 | Claude access: token use documented, small read and capture client on homebox |
| 9 | Search: tag and kind filters, cursor pagination |
| 10 | Debt touched on the way (logActivity out of the controller, remaining throws) |

## Definition of done for v1 (Phase 1)
[ASSUMED, to confirm with the Product stage]
- From the phone, sharing a link or text lands in the Forge inbox.
- Every item can be tagged, linked to a project, filed or archived, on web and phone.
- Search finds any item and can filter by tag and kind.
- New automation output appears in Forge with no manual step, and raises one notification.
- Claude on homebox can read items and add to the inbox with a token that can do nothing else.
- All server and JS test suites pass in the cloud; nothing private is reachable from the public endpoints.

## Decision
GO, 2026-12-07 (D-01). Phase 2 job runner scope is still under discussion (Q-05, Q-12 to Q-18) and does not block Phase 1.

## Exit checklist
- [x] Michael confirms scope table (defaults accepted)
- [x] Q-01, Q-02, Q-04, Q-05, Q-06 answered, except Q-05 which is under discussion (Q-03 answered; Q-07 to Q-11 can wait for Stage 2)
- [x] D-01 recorded
