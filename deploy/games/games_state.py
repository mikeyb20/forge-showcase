#!/usr/bin/env python3
"""State helper for deploy/games/build-games.sh (docs/games.md).

Owns every JSON file the build tooling writes under games_path, so the shell
script never edits JSON by hand. All writes go to a temp file in the same folder
and are renamed into place, so Forge never reads half a file.

On-disk layout (games_path, read by Forge's GamesService):
  <slug>/manifest.json           live build's manifest (live: true); missing = none live
  <slug>/current -> builds/<c>   symlink, informational
  <slug>/builds/<commit>/        checked build files + manifest.json (live: false)
  <slug>/status.json             at, ok, commit, log_tail, waiting (+ extras)
  requests/<id>.json             admin requests written by Forge

Run with python3 -I (no user site, no cwd on sys.path).
"""

import configparser
import datetime as dt
import json
import os
import re
import sys
import tempfile

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
COMMIT_RE = re.compile(r"^[0-9a-f]{7,40}$")
ACTIONS = ("rebuild", "make-live", "rollback")
REQUEST_MAX_BYTES = 4096
LOG_TAIL_LINES = 40
LOG_TAIL_BYTES = 8192
DONE_KEEP = 10
HISTORY_KEEP = 10
CONF_KEYS = ("title", "repo", "git_url", "branch", "build", "ssh_key", "ref")
REF_RE = re.compile(r"^[0-9a-f]{7,40}$")


def now_iso():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def die(msg, code=2):
    print(f"games_state: {msg}", file=sys.stderr)
    sys.exit(code)


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except (OSError, ValueError) as e:
        print(f"games_state: unreadable {path}: {e}", file=sys.stderr)
        return default


def write_json(path, data):
    folder = os.path.dirname(path) or "."
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=folder)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, sort_keys=True)
            f.write("\n")
        os.chmod(tmp, 0o640)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


# ---------- games.conf ----------

def load_conf(path):
    cp = configparser.ConfigParser(interpolation=None)
    try:
        with open(path, encoding="utf-8") as f:
            cp.read_file(f)
    except OSError as e:
        die(f"cannot read {path}: {e}")
    games = {}
    for slug in cp.sections():
        if not SLUG_RE.match(slug):
            die(f"{path}: bad slug [{slug}] (lowercase letters, digits, _ and -)")
        sec = cp[slug]
        unknown = set(sec.keys()) - set(CONF_KEYS)
        if unknown:
            die(f"{path}: [{slug}] unknown keys: {', '.join(sorted(unknown))}")
        for k in ("title", "repo", "git_url", "build"):
            if not sec.get(k, "").strip():
                die(f"{path}: [{slug}] needs {k}=")
        games[slug] = {k: sec.get(k, "").strip() for k in CONF_KEYS}
        games[slug]["branch"] = games[slug]["branch"] or "main"
        if games[slug]["ref"] and not REF_RE.match(games[slug]["ref"]):
            die(f"{path}: [{slug}] ref= must be a commit (7-40 lowercase hex characters)")
    return games


def cmd_conf_slugs(conf):
    for slug in load_conf(conf):
        print(slug)


def cmd_conf_get(conf, slug, key):
    games = load_conf(conf)
    if slug not in games:
        die(f"unknown game '{slug}' (not in {conf})", 3)
    if key not in CONF_KEYS:
        die(f"unknown key {key}")
    print(games[slug][key])


# ---------- build folder checks ----------

