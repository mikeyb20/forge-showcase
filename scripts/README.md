# scripts/

Every repeatable task is a script here, safe to run twice. Run from the repo root.

| Script | Does |
|---|---|
| `ci.sh` | The merge gate: server build + tests (fails on any skip), SDK invariants, all JS suites, lint, builds; `--e2e` adds the browser smoke. Paste its summary in the PR |
| `test.sh` | Fast loop for one area while fixing |
| `debt-ratchet.sh` | Fails if a bad-pattern count rises above `debt-limits.txt` |
| `check-sdk-invariants.sh` | Keeps `@forge/sdk` free of platform imports |
| `e2e-smoke.sh` | Browser smoke against a throwaway server |
| `run_manual_tests.sh` | curl-driven manual flows (`docs/manual_testing.md`) |
| `bench.py` | Performance numbers; compare with `docs/benchmarks/` |
| `repo-metrics.py` | PR, branch and size numbers for `docs/STATUS.md` |
| `coverage.sh` | Line coverage for the server and every JS workspace (slow; not in the gate) |
| `ac-trace.py` | Checks every spec AC is named by a test or marked as a hand check; `--write` updates `docs/testing/ac-trace.md` |
| `dev.sh` | Dev servers: C++ on :8080, Vite on :3000 |
| `run-main.sh` | Build and run latest `origin/main` in its own worktree |
| `setup.sh` | Fresh machine dependencies |
| `backup.sh` | `pg_dump` + restic backup |
| `library.sh`, `outage-drill.sh` | Offline library upkeep and the internet-outage drill (`docs/offline.md`) |
| `llm.sh`, `assistant_eval.sh` | Local model runtime and its skill-accuracy eval (`docs/assistant-eval.md`) |
| `prune-branches.sh` | Lists (or with `--apply` deletes) remote branches whose PRs are closed |
| `apply-patches.mjs` | npm postinstall: applies `patches/` |
| `hosting/` | homebox: `deploy.sh`, `isolate.sh` (sandbox), `pg-upgrade.sh`, `watchdog.sh`, `kill-switch.sh`, `edge-check.sh`, `clean-import.sh` (`../docs/operations.md`) |
| `security/fuzz.sh` | Parser fuzzing (`../tests/security/` has the route sweep) |
| `showcase/export.sh` | Scrubbed public copy to `mikeyb20/forge-showcase` (D-136): `--dry-run` builds and checks only; rules in `../showcase/`; `fix-links.py` unlinks links to left-out files |
| `demo/` | Guest demo account and CC-licensed music |
| `observe/` | Log tails for human-in-the-loop test sessions |
| `fonts/` | Builds the phone font files |
