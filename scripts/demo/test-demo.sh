#!/usr/bin/env bash
# End-to-end test of the demo guest scripts, offline:
#   1. a local stub of the Commons API (8 CC BY titles, 1 CC BY-SA, 1 without a licence)
#      serving small generated Ogg files; fetch-tracks.sh runs against it;
#   2. a real forge-server on a fresh local Postgres database with a temp storage dir;
#      seed-guest.sh, then remove-guest.sh, run against it.
#   scripts/demo/test-demo.sh
# Needs: python3, curl, ffmpeg, ffprobe, Postgres 16 running locally (service postgresql
# start) with role forge / forge_dev_password, root (to recreate the forge database as the
# postgres OS user), and a built server (cd server/build && make -j4 forge-server).
# WARNING: drops and recreates the local database "forge" when it has any users.
# The bash -c '...' checks below get their values as "$1" "$2" on purpose.
# shellcheck disable=SC2016
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
DEMO=$REPO/scripts/demo
SERVER_BIN=$REPO/server/build/forge-server
T=$(mktemp -d /tmp/forge-demo-test.XXXXXX)
STUB_PID='' SERVER_PID=''
cleanup() {
  local rc=$?
  # wait reports the killed child's 143; that is not the test's result.
  [[ -n $SERVER_PID ]] && kill "$SERVER_PID" 2>/dev/null && { wait "$SERVER_PID" 2>/dev/null || true; }
  [[ -n $STUB_PID ]] && kill "$STUB_PID" 2>/dev/null && { wait "$STUB_PID" 2>/dev/null || true; }
  if [[ -z ${KEEP:-} ]]; then rm -rf "$T"; else echo "kept $T"; fi
  exit "$rc"
}
trap cleanup EXIT