def verify_files(folder, max_bytes):
    """Prints one line per problem; exit 0 when the folder is a complete build."""
    problems = []
    try:
        names = sorted(os.listdir(folder))
    except OSError as e:
        print(f"cannot list {folder}: {e}")
        return 1
    kinds = {".js": [], ".wasm": [], ".data": []}
    total = 0
    for name in names:
        p = os.path.join(folder, name)
        if name.startswith("."):
            problems.append(f"hidden file not allowed: {name}")
            continue
        if os.path.islink(p):
            problems.append(f"symlink not allowed: {name}")
            continue
        if not os.path.isfile(p):
            problems.append(f"sub-folder not allowed: {name}")
            continue
        size = os.path.getsize(p)
        total += size
        ext = os.path.splitext(name)[1]
        if ext in kinds:
            kinds[ext].append(name)
        if size == 0 and name != "save_version.txt":
            problems.append(f"empty file: {name}")
    if "index.html" not in names:
        problems.append("missing index.html")
    for ext, found in kinds.items():
        if len(found) != 1:
            problems.append(f"expected exactly one *{ext}, found {len(found)}" + (f" ({', '.join(found)})" if found else ""))
    if len(kinds[".wasm"]) == 1:
        with open(os.path.join(folder, kinds[".wasm"][0]), "rb") as f:
            if f.read(4) != b"\0asm":
                problems.append(f"{kinds['.wasm'][0]} is not WebAssembly (bad magic)")
    if len(kinds[".js"]) == 1 and "index.html" in names:
        with open(os.path.join(folder, "index.html"), encoding="utf-8", errors="replace") as f:
            if kinds[".js"][0] not in f.read():
                problems.append(f"index.html does not load {kinds['.js'][0]}")
    if total > max_bytes:
        problems.append(f"build is {total} bytes, over the {max_bytes}-byte limit")
    for p in problems:
        print(p)
    return 1 if problems else 0


def folder_size(folder):
    total = 0
    for name in os.listdir(folder):
        p = os.path.join(folder, name)
        if os.path.isfile(p) and not os.path.islink(p):
            total += os.path.getsize(p)
    return total


def read_save_version(folder):
    p = os.path.join(folder, "save_version.txt")
    try:
        with open(p, encoding="utf-8") as f:
            v = f.readline().strip()
    except FileNotFoundError:
        return None
    if not v:
        return None
    if len(v) > 128 or not re.match(r"^[A-Za-z0-9._:+-]+$", v):
        die(f"save_version.txt has an odd value ({v[:40]!r})", 4)
    return v


def cmd_write_manifest(conf, slug, folder, commit, built_at):
    games = load_conf(conf)
    g = games[slug]
    m = {
        "slug": slug,
        "title": g["title"],
        "repo": g["repo"],
        "commit": commit,
        "built_at": built_at or now_iso(),
        "size_bytes": folder_size(folder),
        "save_version": read_save_version(folder),
        "live": False,
    }
    write_json(os.path.join(folder, "manifest.json"), m)
    print(json.dumps(m, sort_keys=True))


# ---------- status ----------

def status_path(gp, slug):
    return os.path.join(gp, slug, "status.json")


def builds_dir(gp, slug):
    return os.path.join(gp, slug, "builds")


def list_builds(gp, slug):
    """Manifests of every finished build, newest built_at first."""
    out = []
    bd = builds_dir(gp, slug)
    if not os.path.isdir(bd):
        return out
    for name in os.listdir(bd):
        if name.startswith(".") or not COMMIT_RE.match(name):
            continue
        m = read_json(os.path.join(bd, name, "manifest.json"))
        if isinstance(m, dict) and m.get("commit") == name:
            out.append(m)
    out.sort(key=lambda m: (m.get("built_at") or "", m["commit"]), reverse=True)
    return out


def load_status(gp, slug, conf_game):
    st = read_json(status_path(gp, slug), {}) or {}
    st.setdefault("at", None)
    st.setdefault("ok", None)
    st.setdefault("commit", None)
    st.setdefault("step", None)
    st.setdefault("log_tail", "")
    st.setdefault("waiting", None)
    st.setdefault("waiting_reason", None)
    st.setdefault("live", None)
    st.setdefault("history", [])
    st.setdefault("done_requests", [])
    st.setdefault("failed_commit", None)
    st["slug"] = slug
    st["title"] = conf_game["title"]
    st["repo"] = conf_game["repo"]
    return st


def save_status(gp, slug, st):
    live = read_json(os.path.join(gp, slug, "manifest.json"))
    st["live"] = live.get("commit") if isinstance(live, dict) else None
    builds = list_builds(gp, slug)
    for b in builds:
        b["live"] = b["commit"] == st["live"]
    st["builds"] = builds
    st["updated_at"] = now_iso()
    write_json(status_path(gp, slug), st)


