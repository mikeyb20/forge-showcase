# 2026-12-08: Assistant answered nothing after the launch deploy

Severity: medium (one feature down for every user). Duration: deploy at 14:25 Toronto, fix merged 15:07 (42 minutes), live at the next deploy.

## What happened
The Phase 6 launch (035ea75) shipped ten new Assistant skills (PR 86), taking it from 14 to 24 skills. Every Assistant question then came back "Claude rejected the request". Claude's API returned 400 "The compiled grammar is too large".

## Why
- The Assistant asks Claude for structured output: a strict JSON schema with one `anyOf` branch per skill. The API compiles that schema into a grammar with a size cap. 14 branches fit; 24 did not.
- Server tests use a fake LLM client, so no test sent the real schema to the real API. The limit is not documented as a number, so nothing in review flagged it.
- Request size grew with every skill by design: every request carried every skill.

## How it was found
Michael, using the Assistant right after the launch deploy.

## Fix
1. PR 107 (same afternoon): Claude gets a flat pick schema (`skill` as an enum of names, `args_json` as a string) plus one short argument line per skill; Forge validates the arguments against each skill's full schema itself.
2. PR 113 (next day): skill groups with a router call, so each request carries only one group's skills ([ADR 0004](../adr/0004-assistant-skill-routing.md), D-94). A prompt-size guard and an 89-request accuracy eval followed (fix list 24).

## What changed
- Rule D-94: new skills add context only through a group; adding skills never grows every request.
- `fixes/attempts.md` A-01.

## Still open
No automated check sends the real schema to the real API before a deploy; the eval runs on demand.