PASS=0 FAIL=0
ok() { echo "  ok    $*"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL  $*"; FAIL=$((FAIL + 1)); }
check() {  # DESC CMD...
  local d=$1; shift
  if "$@"; then ok "$d"; else bad "$d"; fi
}
eq() { [[ $1 == "$2" ]] || { echo "        got '$1', want '$2'"; return 1; }; }
py() { python3 -I "$@"; }
free_port() { py -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }

for tool in python3 curl ffmpeg ffprobe psql; do
  command -v "$tool" >/dev/null || { echo "missing tool: $tool" >&2; exit 1; }
done
[[ -x $SERVER_BIN ]] || { echo "build the server first: cd server/build && make -j4 forge-server" >&2; exit 1; }

# ── 1. Commons stub ───────────────────────────────────────────────────────
echo "== Commons API stub"
mkdir -p "$T/stub-bin" "$T/stub-data/files"
i=0
while IFS= read -r line; do
  [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
  ffmpeg -nostdin -v error -f lavfi -i "sine=frequency=$((300 + 40 * i)):duration=3" -c:a libvorbis -q:a 2 "$T/stub-data/files/$i.ogg"
  i=$((i + 1))
done < "$DEMO/tracks.txt"
echo "  generated $i Ogg files"

cat > "$T/stub-bin/stub.py" <<'PY'
"""Fake Commons API: one JSON answer per title in tracks.txt, and the Ogg files."""
import http.server, json, os, sys, urllib.parse

tracks_txt, data_dir, port_file, ua_file = sys.argv[1:5]
titles = [l.strip() for l in open(tracks_txt, encoding="utf-8")
          if l.strip() and not l.lstrip().startswith("#")]
# Licence forms vary on purpose: all of the first 8 must count as plain CC BY.
LIC = ["CC BY 3.0", "CC BY 4.0", "CC-BY-3.0", "cc by 3.0", "CC BY 3.0", "CC BY 4.0", "CC BY 3.0", "CC BY 3.0"]

class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        with open(ua_file, "a", encoding="utf-8") as f:
            f.write(self.headers.get("User-Agent", "") + "\n")
        u = urllib.parse.urlparse(self.path)
        base = "http://127.0.0.1:%d" % self.server.server_port
        if u.path.startswith("/files/"):
            p = os.path.join(data_dir, "files", os.path.basename(u.path))
            if not os.path.isfile(p):
                return self.send(404, b"no", "text/plain")
            return self.send(200, open(p, "rb").read(), "application/ogg")
        if u.path != "/w/api.php":
            return self.send(404, b"no", "text/plain")
        q = urllib.parse.parse_qs(u.query)
        assert q["action"] == ["query"] and q["prop"] == ["imageinfo"], q
        assert q["iiprop"] == ["url|size|mime|extmetadata"], q
        title = q["titles"][0]
        if title not in titles:
            ans = {"query": {"pages": {"-1": {"ns": 6, "title": title, "missing": ""}}}}
            return self.send(200, json.dumps(ans).encode(), "application/json")
        i = titles.index(title)
        f = os.path.join(data_dir, "files", "%d.ogg" % i)
        meta = {
            "Artist": {"value": '<a href="//commons.wikimedia.org/wiki/User:Example" title="User:Example">Kevin&nbsp;MacLeod</a>'},
            "LicenseUrl": {"value": "https://creativecommons.org/licenses/by/3.0"},
        }
        if i < 8:
            meta["LicenseShortName"] = {"value": LIC[i]}
        elif i == 8:
            meta["LicenseShortName"] = {"value": "CC BY-SA 3.0"}
            meta["LicenseUrl"] = {"value": "https://creativecommons.org/licenses/by-sa/3.0"}
        else:
            del meta["LicenseUrl"]  # no licence at all
        page = {"pageid": 1000 + i, "ns": 6, "title": title, "imageinfo": [{
            "size": os.path.getsize(f), "mime": "application/ogg",
            "url": "%s/files/%d.ogg" % (base, i),
            "descriptionurl": "%s/wiki/%s" % (base, urllib.parse.quote(title.replace(" ", "_"), safe=":/")),
            "extmetadata": meta}]}
        self.send(200, json.dumps({"query": {"pages": {str(1000 + i): page}}}).encode(), "application/json")

srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
with open(port_file, "w") as f:
    f.write(str(srv.server_port))
srv.serve_forever()
PY
python3 -I "$T/stub-bin/stub.py" "$DEMO/tracks.txt" "$T/stub-data" "$T/stub.port" "$T/stub.ua" &
STUB_PID=$!
for _ in $(seq 50); do [[ -s $T/stub.port ]] && break; sleep 0.1; done
STUB_PORT=$(cat "$T/stub.port")
echo "  stub on 127.0.0.1:$STUB_PORT"

# ── 2. fetch-tracks.sh ────────────────────────────────────────────────────
echo "== fetch-tracks.sh against the stub"
TRACKS=$T/tracks
set +e
COMMONS_API="http://127.0.0.1:$STUB_PORT/w/api.php" COMMONS_DELAY=0 \
  "$DEMO/fetch-tracks.sh" "$TRACKS" > "$T/fetch.log" 2>&1
rc=$?
set -e
sed 's/^/  | /' "$T/fetch.log"
check "fetch-tracks.sh exits 0" eq "$rc" 0
check "summary says 8 accepted, 2 rejected" grep -q 'summary: 8 accepted, 2 rejected' "$T/fetch.log"
check "Snowdrop rejected as share-alike" grep -q 'REJECT File:MacLeod, Kevin - Snowdrop.ogg: share-alike licence (CC BY-SA 3.0)' "$T/fetch.log"
check "Waterford rejected for no licence" grep -q "REJECT File:MacLeod, Kevin - Waterford.ogg: no licence in the file's metadata" "$T/fetch.log"
check "8 mp3 files written" eq "$(find "$TRACKS" -name '*.mp3' | wc -l)" 8
check "User-Agent sent on every request" eq "$(sort -u "$T/stub.ua")" "forge-demo-seed/1.0 (self-hosted; contact via repo)"
tags() { ffprobe -v error -show_entries format_tags="$2" -of default=nw=1:nk=1 "$TRACKS/$1"; }
check "Carefree.mp3 title tag" eq "$(tags Carefree.mp3 title)" "Carefree"
check "Gymnopedie title from 'Kevin MacLeod - X'" eq "$(tags 'Erik Satie Gymnopedie No 3.mp3' title)" "Erik Satie Gymnopedie No 3"
check "artist tag" eq "$(tags Carefree.mp3 artist)" "Kevin MacLeod"
check "album tag" eq "$(tags Carefree.mp3 album)" "Forge demo (CC BY)"
check "comment tag holds licence and source" grep -q "Licence: CC BY 3.0 (https://creativecommons.org/licenses/by/3.0). Source: http://127.0.0.1:$STUB_PORT/wiki/File:Kevin_MacLeod_-_Carefree.ogg" <(tags Carefree.mp3 comment)
check "mp3 codec" eq "$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name -of csv=p=0 "$TRACKS/Carefree.mp3")" mp3
check "every mp3 starts with an ID3v2 tag" bash -c 'for f in "$1"/*.mp3; do [[ $(head -c3 "$f") == ID3 ]] || exit 1; done' _ "$TRACKS"
check "CREDITS.md has 8 track lines" eq "$(grep -c '^- "' "$TRACKS/CREDITS.md")" 8
check "CREDITS.md header names CC BY" grep -q 'used under the Creative Commons Attribution licence (CC BY)' "$TRACKS/CREDITS.md"
check "CREDITS.md TASL line (artist HTML stripped)" grep -qF -e "- \"Carefree\" by Kevin MacLeod, from [Wikimedia Commons](http://127.0.0.1:$STUB_PORT/wiki/File:Kevin_MacLeod_-_Carefree.ogg), licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0)." "$TRACKS/CREDITS.md"
check "CREDITS.md leaves out rejected tracks" bash -c '! grep -qE "Snowdrop|Waterford" "$1"' _ "$TRACKS/CREDITS.md"
check "fetch-tracks.sh refuses a non-empty OUT_DIR" bash -c '! COMMONS_DELAY=0 "$1" "$2" >/dev/null 2>&1' _ "$DEMO/fetch-tracks.sh" "$TRACKS"
echo "File:Nope.ogg" > "$T/nope.txt"
set +e
COMMONS_API="http://127.0.0.1:$STUB_PORT/w/api.php" COMMONS_DELAY=0 TRACKS_LIST=$T/nope.txt \
  "$DEMO/fetch-tracks.sh" "$T/none" > "$T/fetch-none.log" 2>&1
rc=$?
set -e
check "zero accepted exits non-zero, says why" bash -c '[[ $1 != 0 ]] && grep -q "no such file on Commons" "$2"' _ "$rc" "$T/fetch-none.log"

# ── 3. Forge server on a fresh database ───────────────────────────────────
echo "== forge-server"
service postgresql start >/dev/null 2>&1 || true
for _ in $(seq 30); do pg_isready -q -h localhost && break; sleep 0.5; done
export PGPASSWORD=forge_dev_password
users=$(psql -XAt -h localhost -U forge -d forge -c 'select count(*) from users' 2>/dev/null || echo missing)
if [[ $users != 0 ]]; then
  echo "  database forge has users ($users): recreating it"
  su postgres -c "psql -XqAt -v ON_ERROR_STOP=1 -c 'DROP DATABASE IF EXISTS forge' -c 'CREATE DATABASE forge OWNER forge'"
fi
PORT=$(free_port)
mkdir -p "$T/storage"
sed -e "s|^storage_path=.*|storage_path=$T/storage|" -e "s|^port=.*|port=$PORT|" \
    -e "s|^log_file=.*|log_file=$T/server.log|" -e "s|^frontend_dist_path=.*|frontend_dist_path=$T/no-frontend|" \
    -e "s|^backup_status_path=.*|backup_status_path=$T/backup-last|" -e "s|^log_level=.*|log_level=info|" \
    "$REPO/server/config/server.conf" > "$T/server.conf"
cat >> "$T/server.conf" <<EOF
migrations_path=$REPO/server/src/db/migrations
bootstrap_admin_username=demoadmin
bootstrap_admin_email=demoadmin@example.test
bootstrap_admin_password=demo-admin-pass-1
EOF
(cd "$REPO/server/build" && exec ./forge-server --config "$T/server.conf") > "$T/server.out" 2>&1 &
SERVER_PID=$!
URL=http://127.0.0.1:$PORT
for _ in $(seq 60); do curl -fsS -m 1 "$URL/api/health" 2>/dev/null | grep -q connected && break; sleep 0.5; done
check "server healthy on $URL" bash -c 'curl -fsS "$1/api/health" | grep -q connected' _ "$URL"

export FORGE_URL=$URL FORGE_ADMIN_USER=demoadmin FORGE_ADMIN_PASS=demo-admin-pass-1
export FORGE_DEMO_STATE=$T/state.json GUEST_PASSWORD=guest-demo-pass-1
A=$URL/api/v1
tok() {  # USER PASS -> access token, or nothing
  curl -sS "$A/auth/login" -H 'Content-Type: application/json' \
    --data-binary @- <<<"{\"username_or_email\":\"$1\",\"password\":\"$2\"}" \
    | py -c 'import json,sys; print(json.load(sys.stdin).get("access_token",""))'
}
get() { curl -fsS -H "Authorization: Bearer $1" "$A$2"; }

# ── 4. seed-guest.sh ──────────────────────────────────────────────────────
echo "== seed-guest.sh"
set +e
TRACKS_DIR=$TRACKS "$DEMO/seed-guest.sh" > "$T/seed.log" 2>&1
rc=$?
set -e
sed 's/^/  | /' "$T/seed.log"
check "seed-guest.sh exits 0" eq "$rc" 0
check "password not printed when given" bash -c '! grep -q "$1" "$2"' _ "$GUEST_PASSWORD" "$T/seed.log"
GT=$(tok guest "$GUEST_PASSWORD")
check "guest can log in" test -n "$GT"
GID=$(get "$GT" /users/me | py -c 'import json,sys; print(json.load(sys.stdin)["id"])')
check "guest is a member" eq "$(get "$GT" /users/me | py -c 'import json,sys; print(json.load(sys.stdin)["role"])')" member
MUSIC=$(get "$GT" /folders | py -c 'import json,sys; print(next(f["id"] for f in json.load(sys.stdin)["folders"] if f["name"]=="Music CC BY"))')
get "$GT" "/files?folder_id=$MUSIC&limit=100" > "$T/music.json"
check "music folder: 8 mp3 + CREDITS.md" eq "$(py -c 'import json,sys; print(sorted(f["mime_type"].split(";")[0] for f in json.load(open(sys.argv[1]))["files"]))' "$T/music.json")" \
  "['audio/mpeg', 'audio/mpeg', 'audio/mpeg', 'audio/mpeg', 'audio/mpeg', 'audio/mpeg', 'audio/mpeg', 'audio/mpeg', 'text/markdown']"
get "$GT" "/media/tracks?limit=100" > "$T/tracks.json"
py - "$T/tracks.json" <<'PY' | sed 's/^/  | /'
import json, sys
for t in json.load(open(sys.argv[1]))["tracks"]:
    print("%-36s %-24s %-14s %-20s %.1fs" % (t["filename"], t["title"], t["artist"], t["album"], t["duration_seconds"] or 0))
PY
check "media/tracks: 8 tracks tagged by Kevin MacLeod, album set, duration > 0" py -c '
import json, sys
t = json.load(open(sys.argv[1]))["tracks"]
assert len(t) == 8, len(t)
assert all(x["artist"] == "Kevin MacLeod" and x["album"] == "Forge demo (CC BY)" and (x["duration_seconds"] or 0) > 2 for x in t)
assert {x["title"] for x in t} >= {"Carefree", "Erik Satie Gymnopedie No 3", "Winner Winner"}' "$T/tracks.json"
FIRST=$(py -c 'import json,sys; print(json.load(open(sys.argv[1]))["tracks"][0]["file_id"])' "$T/tracks.json")
check "metadata endpoint has the title" bash -c 'curl -fsS -H "Authorization: Bearer $1" "$2/media/$3/metadata" | grep -q "\"title\""' _ "$GT" "$A" "$FIRST"
check "playlist 'Demo mix' with 8 tracks" py -c '
import json, sys, urllib.request
pl = [p for p in json.load(sys.stdin) if p["name"] == "Demo mix"]
assert len(pl) == 1 and pl[0]["track_count"] == 8, pl' < <(get "$GT" /playlists)
check "3 notes" eq "$(get "$GT" /notes | py -c 'import json,sys; print(sorted(n["title"] for n in json.load(sys.stdin)["notes"]))')" \
  "['Shopping list', 'Things to try', 'Welcome to Forge']"
check "checklist note has tasks" bash -c 'curl -fsS -H "Authorization: Bearer $1" "$2/notes" | grep -q "\- \[ \] Play"' _ "$GT" "$A"
check "project 'Forge demo' public with tags" py -c '
import json, sys
p = [p for p in json.load(sys.stdin)["projects"] if p["title"] == "Forge demo"]
assert len(p) == 1 and p[0]["is_public"] and "demo" in p[0]["tags"], p' < <(get "$GT" "/projects?owner_id=$GID")
SAMPLE=$(get "$GT" /folders | py -c 'import json,sys; print(next(f["id"] for f in json.load(sys.stdin)["folders"] if f["name"]=="Sample files"))')
check "sample folder: README.md, hello.txt, 2 PNGs" eq "$(get "$GT" "/files?folder_id=$SAMPLE" | py -c 'import json,sys; print(sorted(f["filename"] for f in json.load(sys.stdin)["files"]))')" \
  "['README.md', 'hello.txt', 'mandelbrot.png', 'test-pattern.png']"
check "state file written, mode 600" bash -c '[[ $(stat -c %a "$1") == 600 ]] && grep -q "\"guest_id\": $2" "$1"' _ "$FORGE_DEMO_STATE" "$GID"

set +e
"$DEMO/seed-guest.sh" > "$T/seed2.log" 2>&1; rc=$?
set -e
check "second run without --reuse refuses" bash -c '[[ $1 != 0 ]] && grep -q "run scripts/demo/remove-guest.sh first\|Run scripts/demo/remove-guest.sh first" "$2"' _ "$rc" "$T/seed2.log"
set +e
TRACKS_DIR=$TRACKS "$DEMO/seed-guest.sh" --reuse > "$T/seed3.log" 2>&1; rc=$?
set -e
check "--reuse run exits 0" eq "$rc" 0
check "--reuse adds no duplicates" bash -c '
  [[ $(curl -fsS -H "Authorization: Bearer $1" "$2/files?folder_id=-1&limit=100" | python3 -I -c "import json,sys; print(len(json.load(sys.stdin)[\"files\"]))") == 13 ]] &&
  [[ $(curl -fsS -H "Authorization: Bearer $1" "$2/notes" | python3 -I -c "import json,sys; print(len(json.load(sys.stdin)[\"notes\"]))") == 3 ]]' _ "$GT" "$A"

# ── 5. remove-guest.sh ────────────────────────────────────────────────────
echo "== remove-guest.sh"
echo "  storage before: $(find "$T/storage" -type f | wc -l) file(s) on disk"
find "$T/storage" -type f | sed "s|$T/storage/||" | sort | sed 's/^/  | /'
set +e
"$DEMO/remove-guest.sh" --yes > "$T/remove1.log" 2>&1; rc=$?
set -e
sed 's/^/  | /' "$T/remove1.log"
check "remove exits 0" eq "$rc" 0
check "all guest files removed from disk" eq "$(find "$T/storage" -type f | wc -l)" 0
AT=$(tok demoadmin demo-admin-pass-1)
check "guest notes/projects/playlists/files gone (db)" eq "$(PGPASSWORD=forge_dev_password psql -XAt -h localhost -U forge -d forge -c "select (select count(*) from notes where owner_id=$GID)+(select count(*) from projects where owner_id=$GID)+(select count(*) from playlists where owner_id=$GID)+(select count(*) from files where owner_id=$GID)+(select count(*) from folders where owner_id=$GID)")" 0
check "guest user gone" eq "$(get "$AT" "/admin/users?search=guest" | py -c 'import json,sys; print(len([u for u in json.load(sys.stdin)["items"] if u["username"]=="guest"]))')" 0
check "invite gone" eq "$(get "$AT" /invites | py -c 'import json,sys; print(len(json.load(sys.stdin)["items"]))')" 0
check "state file removed" test ! -e "$FORGE_DEMO_STATE"
set +e
"$DEMO/remove-guest.sh" --yes > "$T/remove3.log" 2>&1; rc=$?
set -e
check "third run: nothing to do, exit 0" bash -c '[[ $1 == 0 ]] && grep -q "nothing to do" "$2"' _ "$rc" "$T/remove3.log"
check "server log has no password" bash -c '! grep -q -e "$1" -e "$2" "$3"' _ "$GUEST_PASSWORD" "$FORGE_ADMIN_PASS" "$T/server.log"

echo
echo "== $PASS passed, $FAIL failed"
(( FAIL == 0 ))