def log_tail(path):
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - 64 * 1024))
            data = f.read().decode("utf-8", errors="replace")
    except OSError:
        return ""
    tail = "\n".join(data.splitlines()[-LOG_TAIL_LINES:])
    if len(tail.encode()) > LOG_TAIL_BYTES:
        tail = tail.encode()[-LOG_TAIL_BYTES:].decode("utf-8", errors="ignore")
    return tail


def cmd_record_build(conf, gp, slug, commit, ok, step, logfile):
    """Records the result of one build attempt (ok = 1/0)."""
    g = load_conf(conf)[slug]
    st = load_status(gp, slug, g)
    st["at"] = now_iso()
    st["ok"] = ok == "1"
    st["commit"] = commit or None
    st["step"] = step
    st["log_tail"] = log_tail(logfile) if logfile else ""
    st["failed_commit"] = None if st["ok"] else (commit or None)
    save_status(gp, slug, st)


def cmd_get(conf, gp, slug, key):
    g = load_conf(conf)[slug]
    st = load_status(gp, slug, g)
    if key == "live":
        live = read_json(os.path.join(gp, slug, "manifest.json"))
        print(live.get("commit", "") if isinstance(live, dict) else "")
    elif key == "live_save_version":
        live = read_json(os.path.join(gp, slug, "manifest.json"))
        v = live.get("save_version") if isinstance(live, dict) else None
        print("" if v is None else v)
    elif key == "has_live":
        live = read_json(os.path.join(gp, slug, "manifest.json"))
        print("1" if isinstance(live, dict) and live.get("commit") else "0")
    elif key in ("waiting", "failed_commit"):
        print(st.get(key) or "")
    else:
        die(f"unknown key {key}")


def cmd_manifest_field(folder, key):
    m = read_json(os.path.join(folder, "manifest.json"))
    if not isinstance(m, dict):
        die(f"no manifest.json in {folder}", 3)
    v = m.get(key)
    print("" if v is None else v)


def cmd_set_waiting(conf, gp, slug, commit, reason):
    g = load_conf(conf)[slug]
    st = load_status(gp, slug, g)
    st["waiting"] = commit or None
    st["waiting_reason"] = reason or None if commit else None
    save_status(gp, slug, st)


def cmd_make_live(conf, gp, slug, commit):
    """Writes <slug>/manifest.json for an existing build, updates history/waiting.
    The caller swaps the current symlink first."""
    g = load_conf(conf)[slug]
    folder = os.path.join(builds_dir(gp, slug), commit)
    m = read_json(os.path.join(folder, "manifest.json"))
    if not isinstance(m, dict) or m.get("commit") != commit:
        die(f"build {commit} has no manifest", 3)
    m["live"] = True
    write_json(os.path.join(gp, slug, "manifest.json"), m)
    st = load_status(gp, slug, g)
    hist = [c for c in st["history"] if c != commit]
    st["history"] = ([commit] + hist)[:HISTORY_KEEP]
    if st.get("waiting") == commit:
        st["waiting"] = None
        st["waiting_reason"] = None
    save_status(gp, slug, st)


def cmd_rollback_target(conf, gp, slug):
    """Prints the build to roll back to and drops the live one from history.
    Exit 3 when there is nothing to roll back to."""
    g = load_conf(conf)[slug]
    st = load_status(gp, slug, g)
    live = read_json(os.path.join(gp, slug, "manifest.json"))
    live_c = live.get("commit") if isinstance(live, dict) else None
    if not live_c:
        die("no live build to roll back from", 3)
    existing = {m["commit"]: m for m in list_builds(gp, slug)}
    target = None
    for c in st["history"]:
        if c != live_c and c in existing:
            target = c
            break
    if target is None:
        older = [m for m in existing.values()
                 if m["commit"] != live_c and (m.get("built_at") or "") < (live.get("built_at") or "")]
        older.sort(key=lambda m: m.get("built_at") or "", reverse=True)
        if older:
            target = older[0]["commit"]
    if target is None:
        die("no earlier build is kept to roll back to", 3)
    st["history"] = [c for c in st["history"] if c != live_c]
    save_status(gp, slug, st)
    print(target)


