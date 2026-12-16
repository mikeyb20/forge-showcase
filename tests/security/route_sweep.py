#!/usr/bin/env python3
"""Route sweep: call every Forge API route as a guest and as another member,
looking for other users' data (IDOR) and missing auth.

Security audit lane L6. Run against a THROWAWAY test server, never the live one:
it creates data as `alice` and then tries to read, change and delete it as `bob`.

    python3 tests/security/route_sweep.py --base http://127.0.0.1:18080 \
        --alice alice:PASS --bob bob:PASS [--admin admin1:PASS] [--json out.json]

Routes are read from server/src/**/*.cpp (router.get/post/... calls), so new
routes are covered without editing this file. A route ends up in one of:
  LEAK     guest or bob got a 2xx that contains alice's marker, or a 2xx on a
           byte route (stream/download/thumbnail/cover) for alice's object
  WRITE    bob got a 2xx changing or deleting alice's object
  OPEN     guest got a 2xx on a route not in PUBLIC_OK
  ADMIN    bob (member) got a 2xx on an admin-only route
  ok       refused or returned nothing of alice's
Exit status 1 when any LEAK/WRITE/OPEN/ADMIN is found.
"""
import argparse
import json
import os
import re
import secrets
import sys
import urllib.error
import urllib.request
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, "server", "src")
ROUTE_RE = re.compile(r'router\.(get|post|put|patch|del)\(\s*"([^"]+)"')

# Routes a guest may reach on purpose. Anything else answering 2xx to a guest is OPEN.
PUBLIC_OK = {
    ("GET", "/api/health"), ("GET", "/readyz"), ("GET", "/downloads"),
    ("GET", "/downloads/:name"), ("POST", "/api/v1/auth/login"),
    ("POST", "/api/v1/auth/signup"), ("POST", "/api/v1/auth/refresh"),
    ("GET", "/api/v1/invites/validate"), ("GET", "/api/v1/files/shared/:token"),
    ("GET", "/storage/avatars/:filename"), ("GET", "/ws"),
}
BYTE_ROUTES = ("/stream", "/download", "/thumbnail", "/cover", "/visual", "/shared/")
# Members must never get 2xx here.
ADMIN_PREFIXES = ("/api/v1/admin/", "/api/v1/dashboard/stats", "/api/v1/assistant/settings", "/api/v1/assistant/storage-map",
                  "/api/v1/assistant/local-models", "/api/v1/assistant/usage")
# Calls that would break the sweep itself (log bob out, hang on upgrade, mint tokens).
SKIP = {("POST", "/api/v1/auth/logout"), ("GET", "/ws"), ("PUT", "/api/v1/users/me/password"),
        ("POST", "/api/v1/assistant"), ("POST", "/api/v1/admin/github/repo/import"),
        ("POST", "/api/v1/admin/automation/check")}


def load_routes():
    routes = set()
    for d, _, files in os.walk(SRC):
        for f in files:
            if f.endswith(".cpp"):
                with open(os.path.join(d, f), encoding="utf-8") as fh:
                    for m, p in ROUTE_RE.findall(fh.read()):
                        routes.add(("DELETE" if m == "del" else m.upper(), p))
    return sorted(routes, key=lambda r: (r[0] == "DELETE", r[0] != "GET", r[1]))


class Client:
    def __init__(self, base, token=None):
        self.base, self.token = base.rstrip("/"), token

    def call(self, method, path, body=None, raw=None, ctype=None):
        headers = {}
        data = None
        if raw is not None:
            data, headers["Content-Type"] = raw, ctype
        elif body is not None:
            data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
        elif method in ("POST", "PUT", "PATCH"):
            data, headers["Content-Type"] = b"{}", "application/json"
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()
        except Exception as e:  # timeouts, resets
            return 0, str(e).encode()


def login(base, cred):
    user, pw = cred.split(":", 1)
    st, body = Client(base).call("POST", "/api/v1/auth/login", {"username_or_email": user, "password": pw})
    if st != 200:
        sys.exit(f"login {user} failed: {st} {body[:200]!r}")
    j = json.loads(body)
    tok = j.get("access_token") or j.get("data", {}).get("access_token")
    uid = (j.get("user") or j.get("data", {}).get("user") or {}).get("id")
    return Client(base, tok), uid


