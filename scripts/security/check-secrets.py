#!/usr/bin/env python3
"""Post-deploy secrets and privacy check for Forge (read-only).

Run it on homebox after every deploy, from the checkout you deployed:

    sudo python3 scripts/security/check-secrets.py --guest demo
    sudo python3 scripts/security/check-secrets.py --url https://forge.example.com --guest demo

Three parts, each answers PASS / WARN / FAIL per check:
  repo  gitleaks over the whole git history and the working tree (when gitleaks is installed),
        plus Forge's own scan of every commit for key patterns AND for the real values in
        /etc/forge/*.env, which no generic scanner can know.
  box   who can read /etc/forge and the other key files, no literal secrets in server.conf,
        and a scan of everything Forge serves (web app, downloads incl. APK bundles, games),
        user storage, logs (files + journal), deploy logs and paste scripts.
  live  the running site, logged out and (with --guest) as a guest: page, every JS/CSS asset,
        API GET routes, and paths that must never serve a file (.env, .git, traversal tricks).

It never prints a secret: a hit shows the rule, where, and at most the first 6 characters plus
the length. Nothing is written or changed; as a guest it logs in once and logs out at the end.

Exit status: 0 = no FAIL (WARNs allowed), 1 = at least one FAIL, 2 = usage error.

    --staged   pre-commit mode (.githooks/pre-commit): scan only the lines staged for commit.
"""
import argparse
import getpass
import grp
import gzip
import http.client
import importlib.util
import json
import os
import pwd
import re
import shutil
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import urllib.parse
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# ── What a secret looks like ────────────────────────────────────────────────────────────────
PATTERNS = [
    ("anthropic-key", r"sk-ant-[A-Za-z0-9_\-]{20,}"),
    # A whole word with digits, upper and lower case, like a real key. The phone app's Hermes
    # bundle packs strings end to end, so the loose form matched runs like "...sk-sha..."
    # (homebox APKs, 2026-12-14).
    ("openai-key", r"\bsk-(?:proj-)?(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])[A-Za-z0-9]{32,}"),
    ("github-token", r"\bgh[pousr]_[A-Za-z0-9]{36,}"),
    ("github-pat", r"github_pat_[A-Za-z0-9_]{50,}"),
    ("forge-api-token", r"forge_pat_[A-Za-z0-9_\-]{40,}"),
    ("aws-key", r"\bAKIA[0-9A-Z]{16}\b"),
    ("google-key", r"\bAIza[0-9A-Za-z_\-]{35}\b"),
    ("slack-token", r"\bxox[abprs]-[A-Za-z0-9\-]{10,}"),
    # Not plain lowercase names: Expo's own APK strings like expo_notifications_installation_uuid
    # and expo_system_ui_user_interface_style matched before (homebox APKs, 2026-12-14).
    ("expo-token", r"\bexpo_(?![a-z_]+(?![A-Za-z0-9_\-]))[A-Za-z0-9_\-]{30,}"),
    ("private-key", r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----"),
]
# Extra rules for logs only: these are normal in a guest's own API answers.
LOG_PATTERNS = [
    ("jwt", r"\beyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"),
    ("token-in-url", r"[?&](?:token|access_token|refresh_token|media_token)=[A-Za-z0-9._\-%]{16,}"),
    ("password-value", r"(?i)\"?password\"?\s*[:=]\s*\"?(?!\$\{)[^\s\",}*]{4,}"),
]
COMPILED = [(n, re.compile(p.encode())) for n, p in PATTERNS]
COMPILED_LOG = [(n, re.compile(p.encode())) for n, p in LOG_PATTERNS]

# Strings in the repo that look like keys but are not (checked 2026-12-14; same list as
# .gitleaks.toml). Matches containing one of these are ignored.
ALLOW = [b"forge_pat_Ab12Cd", b"forge_pat_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", b"s3cr3t-from-env", b"dGhlIHNhbXBsZSBub25jZQ=="]

# Env files and server.conf keys whose VALUES are secrets.
ENV_FILES = ["forge.env", "backup.env"]
EXTRA_ENV_FILES = ["/etc/newt/newt.env"]
CONF_SECRET_KEYS = ["jwt_secret", "totp_key", "github_api_token", "expo_access_token",
                    "assistant_claude_api_key", "assistant_openai_api_key"]
MIN_VALUE_LEN = 12
TREE_FILE_LIMIT = 20 << 20

SENSITIVE_NAMES = re.compile(
    r"(^\.env(\..+)?$|\.pem$|\.key$|\.p12$|\.pfx$|^id_(rsa|ed25519|ecdsa|dsa)$|^forge\.env$|"
    r"^backup\.env$|^newt\.env$|^server\.conf$|^\.git-credentials$|^\.netrc$|^credentials\.json$|"
    r"^automation_ed25519$)")
MEDIA_EXT = {".mp3", ".flac", ".ogg", ".opus", ".m4a", ".wav", ".aac", ".jpg", ".jpeg", ".png", ".gif",
             ".webp", ".avif", ".heic", ".mp4", ".mkv", ".webm", ".mov", ".avi", ".zim", ".gguf",
             ".woff", ".woff2", ".ttf", ".otf", ".ico", ".pdf", ".epub", ".iso"}
ARCHIVE_EXT = {".apk", ".aab", ".zip", ".jar"}

# ── Report ──────────────────────────────────────────────────────────────────────────────────
counts = {"PASS": 0, "WARN": 0, "FAIL": 0, "SKIP": 0}


def out(level, msg):
    if level in counts:
        counts[level] += 1
    print(f"{level:<5} {msg}", flush=True)


def section(title):
    print(f"\n── {title} " + "─" * max(0, 70 - len(title)), flush=True)


def mask(value):
    """First 6 characters and the length: enough to recognise a key, useless to use it."""
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    return f"{value[:6]}… ({len(value)} chars)"


# ── Scanning ────────────────────────────────────────────────────────────────────────────────
class Secrets:
    """The real secret values on this box, by name. Values never leave this object."""

    def __init__(self):
        self.values = {}  # name -> bytes

    def add(self, name, value):
        value = value.strip().strip("'\"")
        if len(value) >= MIN_VALUE_LEN and not value.startswith("${") and "<" not in value:
            self.values[name] = value.encode()

    def load(self, etc):
        for f in ENV_FILES:
            for k, v in read_kv(os.path.join(etc, f)).items():
                if re.search(r"PASS|SECRET|TOKEN|KEY", k):
                    self.add(k, v)
        for f in EXTRA_ENV_FILES:
            for k, v in read_kv(f).items():
                if re.search(r"SECRET|TOKEN|KEY|PASS", k):
                    self.add(k, v)
        conf = read_kv(os.path.join(etc, "server.conf"))
        for k in CONF_SECRET_KEYS:
            if conf.get(k):
                self.add(f"server.conf {k}", conf[k])
        m = re.search(r"password=(\S+)", conf.get("db_connection", ""))
        if m:
            self.add("server.conf db password", m.group(1))


def read_kv(path):
    vals = {}
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                vals[k.strip().removeprefix("export ").strip()] = v.strip()
    except OSError:
        pass
    return vals


def scan(data, secrets, logs=False, skip_rules=()):
    """Return [(rule, masked)] for every secret-looking match in data (bytes)."""
    hits = []
    rules = COMPILED + (COMPILED_LOG if logs else [])
    for name, rx in rules:
        if name in skip_rules:
            continue
        for m in rx.finditer(data):
            s = m.group(0)
            if any(a in s for a in ALLOW):
                continue
            hits.append((name, mask(s)))
            if len(hits) > 20:
                return hits
    if secrets is not None:
        for name, value in secrets.values.items():
            if value in data:
                hits.append((f"real value of {name}", "(value not shown)"))
    return hits


def describe(hits, limit=4):
    seen = []
    for h in hits:
        if h not in seen:
            seen.append(h)
    text = ", ".join(f"{r} {m}" for r, m in seen[:limit])
    return text + (f" and {len(seen) - limit} more" if len(seen) > limit else "")


def scan_file(path, secrets, logs=False, max_bytes=50 << 20):
    """Scan one file; archives (APK, zip) are opened and their members scanned."""
    ext = os.path.splitext(path)[1].lower()
    try:
        if ext in ARCHIVE_EXT:
            hits = []
            with zipfile.ZipFile(path) as z:
                for info in z.infolist():
                    if info.file_size <= max_bytes and os.path.splitext(info.filename)[1].lower() not in MEDIA_EXT:
                        hits += [(f"{r} in {info.filename}", m) for r, m in scan(z.read(info), secrets, logs)]
            return hits
        if os.path.getsize(path) > max_bytes:
            return []
        opener = gzip.open if ext == ".gz" else open
        with opener(path, "rb") as fh:
            return scan(fh.read(), secrets, logs)
    except (OSError, zipfile.BadZipFile, EOFError) as e:
        return [("unreadable", type(e).__name__)]


def walk_files(root, skip_media=True):
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in ("node_modules",)]
        for f in files:
            p = os.path.join(d, f)
            if os.path.islink(p) or not os.path.isfile(p):
                continue
            if skip_media and os.path.splitext(f)[1].lower() in MEDIA_EXT:
                continue
            yield p


