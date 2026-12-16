# Security checks (re-run before going public)

From the 2026-12 public-Forge audit (lane L6). Neither runs in `forge-tests`.

- `scripts/security/fuzz.sh [seconds]`: libFuzzer + ASan/UBSan on the HTTP parser, the multipart
  upload stream and the WebSocket frame reader (`server/fuzz/`). Exit 1 if any target crashes.
- `tests/security/route_sweep.py`: calls every route found in `server/src` as a guest and as a
  second member using the first member's ids, and reports LEAK / WRITE / OPEN / ADMIN. Run it only
  against a throwaway server with two member accounts (it creates and deletes data):

      python3 tests/security/route_sweep.py --base http://127.0.0.1:18080 \
          --alice alice:PASSWORD --bob bob:PASSWORD --json /tmp/sweep.json

  Use a test conf with `general_rate_limit_max` and `auth_rate_limit_max` raised, or the limiter
  answers 429 part-way through.

## After every deploy: `scripts/security/check-secrets.py`

Read-only check for leaked keys, run on homebox from the checkout you deployed:

    sudo python3 scripts/security/check-secrets.py --guest demo [--url https://<TSNAME>]

1. **repo**: gitleaks over the whole history (when installed, with `.gitleaks.toml`), plus its
   own scan of every commit and file for key patterns and for the real values in
   `/etc/forge/forge.env` and `backup.env` (gitleaks can't know those).
2. **box**: `/etc/forge` key files not readable by other accounts, no literal secrets in
   `server.conf`, and a scan of the web app, downloads (inside each APK), games, user storage,
   logs, the journal, deploy logs and `~/forge*.sh` paste scripts. Assistant browse roots are
   checked by file name only.
3. **live**: logged out and as `--guest` (password from `FORGE_CHECK_GUEST_PASSWORD` or a
   prompt): the page and every JS chunk, every API GET route, refresh-cookie flags, admin routes
   refused, and traps (`/.env`, `/.git/config`, traversal) that must not serve a file.

A hit shows the rule and at most 6 characters; real values show only their name. Exit 1 on any
FAIL. Tests: `python3 -m unittest tests/security/test_check_secrets.py`.

Optional pre-commit hook (once per clone): `git config core.hooksPath .githooks`. It runs
gitleaks on staged changes when installed and always `check-secrets.py --staged`. Known false
positives go in both `.gitleaks.toml` and `ALLOW` in the script.