def first_id(body, *keys):
    try:
        j = json.loads(body)
    except ValueError:
        return None
    stack = [j]
    while stack:
        cur = stack.pop()
        if isinstance(cur, dict):
            for k in keys:
                if k in cur and isinstance(cur[k], (int, str)):
                    return cur[k]
            stack.extend(cur.values())
        elif isinstance(cur, list):
            stack.extend(cur)
    return None


def seed(alice, alice_id, bob_id, marker, log):
    """Create one of everything as alice. Returns {route-prefix: {param: value}}."""
    ids = {}

    def make(name, method, path, body=None, key="id", **kw):
        st, b = alice.call(method, path, body, **kw)
        v = first_id(b, key) if 200 <= st < 300 else None
        log.append(f"seed {name}: {st} -> {v}")
        return v

    boundary = "sweep" + secrets.token_hex(8)
    def multipart(fname, ctype, content):
        return (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{fname}\"\r\n"
                f"Content-Type: {ctype}\r\n\r\n").encode() + content + f"\r\n--{boundary}--\r\n".encode()
    mp = f"multipart/form-data; boundary={boundary}"
    file_id = make("file", "POST", "/api/v1/files/upload",
                   raw=multipart(f"{marker}.txt", "text/plain", marker.encode()), ctype=mp)
    # 1x1 PNG so image routes have something real.
    png = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de"
                        "0000000c4944415408d763f8ffff3f0005fe02fe0dc8f1c20000000049454e44ae426082")
    img_id = make("image", "POST", "/api/v1/files/upload",
                  raw=multipart(f"{marker}.png", "image/png", png), ctype=mp)
    folder_id = make("folder", "POST", "/api/v1/folders", {"name": marker})
    playlist_id = make("playlist", "POST", "/api/v1/playlists", {"name": marker})
    note_id = make("note", "POST", "/api/v1/notes", {"title": marker, "content": marker, "body": marker})
    todo_id = make("todo", "POST", "/api/v1/todos", {"text": marker})
    event_id = make("event", "POST", "/api/v1/events",
                    {"title": marker, "start_local": "2027-01-05T10:00:00", "end_local": "2027-01-05T11:00:00",
                     "timezone": "America/Toronto"})
    project_id = make("project", "POST", "/api/v1/projects", {"title": marker, "description_md": marker, "is_public": False})
    # Projects default to is_public=true; a second, default project shows what a
    # guest can read when the owner does nothing.
    make("default project", "POST", "/api/v1/projects", {"title": "default-" + marker})
    channel_id = make("channel", "POST", "/api/v1/chat/channels",
                      {"name": "c" + marker[-10:].lower(), "description": marker, "is_private": True,
                       "type": "private"})
    msg_id = None
    if channel_id:
        msg_id = make("message", "POST", f"/api/v1/chat/channels/{channel_id}/messages", {"content": marker})
    rss_id = make("rss", "POST", "/api/v1/dashboard/rss", {"url": "http://127.0.0.1:9/" + marker})
    token_id = make("api token", "POST", "/api/v1/tokens", {"name": marker, "scopes": ["notes:read"]})
    conv_id = make("conversation", "POST", "/api/v1/assistant/conversations", {"title": marker})
    share_tok = None
    if file_id:
        st, b = alice.call("POST", f"/api/v1/files/{file_id}/share", {"expires_in_hours": 1})
        share_tok = first_id(b, "token", "share_token")
        log.append(f"seed share: {st} -> {share_tok}")
    upload_id = make("chunked upload", "POST", "/api/v1/files/upload/init",
                     {"filename": marker + ".bin", "total_size": 10, "mime_type": "application/octet-stream"},
                     key="upload_id")
    alice.call("PUT", "/api/v1/me/ui-prefs/sweep", {"value": marker})
    if playlist_id and file_id:
        alice.call("POST", f"/api/v1/playlists/{playlist_id}/tracks", {"file_id": file_id})

    def put(prefix, **params):
        ids[prefix] = {k: str(v) for k, v in params.items() if v is not None}
    put("/api/v1/files/upload/", upload_id=upload_id)
    put("/api/v1/files/shared/", token=share_tok)
    put("/api/v1/files/", id=file_id)
    put("/api/v1/images", id=img_id)
    put("/api/v1/folders/", id=folder_id, user_id=bob_id)
    put("/api/v1/playlists/", id=playlist_id, file_id=file_id)
    put("/api/v1/media/", id=file_id)
    put("/api/v1/notes/", id=note_id)
    put("/api/v1/todos/", id=todo_id)
    put("/api/v1/events/", id=event_id)
    put("/api/v1/projects/", id=project_id, file_id=file_id)
    put("/api/v1/chat/channels/", id=channel_id, msgId=msg_id, userId=alice_id)
    put("/api/v1/dashboard/rss/", id=rss_id)
    put("/api/v1/tokens/", id=token_id)
    put("/api/v1/assistant/conversations/", id=conv_id)
    put("/api/v1/users/", id=alice_id)
    put("/api/v1/admin/users/", id=alice_id)
    put("/api/v1/me/ui-prefs/", key="sweep")
    put("/api/v1/public/users/", username="alice")
    put("/api/v1/covers/", type="album", key=marker)
    return ids, {"file": file_id, "note": note_id, "playlist": playlist_id, "event": event_id,
                 "project": project_id, "todo": todo_id, "folder": folder_id}