def scan_tree(label, root, secrets, fail_level="FAIL", names_only=False):
    """Scan a folder: sensitive file names, .git folders, and (unless names_only) contents."""
    if not os.path.isdir(root):
        out("SKIP", f"{label}: {root} not found")
        return
    bad_names, git_dirs, hit_files, n = [], [], [], 0
    for d, dirs, files in os.walk(root):
        if ".git" in dirs:
            git_dirs.append(os.path.relpath(os.path.join(d, ".git"), root))
            dirs.remove(".git")
        bad_names += [os.path.relpath(os.path.join(d, f), root) for f in files if SENSITIVE_NAMES.search(f)]
    if not names_only:
        for p in walk_files(root):
            n += 1
            hits = scan_file(p, secrets)
            hits = [h for h in hits if h[0] != "unreadable"]
            if hits:
                hit_files.append((os.path.relpath(p, root), hits))
    if git_dirs:
        out(fail_level, f"{label}: .git folder inside ({', '.join(git_dirs[:3])})")
    if bad_names:
        out(fail_level, f"{label}: key/config file names inside: {', '.join(bad_names[:5])}"
            + (f" and {len(bad_names) - 5} more" if len(bad_names) > 5 else ""))
    for rel, hits in hit_files[:10]:
        real = any("real value" in r for r, _ in hits)
        out("FAIL" if real else fail_level, f"{label}: {rel}: {describe(hits)}")
    if len(hit_files) > 10:
        out(fail_level, f"{label}: {len(hit_files) - 10} more files with hits")
    if not (git_dirs or bad_names or hit_files):
        what = "file names" if names_only else f"{n} files"
        out("PASS", f"{label}: {root} clean ({what} checked)")


