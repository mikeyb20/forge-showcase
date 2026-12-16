# Postmortems

Write-ups of things that broke, or nearly did, and what changed because of them. Blameless: the question is what let it happen, not who. Each ends with actions that are tracked to a PR or a rule.

Write one when a deploy breaks a feature for users, a security hole is found, or the same kind of mistake happens twice. Short rows for smaller failures go in [`../fixes/attempts.md`](../fixes/attempts.md).

| Date | What | Severity |
|---|---|---|
| [2026-12-13](2026-12-13-stored-xss.md) | Uploaded HTML could take over an account (found by audit, not exploited) | High, caught before public |
| [2026-12-09](2026-12-09-dirty-deploys.md) | Two deploys built from a box checkout with a stray edit | Low |
| [2026-12-08](2026-12-08-assistant-launch.md) | Assistant answered nothing after the launch deploy | Medium, 42 minutes |
