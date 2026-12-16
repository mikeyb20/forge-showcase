# 2026-12-09: Two deploys built from a checkout with a stray edit

Severity: low (no user impact seen). Deploys of 9b7f3a5 (2026-12-09) and adeaa1a (2026-12-10) on homebox.

## What happened
`/opt/forge/REVISION` read `9b7f3a5-dirty`, then `adeaa1a-dirty`: the build checkout `~/forge-main` had an uncommitted change to `package.json`. The edit was reverted once and came back before the next deploy, so the running server was not exactly any commit on main.

## Why
- `deploy.sh` built whatever was in the checkout and only marked the revision `-dirty`; it did not stop.
- The same checkout was used for other jobs (an npm install for the phone build), which can rewrite `package.json`.

## Fix
- PR 149: `deploy.sh` refuses a dirty tree unless `--allow-dirty` is given on purpose, installs only the web app's packages, and prints one PASS / WARN / FAIL line per step.
- The phone APK is built in its own worktree (`~/forge-apk`), not the deploy checkout.
- 2026-12-12: the 80dfd93 deploy ran from a clean tree; fix-list item 12 closed.

## What changed
- `fixes/attempts.md` A-09; the deploy steps in [`../operations.md`](../operations.md).