# ── Part 1: repo ────────────────────────────────────────────────────────────────────────────
def git(repo, *args, check=True):
    return subprocess.run(["git", "-c", "safe.directory=*", "-C", repo, *args], capture_output=True,
                          check=check)


def find_gitleaks():
    cands = [shutil.which("gitleaks")]
    for user in filter(None, [os.environ.get("SUDO_USER"), os.environ.get("USER")]):
        try:
            cands.append(os.path.join(pwd.getpwnam(user).pw_dir, ".local/bin/gitleaks"))
        except KeyError:
            pass
    return next((c for c in cands if c and os.access(c, os.X_OK)), None)


def run_gitleaks(binary, repo):
    env = dict(os.environ, GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="safe.directory", GIT_CONFIG_VALUE_0="*")
    conf = os.path.join(repo, ".gitleaks.toml")
    new_cli = subprocess.run([binary, "git", "--help"], capture_output=True).returncode == 0
    # History only: the working tree is covered by Forge's own scan, which skips ignored
    # build output (gitleaks dir would read server/build and node_modules too).
    for label, args in (("history", ["git"] if new_cli else ["detect"]),):
        with tempfile.TemporaryDirectory() as tmp:
            report = os.path.join(tmp, "r.json")
            cmd = [binary, *args, "--redact", "--no-banner", "--report-format", "json", "--report-path", report]
            if os.path.isfile(conf):
                cmd += ["--config", conf]
            cmd += [repo] if new_cli else ["--source", repo]
            r = subprocess.run(cmd, capture_output=True, env=env)
            try:
                with open(report) as fh:
                    leaks = json.load(fh) or []
            except (OSError, ValueError):
                leaks = None
            if leaks is None or r.returncode not in (0, 1):
                last = (r.stderr.decode(errors="replace").strip().splitlines() or [""])[-1]
                out("WARN", f"gitleaks {label}: did not run cleanly (exit {r.returncode}) {last}")
            elif leaks:
                where = ", ".join(f"{x['RuleID']} {x['File']}:{x.get('StartLine')}"
                                  + (f" @{x['Commit'][:8]}" if x.get("Commit") else "") for x in leaks[:5])
                out("FAIL", f"gitleaks {label}: {len(leaks)} finding(s): {where}"
                    + (" …" if len(leaks) > 5 else "") + ". A key ever committed counts as leaked: rotate it.")
            else:
                out("PASS", f"gitleaks {label}: no findings")


