Forge Hub (Forge v2) · Stage 0 Intake · Status: approved · Updated 2026-12-07 · Owner: Michael

# 0 · Intake

## One-line pitch
Turn Forge into Michael's private hub: one place to capture, organize and find ideas, project notes, bookmarks, how-tos, configs and automation output.

## Problem / who has it
Michael. Forge has private notes, projects, reminders and a scheduler, but no inbox, no tags, no links between notes and projects, and no way for other tools (automations, Claude) to post in or read.

## Why now
Forge is live as a service on homebox (tailnet only) with backups, so it is safe to start keeping real information in it.

## Size
L

## Kill criteria
[ASSUMED] Drop or park if, four weeks after Phase 1 ships, Michael is not capturing into Forge at least weekly. See Q-06.

## Lane and what it displaces
Build lane. Displaces: assistant PRs 26-29 review and bot accounts stay behind this, except scoped tokens, which this spec absorbs (they were step 9 of the Dec 5 additions plan).

## Exit
Michael said spec it (2026-12-07, project chat and thread).

## Later phases (added 2026-12-07, D-10)

Asked for by Michael on 2026-12-07 (project chat, 21:05 Toronto). Each phase gets its own Brief and gate before any build. Nothing below is approved scope yet.

| Phase | One-line pitch | Builds on | Status |
|---|---|---|---|
| 1 | Hub: briefs, inbox, tags, tokens | Notes, scheduler, GitHub service | Building (M-01 merged) |
| 2 | Forge runs small jobs on homebox | Scheduler (needs refactor), D-15 | Intake; Q-14 open |
| 3 | Claude in Forge: an assistant backed by the Claude API that can read and act on the hub | Assistant PRs 26 to 29 (skill registry, `/api/v1/assistant`, web panel, phone screen), M-10 scopes | Intake; Q-26 to Q-30 |
| 4 | More from the automation repo, beyond the briefs | M-01 import, Reports | Intake; Q-31 |
| 5 | More dashboard widgets, free only | Existing widget system (9 types today) | Intake; Q-32 |
| 6 | Next version: 21 site comments from Michael (brand art without words, chat look, readable briefs, fonts, My day column, editable to-dos, GitHub project import, graphing calculator, assistant usage) | Everything on main at d9fd57d | Spec drafted in `phase-6-next-version.md`; Q-34 to Q-50 |
| 7 | Calendar: link `mikeyb20/family-calendar`, keep calendars in sync, import shared Google calendars; photo backup and video hosting | Events (owner-scoped), Phase 6 | Intake only (D-49) |

### Phase 3 notes (Claude in Forge)
- What exists: PRs 26 to 29 (open) add a local assistant. Every turn the model picks one skill from a registry; Forge validates the arguments and runs the skill as the signed-in user; risky skills need a Confirm tap (`docs/assistant.md` on branch `feat/assistant-skills`). The model sits behind `LlmClient`, which speaks an OpenAI-style API to a local llama.cpp server.
- Fit: build on. Add the Claude API as a second model behind the same skill registry. No second assistant, no second set of skills. The local model stays as the offline path, so Forge still works with the internet down and does not depend on arc_os.
- How it connects: the Forge server calls the Claude API outbound over HTTPS. Nothing is hosted in the cloud and nothing reaches into the tailnet. Forge is C++, which has no official Anthropic SDK, so it calls the Messages API over HTTPS through the existing `HttpClient`, with tool use mapped to the skill registry.
- Cost reference, Claude API list prices in USD per million tokens (Anthropic pricing page, read 2026-12-07): Claude Opus 5.5 `claude-opus-5-5` $4 in / $20 out; Claude Sonnet 5.5 `claude-sonnet-5-5` $2 / $10; Claude Haiku 5.5 `claude-haiku-5-5` $0.10 / $0.50 for prompts up to 100,000 tokens.
- New risk: with Claude on, the question and whatever hub text the skill reads leave the house and go to Anthropic. This is the first Forge feature that sends private content out (Q-28).

### Phase 4 notes (more automation)
The automation repo today (read 2026-12-07) also holds: other reports in `outputs/` (dispatch, calendar-audit, calendar-recap, inbox-triage), and state files the Routines commit, including a to-do list, project notes and focus list, a nightly project snapshot, and a daily habits pick. The repo stays the only writer; Forge would read.

### Phase 5 notes (widgets)
Widget types today: weather, rss_feed, calendar, system_stats, recent_activity, storage_usage, now_playing, quick_notes, clock (`server/src/services/DashboardService.cpp:9-10`). "Free" is read as: no paid plan and no API key that costs money.