def fill(path, ids):
    params = re.findall(r":([A-Za-z_]+)", path)
    if not params:
        return path, False
    best = None
    for prefix, vals in ids.items():
        if path.startswith(prefix) and (best is None or len(prefix) > len(best)):
            best = prefix
    vals = ids.get(best, {})
    out = path
    for p in params:
        v = vals.get(p)
        if v is None:
            return None, True
        out = out.replace(":" + p, v, 1)
    return out, True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:18080")
    ap.add_argument("--alice", required=True)
    ap.add_argument("--bob", required=True)
    ap.add_argument("--json")
    a = ap.parse_args()

    alice, alice_id = login(a.base, a.alice)
    bob, bob_id = login(a.base, a.bob)
    guest = Client(a.base)
    marker = "ALICESECRET" + uuid.uuid4().hex[:12].upper()
    log = []
    ids, objs = seed(alice, alice_id, bob_id, marker, log)
    print("\n".join(log))

    results = []
    routes = load_routes()
    for method, route in routes:
        if (method, route) in SKIP:
            continue
        path, has_param = fill(route, ids)
        if path is None:
            results.append({"route": f"{method} {route}", "verdict": "untested", "why": "no seed id"})
            continue
        is_admin = route.startswith(ADMIN_PREFIXES)
        for who, cli in (("guest", guest), ("bob", bob)):
            st, body = cli.call(method, path)
            ok2xx = 200 <= st < 300
            verdict, why = "ok", ""
            if ok2xx and marker.encode() in body and "/shared/" in route:
                verdict = "ok"  # a share link is meant to be readable by anyone holding it
            elif ok2xx and marker.encode() in body:
                verdict, why = "LEAK", "alice's marker in response"
            elif ok2xx and has_param and method == "GET" and any(s in route for s in BYTE_ROUTES) \
                    and "/shared/" not in route and "/public/" not in route:
                verdict, why = "LEAK", "bytes of alice's object"
            elif ok2xx and has_param and method != "GET" and not route.startswith(("/api/v1/me/", "/api/v1/covers/")):
                verdict, why = "WRITE", f"{who} changed alice's object"
            elif ok2xx and who == "guest" and (method, route) not in PUBLIC_OK:
                verdict, why = "OPEN", "guest got 2xx"
            elif ok2xx and who == "bob" and is_admin:
                verdict, why = "ADMIN", "member got 2xx on admin route"
            results.append({"route": f"{method} {route}", "who": who, "status": st, "verdict": verdict,
                            "why": why, "body": body[:160].decode("utf-8", "replace") if verdict != "ok" else ""})

    # Cross-references: bob puts alice's ids inside his OWN objects, then reads
    # them back. Catches "only checks the id exists" bugs (playlist tracks etc.).
    fid = objs.get("file")
    if fid:
        refs = []
        st, b = bob.call("POST", "/api/v1/playlists", {"name": "bob-xref"})
        pl = first_id(b, "id")
        if pl:
            refs.append(("POST /api/v1/playlists/:id/tracks", "POST", f"/api/v1/playlists/{pl}/tracks",
                         {"file_id": int(fid)}, f"/api/v1/playlists/{pl}"))
        st, b = bob.call("POST", "/api/v1/projects", {"title": "bob-xref", "is_public": False})
        pj = first_id(b, "id")
        if pj:
            refs.append(("POST /api/v1/projects/:id/files", "POST", f"/api/v1/projects/{pj}/files",
                         {"file_id": int(fid)}, f"/api/v1/projects/{pj}"))
        st, b = bob.call("POST", "/api/v1/projects", {"title": "bob-cover", "is_public": False})
        pj2 = first_id(b, "id")
        if pj2:
            refs.append(("PUT /api/v1/projects/:id/cover", "PUT", f"/api/v1/projects/{pj2}/cover",
                         {"file_id": int(fid)}, f"/api/v1/projects/{pj2}"))
        for label, m, path, body, readback in refs:
            st, _ = bob.call(m, path, body)
            st2, b2 = bob.call("GET", readback)
            leaked = 200 <= st < 300 and marker.encode() in b2
            results.append({"route": label, "who": "bob", "status": st,
                            "verdict": "LEAK" if leaked else "ok",
                            "why": "alice's file details via bob's own object" if leaked else "",
                            "body": b2[:160].decode("utf-8", "replace") if leaked else ""})

    # Bob writes INTO alice's folder (upload, new sub-folder, move his own file there).
    folder = objs.get("folder")
    if folder:
        st, _ = bob.call("POST", "/api/v1/folders", {"name": "bob-in-alice", "parent_folder_id": int(folder)})
        results.append({"route": "POST /api/v1/folders (parent = alice's folder)", "who": "bob", "status": st,
                        "verdict": "WRITE" if 200 <= st < 300 else "ok", "why": "folder inside alice's folder"
                        if 200 <= st < 300 else "", "body": ""})
        boundary = "x" + secrets.token_hex(6)
        raw = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"folder_id\"\r\n\r\n{folder}\r\n"
               f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"b.txt\"\r\n"
               f"Content-Type: text/plain\r\n\r\nbob\r\n--{boundary}--\r\n").encode()
        st, b = bob.call("POST", "/api/v1/files/upload", raw=raw, ctype=f"multipart/form-data; boundary={boundary}")
        landed = 200 <= st < 300 and str(first_id(b, "folder_id")) == str(folder)
        results.append({"route": "POST /api/v1/files/upload (folder_id = alice's)", "who": "bob", "status": st,
                        "verdict": "WRITE" if landed else "ok", "why": "file inside alice's folder" if landed
                        else "", "body": ""})
        st, b = bob.call("POST", "/api/v1/files/upload", raw=raw.replace(
            f"name=\"folder_id\"\r\n\r\n{folder}".encode(), b"name=\"folder_id\"\r\n\r\n0"),
            ctype=f"multipart/form-data; boundary={boundary}")
        bob_file = first_id(b, "id")
        if bob_file:
            st, _ = bob.call("PATCH", f"/api/v1/files/{bob_file}", {"folder_id": int(folder)})
            results.append({"route": "PATCH /api/v1/files/:id (move into alice's folder)", "who": "bob",
                            "status": st, "verdict": "WRITE" if 200 <= st < 300 else "ok",
                            "why": "moved into alice's folder" if 200 <= st < 300 else "", "body": ""})

    # Did alice's objects survive bob's writes?
    gone = []
    for kind, oid in objs.items():
        if oid is None:
            continue
        p = {"file": "/api/v1/files/", "note": "/api/v1/notes/", "playlist": "/api/v1/playlists/",
             "event": "/api/v1/events/", "project": "/api/v1/projects/", "folder": "/api/v1/folders/"}.get(kind)
        if p:
            st, _ = alice.call("GET", f"{p}{oid}")
            if st != 200:
                gone.append(f"{kind} {oid} -> {st}")

    bad = [r for r in results if r["verdict"] not in ("ok", "untested")]
    untested = sorted({r["route"] for r in results if r["verdict"] == "untested"})
    tested = sorted({r["route"] for r in results if r["verdict"] != "untested"})
    print(f"\nroutes: {len(routes)} found, {len(tested)} called, {len(untested)} untested, "
          f"{len(SKIP)} skipped on purpose")
    for r in bad:
        print(f"{r['verdict']:6} {r['who']:5} {r['status']} {r['route']}  {r['why']}  {r['body'][:100]!r}")
    if untested:
        print("untested (no seed id):", ", ".join(untested))
    if gone:
        print("alice's objects missing after sweep:", ", ".join(gone))
    if a.json:
        with open(a.json, "w") as fh:
            json.dump({"marker": marker, "seed": log, "results": results, "gone": gone}, fh, indent=1)
    sys.exit(1 if bad or gone else 0)


if __name__ == "__main__":
    main()