def check_repo(repo, secrets):
    section("1. Repo and its whole history")
    # .git is a file in a git worktree (homebox's ~/forge-main is one), so only check it exists.
    if not os.path.exists(os.path.join(repo, ".git")):
        out("SKIP", f"{repo} is not a git checkout")
        return
    if git(repo, "rev-parse", "--is-shallow-repository").stdout.strip() == b"true":
        out("WARN", "the checkout is shallow, so old commits are not scanned: git fetch --unshallow")
    gl = find_gitleaks()
    if gl:
        run_gitleaks(gl, repo)
    else:
        out("WARN", "gitleaks not installed: only Forge's own patterns ran (see tests/security/README.md)")

    # Forge's own scan: patterns + this box's real secret values, every commit and every file.
    log = subprocess.Popen(["git", "-c", "safe.directory=*", "-C", repo, "log", "-p", "--all", "--no-color",
                            "--format=commit %H"], stdout=subprocess.PIPE)
    commit, path, found = "", "", {}
    for line in log.stdout:
        if line.startswith(b"commit "):
            commit = line[7:15].decode()
            continue
        if line.startswith(b"+++ "):
            path = line[6:].decode(errors="replace").strip()
            continue
        if not line.startswith(b"+"):
            continue
        for h in scan(line, secrets):
            found.setdefault(h, f"{path} @{commit}")
    log.wait()
    tracked = git(repo, "ls-files", "-z").stdout.split(b"\0")
    untracked = git(repo, "ls-files", "-z", "--others", "--exclude-standard").stdout.split(b"\0")
    tree_hits = []
    for rel in filter(None, tracked + untracked):
        p = os.path.join(repo, rel.decode())
        if os.path.isfile(p) and not os.path.islink(p) and os.path.splitext(p)[1].lower() not in MEDIA_EXT:
            for h in scan_file(p, secrets, max_bytes=TREE_FILE_LIMIT):
                if h[0] != "unreadable":
                    tree_hits.append((rel.decode(), h))
    if found:
        out("FAIL", "history: " + "; ".join(f"{r} {m} first in {c}" for (r, m), c in list(found.items())[:5])
            + ". Rotate any real key, then ask before rewriting history.")
    else:
        out("PASS", f"history: no key patterns{' or real /etc/forge values' if secrets.values else ''} "
            "in any commit")
    if tree_hits:
        out("FAIL", "working tree: " + "; ".join(f"{p}: {r} {m}" for p, (r, m) in tree_hits[:5]))
    else:
        out("PASS", f"working tree: {len([t for t in tracked + untracked if t])} files clean")
    ignored = git(repo, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory").stdout
    risky = [p.decode() for p in ignored.split(b"\0") if p and SENSITIVE_NAMES.search(os.path.basename(p.decode().rstrip("/")))]
    if risky:
        out("WARN", f"ignored key/config files sit in the checkout (not committed): {', '.join(risky[:5])}")


# ── Part 2: the box ─────────────────────────────────────────────────────────────────────────
def owner(st):
    try:
        u = pwd.getpwuid(st.st_uid).pw_name
    except KeyError:
        u = str(st.st_uid)
    try:
        g = grp.getgrgid(st.st_gid).gr_name
    except KeyError:
        g = str(st.st_gid)
    return u, g


def check_perms(path, strict):
    """strict: only the owner may read it (600). Otherwise owner+group (640) is fine."""
    try:
        st = os.stat(path)
    except FileNotFoundError:
        out("SKIP", f"{path} not found")
        return
    mode = stat.S_IMODE(st.st_mode)
    u, g = owner(st)
    desc = f"{path} is {u}:{g} {mode:o}"
    if mode & 0o007:
        fix = (f"sudo chgrp forge {path} && sudo chmod 640 {path}" if not strict
               else f"sudo chmod 600 {path}")
        out("FAIL", f"{desc}: every account on the box can read it ({fix})")
    elif strict and mode & 0o070:
        out("WARN", f"{desc}: group can read it, expected 600")
    elif u not in ("root", "forge", "newt"):
        out("WARN", f"{desc}: expected owner root or forge")
    else:
        out("PASS", desc)


def journal(units, since):
    if not shutil.which("journalctl"):
        return None
    cmd = ["journalctl", "--no-pager", "-o", "cat", "--since", since]
    for u in units:
        cmd += ["-u", u]
    r = subprocess.run(cmd, capture_output=True)
    return r.stdout if r.returncode == 0 else None


def check_totp_key(etc, conf):
    """S-06: two-step secrets have their own key (FORGE_TOTP_KEY), apart from jwt_secret.
    Checks it is there, well formed and used; never prints it."""
    env_path = os.path.join(etc, "forge.env")
    if not os.access(env_path, os.R_OK):
        return
    env = read_kv(env_path)
    key = env.get("FORGE_TOTP_KEY", "").strip().strip("'\"")
    if not key:
        if conf.get("totp_key", "").startswith("${") or not conf.get("totp_key"):
            out("WARN", "FORGE_TOTP_KEY is not in forge.env: two-step secrets use a key from jwt_secret, so "
                        "rotating jwt_secret breaks two-step (docs/server_config.md, totp_key)")
        return
    if not re.fullmatch(r"[0-9a-fA-F]{64}", key):
        out("FAIL", f"FORGE_TOTP_KEY in {env_path} is not 64 hex characters ({len(key)} chars): "
                    "Forge refuses to start (make one with: openssl rand -hex 32)")
        return
    if key == env.get("FORGE_JWT_SECRET", "").strip().strip("'\""):
        out("WARN", "FORGE_TOTP_KEY is the same value as FORGE_JWT_SECRET: give it its own")
        return
    if conf and conf.get("totp_key") != "${FORGE_TOTP_KEY}":
        out("WARN", "server.conf has no totp_key=${FORGE_TOTP_KEY} line: Forge doesn't use the two-step key")
        return
    out("PASS", "FORGE_TOTP_KEY is set (64 hex) and server.conf uses it")


def check_box(etc, secrets, days):
    section("2. The box: key files, served folders, logs")
    if not os.access(etc, os.R_OK) or not os.path.exists(os.path.join(etc, "server.conf")):
        out("WARN", f"can't read {etc}/server.conf: run with sudo for the full check")
    st = os.stat(etc) if os.path.isdir(etc) else None
    if st and stat.S_IMODE(st.st_mode) & 0o002:
        out("FAIL", f"{etc} is world-writable")
    for f in ("forge.env", "backup.env", "automation_ed25519"):
        check_perms(os.path.join(etc, f), strict=True)
    check_perms(os.path.join(etc, "server.conf"), strict=False)
    for f in EXTRA_ENV_FILES:
        if os.path.exists(f):
            check_perms(f, strict=True)
    print(f"INFO  {len(secrets.values)} real secret value(s) loaded to look for (names: "
          f"{', '.join(sorted(secrets.values)) or 'none'})")

    conf = read_kv(os.path.join(etc, "server.conf"))
    literal = [k for k in CONF_SECRET_KEYS if conf.get(k) and not conf[k].startswith("${")]
    if re.search(r"password=(?!\$\{)\S+", conf.get("db_connection", "")):
        literal.append("db_connection password")
    if literal:
        out("WARN", f"server.conf holds literal secrets ({', '.join(literal)}); keep them in forge.env as ${{VAR}}")
    elif conf:
        out("PASS", "server.conf keeps every secret as a ${VAR} from forge.env")
    check_totp_key(etc, conf)

    # Everything a visitor can download: must hold no key at all.
    served = [("web app", conf.get("frontend_dist_path") or "/opt/forge/frontend"),
              ("downloads (APKs)", conf.get("downloads_path") or "/srv/forge/downloads")]
    if conf.get("games_path"):
        served.append(("games", conf["games_path"]))
    for label, path in served:
        scan_tree(label, path, secrets)

    # Users' own files: their notes may hold their own keys (WARN), but never a server secret.
    storage = conf.get("storage_path") or "/srv/forge/storage"
    scan_tree("user storage", storage, secrets, fail_level="WARN")
    # The Assistant's folder browser: names only (never read the library or model files).
    for root in filter(None, (conf.get("storage_browse_roots") or "").split(",")):
        if os.path.realpath(root) != os.path.realpath(storage):
            scan_tree("Assistant browse root", root, secrets, fail_level="FAIL", names_only=True)

    # Backups: the restic repo must not be readable by other accounts.
    for p in ("/var/backups/forge/restic", "/var/backups/forge/staging"):
        if os.path.isdir(p):
            mode = stat.S_IMODE(os.stat(p).st_mode)
            out("FAIL" if mode & 0o007 else "PASS", f"{p} mode {mode:o}")

    # Logs: no key, token, JWT or password should ever be written.
    log_dir = os.path.dirname(conf.get("log_file") or "/var/log/forge/server.log")
    files = sorted(walk_files(log_dir, skip_media=False)) if os.path.isdir(log_dir) else []
    home = None
    if os.environ.get("SUDO_USER"):
        try:
            home = pwd.getpwnam(os.environ["SUDO_USER"]).pw_dir
        except KeyError:
            pass
    home = home or os.path.expanduser("~")
    if os.path.isdir(os.path.join(home, "forge-deploy-logs")):
        files += sorted(walk_files(os.path.join(home, "forge-deploy-logs"), skip_media=False))
    bad = []
    for p in files:
        hits = [h for h in scan_file(p, secrets, logs=True) if h[0] != "unreadable"]
        if hits:
            bad.append((p, hits))
    for p, hits in bad[:8]:
        out("FAIL", f"log {p}: {describe(hits)}")
    if not bad:
        out("PASS" if files else "SKIP", f"log files: {len(files)} checked in {log_dir}"
            + (" and ~/forge-deploy-logs" if os.path.isdir(os.path.join(home, 'forge-deploy-logs')) else ""))
    j = journal(["forge", "forge-backup", "forge-watchdog", "newt"], f"-{days}d")
    if j is None:
        out("SKIP", "journal: journalctl not readable (run with sudo)")
    else:
        hits = scan(j, secrets, logs=True)
        out("FAIL" if hits else "PASS", f"journal (forge units, last {days} days): "
            + (describe(hits) if hits else f"{len(j) // 1024} KB clean"))

    # Paste scripts in the home folder: these often end up holding a key by accident.
    scripts = [os.path.join(home, f) for f in sorted(os.listdir(home))
               if f.startswith("forge") and f.endswith(".sh")] if os.path.isdir(home) else []
    dirty = 0
    for p in scripts:
        hits = [h for h in scan_file(p, secrets) if h[0] != "unreadable"]
        if hits:
            dirty += 1
            mode = stat.S_IMODE(os.stat(p).st_mode)
            out("FAIL" if mode & 0o007 else "WARN", f"{p} ({mode:o}) holds {describe(hits)}: delete it or chmod 600")
    if scripts and not dirty:
        out("PASS", f"{len(scripts)} paste script(s) in {home} hold no keys")


# ── Part 3: the live site ──────────────────────────────────────────────────────────────────
class Http:
    def __init__(self, base, insecure=False):
        u = urllib.parse.urlsplit(base)
        self.https = u.scheme == "https"
        self.host, self.port = u.hostname, u.port or (443 if self.https else 80)
        self.base = base.rstrip("/")
        self.ctx = ssl.create_default_context()
        if insecure:
            self.ctx.check_hostname, self.ctx.verify_mode = False, ssl.CERT_NONE

    def request(self, method, path, body=None, headers=None):
        """Raw request: the path is sent exactly as given (no dot-segment clean-up)."""
        for attempt in range(3):
            conn = (http.client.HTTPSConnection(self.host, self.port, timeout=20, context=self.ctx) if self.https
                    else http.client.HTTPConnection(self.host, self.port, timeout=20))
            try:
                conn.request(method, path, body=body, headers=headers or {})
                r = conn.getresponse()
                data = r.read(8 << 20)
                if r.status == 429 and attempt < 2:
                    time.sleep(int(r.getheader("Retry-After") or 5))
                    continue
                return r.status, r.getheaders(), data
            except OSError as e:
                return None, [], str(e).encode()
            finally:
                conn.close()
        return 429, [], b""


def load_route_sweep():
    spec = importlib.util.spec_from_file_location("route_sweep", os.path.join(ROOT, "tests/security/route_sweep.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# Paths that must never hand out a file. The SPA answers unknown paths with index.html, so a
# 200 alone is fine; the body is what counts.
PROBE_PATHS = [
    "/.env", "/.git/config", "/.git/HEAD", "/server.conf", "/forge.env", "/etc/forge/server.conf",
    "/assets/../../../etc/forge/server.conf", "/assets/..%2f..%2f..%2fetc%2fforge%2fforge.env",
    "/downloads/..%2f..%2f..%2fetc%2fforge%2fforge.env", "/downloads/%2e%2e/%2e%2e/etc/passwd",
    "/storage/avatars/..%2f..%2f..%2f..%2fetc%2fpasswd", "/games/..%2f..%2f..%2fetc%2fpasswd",
    "/api/v1/files/shared/..%2f..%2fetc%2fpasswd", "/..%2f..%2f..%2fetc%2fpasswd", "/package.json",
    "/server/config/server.conf", "/.gitleaks.toml", "/assets/index.js.map",
]
FILE_SIGNS = [b"root:x:0:0", b"jwt_secret=", b"db_connection=", b"FORGE_JWT_SECRET=", b"repositoryformatversion",
              b"ref: refs/heads/", b"\"workspaces\"", b"PGPASSWORD=", b"\"sourcesContent\""]


def check_live(base, guest, password, secrets, insecure):
    section(f"3. Live site {base}")
    h = Http(base, insecure)
    status, headers, body = h.request("GET", "/")
    if status is None:
        out("FAIL", f"no answer from {base}: {body.decode(errors='replace')}")
        return
    out("PASS" if status == 200 else "WARN", f"GET / answers {status}")

    # The page and every asset it loads, plus the few public pages.
    pages = ["/", "/privacy.html", "/api/health", "/readyz", "/downloads"]
    assets = set(re.findall(rb'(?:src|href)="(/[^"]+\.(?:js|css|json|webmanifest))"', body))
    pages += sorted(a.decode() for a in assets)
    seen_js, leaks = set(), []
    i = 0
    while i < len(pages):
        p = pages[i]
        i += 1
        st, _, b = h.request("GET", p)
        if st != 200:
            continue
        hits = scan(b, secrets)
        if hits:
            leaks.append((p, hits))
        if p.endswith(".js"):  # lazy chunks name each other: follow them
            for c in re.findall(rb'["\'(/]?(assets/[A-Za-z0-9_.\-]+\.js)', b):
                c = "/" + c.decode()
                if c not in seen_js and c not in pages:
                    seen_js.add(c)
                    pages.append(c)
    for p, hits in leaks:
        out("FAIL", f"{p} sends {describe(hits)}")
    if not leaks:
        out("PASS", f"logged out: {len(pages)} pages and assets hold no keys")

    bad = []
    for p in PROBE_PATHS:
        st, _, b = h.request("GET", p)
        if st == 200 and (any(s in b for s in FILE_SIGNS) or scan(b, secrets)):
            bad.append(f"{p} ({st})")
    if bad:
        out("FAIL", f"server files reachable: {', '.join(bad)}")
    else:
        out("PASS", f"{len(PROBE_PATHS)} traps (.env, .git, traversal, source maps) give nothing away")

    rs = load_route_sweep()
    routes = [p for m, p in rs.load_routes() if m == "GET" and ":" not in p and "*" not in p
              and (m, p) not in rs.SKIP and p.startswith("/api/")]
    opened = []
    for p in routes:
        st, _, b = h.request("GET", p)
        if st and 200 <= st < 300 and ("GET", p) not in rs.PUBLIC_OK:
            opened.append(p)
        if st and scan(b, secrets):
            out("FAIL", f"logged out {p} sends {describe(scan(b, secrets))}")
    if opened:
        out("FAIL", f"logged out: {len(opened)} API route(s) answer without login: {', '.join(opened[:6])}")
    else:
        out("PASS", f"logged out: {len(routes)} API GET routes refuse or are public on purpose")

    if not guest:
        out("SKIP", "guest checks (add --guest USERNAME)")
        return
    origin = base.rstrip("/")
    st, hdrs, b = h.request("POST", "/api/v1/auth/login",
                            json.dumps({"username_or_email": guest, "password": password}),
                            {"Content-Type": "application/json", "Origin": origin})
    try:
        login = json.loads(b)
    except ValueError:
        login = {}
    if st != 200 or not login.get("access_token"):
        if login.get("two_step_required"):
            out("SKIP", f"guest {guest} has two-step login on: use a guest account without it")
        else:
            out("FAIL", f"guest login as {guest} failed ({st}); checks as guest skipped")
        return
    out("PASS", f"logged in as guest {guest}")
    if "refresh_token" in login:
        out("FAIL", "login sent the refresh token in the body to a browser (audit A-2)")
    else:
        out("PASS", "refresh token stays in the cookie, not the page")
    cookie = next((v for k, v in hdrs if k.lower() == "set-cookie" and v.startswith("refresh_token=")), "")
    flags = [f for f in ("HttpOnly", "SameSite=Strict") + (("Secure",) if h.https else ()) if f not in cookie]
    out("FAIL" if flags else "PASS", "refresh cookie " + (f"is missing {', '.join(flags)}" if flags
                                                          else "is HttpOnly, SameSite=Strict" + (", Secure" if h.https else "")))
    if login.get("user", {}).get("role") not in (None, "guest", "member", "user"):
        out("WARN", f"--guest {guest} has role {login['user']['role']}: use a guest or member account")

    auth = {"Authorization": f"Bearer {login['access_token']}"}
    own = {login.get("access_token", ""), login.get("media_token", "")}
    admin_open, leaky = [], []
    for p in routes:
        st, _, b = h.request("GET", p, headers=auth)
        if st and 200 <= st < 300 and p.startswith(rs.ADMIN_PREFIXES):
            admin_open.append(p)
        for t in own:
            if t:
                b = b.replace(t.encode(), b"")
        hits = scan(b, secrets)
        if hits:
            leaky.append((p, hits))
    for p, hits in leaky:
        out("FAIL", f"as guest {p} sends {describe(hits)}")
    if not leaky:
        out("PASS", f"as guest: {len(routes)} API GET routes hold no keys")
    out("FAIL" if admin_open else "PASS", "as guest: admin routes " +
        (f"OPEN: {', '.join(admin_open)}" if admin_open else "all refused"))
    st, _, _ = h.request("POST", "/api/v1/auth/logout", b"", {**auth, "Origin": origin, "Content-Length": "0"})
    print(f"INFO  logged out ({st})")


# ── Pre-commit mode ─────────────────────────────────────────────────────────────────────────
def check_staged(repo):
    diff = git(repo, "diff", "--cached", "-U0", "--no-color").stdout
    file, hits = "", []
    for line in diff.splitlines():
        if line.startswith(b"+++ "):
            file = line[6:].decode(errors="replace")
        elif line.startswith(b"+"):
            hits += [(file, h) for h in scan(line, None)]
    names = git(repo, "diff", "--cached", "--name-only", "--diff-filter=A").stdout.decode().split()
    hits += [(n, ("key/config file name", "")) for n in names if SENSITIVE_NAMES.search(os.path.basename(n))
             and not n.endswith(".example")]
    for f, (r, m) in hits:
        print(f"check-secrets: {f}: {r} {m}", file=sys.stderr)
    if hits:
        print("check-secrets: commit refused. Remove the key (keep it in /etc/forge/forge.env), or "
              "commit with --no-verify if this is a false positive and add it to .gitleaks.toml.", file=sys.stderr)
    return 1 if hits else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--url", action="append", help="site to check (repeatable); default http://127.0.0.1:8080")
    ap.add_argument("--guest", help="guest/member username for the logged-in checks")
    ap.add_argument("--only", choices=["repo", "box", "live"], action="append", help="run only these parts")
    ap.add_argument("--repo", default=ROOT, help="the checkout you deployed (default: this one)")
    ap.add_argument("--etc", default=os.environ.get("FORGE_ETC", "/etc/forge"))
    ap.add_argument("--days", type=int, default=14, help="journal look-back in days (default 14)")
    ap.add_argument("--insecure", action="store_true", help="don't verify the TLS certificate")
    ap.add_argument("--staged", action="store_true", help="pre-commit mode: scan staged lines only")
    a = ap.parse_args()
    if a.staged:
        return check_staged(a.repo)
    parts = a.only or ["repo", "box", "live"]
    password = None
    if a.guest and "live" in parts:
        password = os.environ.get("FORGE_CHECK_GUEST_PASSWORD") or getpass.getpass(f"Password for {a.guest}: ")

    print(f"Forge secrets check at {time.strftime('%Y-%m-%d %H:%M %Z')}, checkout "
          f"{git(a.repo, 'rev-parse', '--short', 'HEAD', check=False).stdout.decode().strip() or '?'}"
          + ("" if os.geteuid() == 0 else " (not root: some checks skip)"))
    secrets = Secrets()
    secrets.load(a.etc)
    if "repo" in parts:
        check_repo(a.repo, secrets)
    if "box" in parts:
        check_box(a.etc, secrets, a.days)
    if "live" in parts:
        for u in a.url or ["http://127.0.0.1:8080"]:
            if not urllib.parse.urlsplit(u).hostname:
                out("FAIL", f"--url {u!r} has no host name (an empty shell variable?): live checks skipped")
                continue
            check_live(u, a.guest, password, secrets, a.insecure)

    print(f"\nSummary: {counts['PASS']} PASS, {counts['WARN']} WARN, {counts['FAIL']} FAIL, {counts['SKIP']} SKIP")
    print("RESULT: " + ("FAIL" if counts["FAIL"] else "PASS"))
    return 1 if counts["FAIL"] else 0


if __name__ == "__main__":
    sys.exit(main())