def cmd_prune_list(conf, gp, slug, keep):
    """Prints build folders to delete: all but the newest <keep>, never live or waiting."""
    g = load_conf(conf)[slug]
    st = load_status(gp, slug, g)
    live = read_json(os.path.join(gp, slug, "manifest.json"))
    protect = {st.get("waiting")}
    if isinstance(live, dict):
        protect.add(live.get("commit"))
    builds = list_builds(gp, slug)
    for m in builds[int(keep):]:
        if m["commit"] not in protect:
            print(m["commit"])


def cmd_refresh(conf, gp, slug):
    g = load_conf(conf)[slug]
    save_status(gp, slug, load_status(gp, slug, g))


def cmd_record_request(conf, gp, slug, req_id, action, commit, at, ok, message):
    g = load_conf(conf)[slug]
    st = load_status(gp, slug, g)
    st["done_requests"] = ([{
        "id": req_id, "action": action, "commit": commit or None, "at": at or None,
        "done_at": now_iso(), "ok": ok == "1", "message": message,
    }] + st["done_requests"])[:DONE_KEEP]
    save_status(gp, slug, st)


def cmd_parse_request(conf, path):
    """Validates one request file. Prints 'id<TAB>action<TAB>slug<TAB>commit<TAB>at'.
    Exit 5 = invalid, with the reason on stdout as 'invalid<TAB>slug-or-empty<TAB>reason'."""
    games = load_conf(conf)

    def bad(reason, slug=""):
        print(f"invalid\t{slug}\t{reason}")
        sys.exit(5)

    try:
        st = os.lstat(path)
    except OSError as e:
        bad(f"cannot stat: {e}")
    if not os.path.isfile(path) or os.path.islink(path):
        bad("not a regular file")
    if st.st_size > REQUEST_MAX_BYTES:
        bad("request file too big")
    try:
        with open(path, encoding="utf-8") as f:
            r = json.load(f)
    except (OSError, ValueError) as e:
        bad(f"not JSON: {e}")
    if not isinstance(r, dict):
        bad("not a JSON object")
    slug = r.get("slug")
    if not isinstance(slug, str) or slug not in games:
        bad("unknown game", slug if isinstance(slug, str) and SLUG_RE.match(slug) else "")
    action = r.get("action")
    if action not in ACTIONS:
        bad("unknown action", slug)
    commit = r.get("commit")
    if action == "make-live":
        if not isinstance(commit, str) or not COMMIT_RE.match(commit):
            bad("make-live needs a commit (hex)", slug)
    else:
        commit = ""
    req_id = r.get("id")
    if not isinstance(req_id, str) or not re.match(r"^[A-Za-z0-9._-]{1,100}$", req_id):
        req_id = os.path.basename(path)[:-5]
    at = r.get("at") if isinstance(r.get("at"), str) and len(r.get("at")) <= 40 else ""
    print("\t".join([req_id, action, slug, commit, at]))


def main(argv):
    if len(argv) < 2:
        die("usage: games_state.py <command> ...")
    cmd, a = argv[1], argv[2:]
    table = {
        "conf-slugs": (cmd_conf_slugs, 1),
        "conf-get": (cmd_conf_get, 3),
        "write-manifest": (cmd_write_manifest, 5),
        "record-build": (cmd_record_build, 7),
        "get": (cmd_get, 4),
        "manifest-field": (cmd_manifest_field, 2),
        "set-waiting": (cmd_set_waiting, 5),
        "make-live": (cmd_make_live, 4),
        "rollback-target": (cmd_rollback_target, 3),
        "prune-list": (cmd_prune_list, 4),
        "refresh": (cmd_refresh, 3),
        "record-request": (cmd_record_request, 9),
        "parse-request": (cmd_parse_request, 2),
    }
    if cmd == "verify-files":
        if len(a) != 2:
            die("usage: verify-files <folder> <max_bytes>")
        sys.exit(verify_files(a[0], int(a[1])))
    if cmd not in table:
        die(f"unknown command {cmd}")
    fn, n = table[cmd]
    if len(a) != n:
        die(f"{cmd} takes {n} arguments, got {len(a)}")
    fn(*a)


if __name__ == "__main__":
    main(sys.argv)
