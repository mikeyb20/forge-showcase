#!/usr/bin/env bash
# Create the shared demo guest account and give it music and sample content
# (docs/hosting-homebox.md, "Demo guest"; dry run in docs/demo-dry-run.md).
#   scripts/demo/seed-guest.sh            create user "guest" and seed it
#   scripts/demo/seed-guest.sh --reuse    guest exists already: log in as it (GUEST_PASSWORD)
#                                         and add whatever is missing
# Runs against FORGE_URL (default http://127.0.0.1:8080) as an admin: FORGE_ADMIN_USER and
# FORGE_ADMIN_PASS, or it asks. The guest password is GUEST_PASSWORD, or a random one that
# is printed once at the end. Passwords never go in argv or the log.
#   TRACKS_DIR        an already fetched dir from fetch-tracks.sh (default: fetch now)
#   GUEST_USERNAME    default guest; GUEST_EMAIL default <username>@demo.invalid
#   FORGE_DEMO_STATE  state file for remove-guest.sh (default ~/.forge-demo-guest.json)
# The guest is a normal member, made the only way Forge allows: an admin invite, then signup.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TAG=seed-guest
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$HERE/lib.sh"

REUSE=0
case "${1:-}" in
  "") ;;
  --reuse) REUSE=1 ;;
  -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
  *) die "unknown option $1 (use --reuse or nothing)" ;;
esac
need_tools curl python3 ffmpeg ffprobe
WORK=$(mktemp -d)
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT
GUEST_EMAIL=${GUEST_EMAIL:-$GUEST_USER@demo.invalid}
# Forge keeps only letters, digits, space, ".", "-" and "_" in folder and file names
# (FileService::sanitizeFilename), so "Music (CC BY)" would be stored as "Music CC BY".
MUSIC_FOLDER="Music CC BY"
SAMPLE_FOLDER="Sample files"
PLAYLIST="Demo mix"
PROBLEMS=()

curl -fsS -m 5 "$FORGE_URL/api/health" >/dev/null || die "Forge is not answering at $FORGE_URL/api/health"

# State for remove-guest.sh, rewritten after every step so a half-finished run can be undone.
STATE_JSON=$WORK/state.json
echo '{}' > "$STATE_JSON"
state_set() {  # KEY RAW_JSON_VALUE
  python3 -I - "$STATE_JSON" "$1" "$2" <<'PY'
import json, sys
p, k, v = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
d = json.load(open(p, encoding="utf-8"))
if isinstance(d.get(k), list) and isinstance(v, list):
    d[k] += [x for x in v if x not in d[k]]
else:
    d[k] = v
json.dump(d, open(p, "w", encoding="utf-8"), indent=2)
PY
  ( umask 077; cp "$STATE_JSON" "$STATE_FILE.tmp" && mv "$STATE_FILE.tmp" "$STATE_FILE" )
}

# ── 1. Admin ───────────────────────────────────────────────────────────────
admin_login

# ── 2. Guest account ──────────────────────────────────────────────────────
find_guest || die "could not list users"
if [[ -n $GUEST_ID && $REUSE -eq 0 ]]; then
  die "user '$GUEST_USER' already exists (id $GUEST_ID). Run scripts/demo/remove-guest.sh first, or pass --reuse with GUEST_PASSWORD set."
fi
if [[ -z $GUEST_ID && $REUSE -eq 1 ]]; then
  die "--reuse given but there is no user '$GUEST_USER'"
fi
if [[ -n $GUEST_ID ]]; then
  [[ $GUEST_ROLE == member ]] || die "'$GUEST_USER' has role '$GUEST_ROLE', not member; not touching it"
  ask_secret GUEST_PASSWORD "Password of the existing $GUEST_USER account: "
  say "reusing $GUEST_USER (id $GUEST_ID)"
  login guest "$GUEST_USER" GUEST_PASSWORD || die "could not log in as $GUEST_USER with GUEST_PASSWORD"
  # Keep what an earlier run recorded (the invite id) and add to it.
  if [[ -f $STATE_FILE ]] && python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if str(d.get("guest_id"))==sys.argv[2] else 1)' "$STATE_FILE" "$GUEST_ID" 2>/dev/null; then
    cp "$STATE_FILE" "$STATE_JSON"
  fi
  state_set forge_url "\"$FORGE_URL\""
  state_set guest_id "$GUEST_ID"
  state_set guest_username "\"$GUEST_USER\""
  GENERATED_PW=0
else
  GENERATED_PW=0
  if [[ -z ${GUEST_PASSWORD:-} ]]; then
    # Easy to type on a phone: 12 letters/digits without look-alikes, in groups of four.
    GUEST_PASSWORD=$(python3 -I -c '
import secrets
a = "abcdefghjkmnpqrstuvwxyz23456789"
s = "".join(secrets.choice(a) for _ in range(12))
print("-".join(s[i:i + 4] for i in range(0, 12, 4)))')
    GENERATED_PW=1
  fi
  (( ${#GUEST_PASSWORD} >= 8 )) || die "GUEST_PASSWORD must be at least 8 characters (server rule)"
  say "creating an invite (expires in 1 hour)"
  api_json admin POST /invites '{"expires_in_hours":1}' || die "could not create an invite"
  INVITE_ID=$(jget "$WORK/resp.json" id)
  INVITE_CODE=$(jget "$WORK/resp.json" code)
  state_set forge_url "\"$FORGE_URL\""
  state_set invite_id "$INVITE_ID"
  say "  invite $INVITE_ID"
  say "signing up '$GUEST_USER' with the invite (role member)"
  api none POST /auth/signup -H 'Content-Type: application/json' --data-binary @- <<<"$(
    S_USER=$GUEST_USER S_EMAIL=$GUEST_EMAIL S_PASS=$GUEST_PASSWORD S_CODE=$INVITE_CODE python3 -I -c '
import json, os
print(json.dumps({"username": os.environ["S_USER"], "email": os.environ["S_EMAIL"],
                  "password": os.environ["S_PASS"], "invite_code": os.environ["S_CODE"]}))')" \
    || die "signup failed; the unused invite $INVITE_ID can be deleted with remove-guest.sh"
  GUEST_ID=$(jget "$WORK/resp.json" user.id)
  set_token guest "$(jget "$WORK/resp.json" access_token)"
  state_set guest_id "$GUEST_ID"
  state_set guest_username "\"$GUEST_USER\""
  say "  created $GUEST_USER (id $GUEST_ID, role $(jget "$WORK/resp.json" user.role))"
fi

# ── Helpers that act as the guest ─────────────────────────────────────────
# folder_id NAME: id of the guest's root folder NAME, created if missing.
folder_id() {
  local id
  api guest GET /folders || return 1
  id=$(python3 -I -c '
import json, sys
d = json.load(open(sys.argv[1]))
print(next((str(f["id"]) for f in d.get("folders", []) if f.get("name") == sys.argv[2]), ""))' "$WORK/resp.json" "$1")
  if [[ -n $id ]]; then
    say "  folder \"$1\" exists (id $id)" >&2
  else
    api_json guest POST /folders "$(json_obj name "$1")" || return 1
    id=$(jget "$WORK/resp.json" id)
    say "  created folder \"$1\" (id $id)" >&2
  fi
  state_set folder_ids "[$id]"
  echo "$id"
}

# upload FOLDER_ID PATH MIME: upload one file (skipped if the folder already has that name).
# Prints the file id. The MIME type is given explicitly: Forge keys tag extraction off it.
upload() {
  local folder=$1 path=$2 mime=$3 name id
  name=$(basename "$path")
  id=$(paginate guest "/files?folder_id=$folder" files pair | python3 -I -c '
import json, sys
print(next((str(f["id"]) for f in map(json.loads, sys.stdin) if f.get("filename") == sys.argv[1]), ""))' "$name") || return 1
  if [[ -n $id ]]; then
    say "  $name already uploaded (file $id)" >&2
  else
    api guest POST /files/upload -F "file=@\"$path\";type=$mime;filename=\"$name\"" -F "folder_id=$folder" || return 1
    id=$(jget "$WORK/resp.json" id)
    say "  uploaded $name as $(jget "$WORK/resp.json" mime_type), $(jget "$WORK/resp.json" size_bytes) bytes (file $id)" >&2
  fi
  state_set file_ids "[$id]"
  echo "$id"
}

# find_titled AS PATH LISTKEY STYLE FIELD VALUE: id of the first item whose FIELD is VALUE.
find_titled() {
  paginate "$1" "$2" "$3" "$4" | python3 -I -c '
import json, sys
f, v = sys.argv[1], sys.argv[2]
print(next((str(i["id"]) for i in map(json.loads, sys.stdin) if i.get(f) == v), ""))' "$5" "$6"
}

# ── 3. Music ──────────────────────────────────────────────────────────────
TRACK_IDS=()
if [[ -n ${TRACKS_DIR:-} ]]; then
  [[ -f $TRACKS_DIR/manifest.json ]] || die "TRACKS_DIR=$TRACKS_DIR has no manifest.json from fetch-tracks.sh"
  say "using tracks already fetched in $TRACKS_DIR"
else
  TRACKS_DIR=$WORK/tracks
  say "fetching CC BY tracks from Wikimedia Commons (a few minutes)"
  "$HERE/fetch-tracks.sh" "$TRACKS_DIR" || PROBLEMS+=("no music: fetch-tracks.sh accepted no track")
fi
if [[ -f $TRACKS_DIR/manifest.json ]]; then
  say "uploading music to \"$MUSIC_FOLDER\""
  MUSIC_ID=$(folder_id "$MUSIC_FOLDER") || die "could not create the music folder"
  while IFS= read -r f; do
    if id=$(upload "$MUSIC_ID" "$TRACKS_DIR/$f" audio/mpeg); then
      TRACK_IDS+=("$id")
    else
      PROBLEMS+=("upload failed: $f")
    fi
  done < <(python3 -I -c 'import json,sys; [print(t["file"]) for t in json.load(open(sys.argv[1]))]' "$TRACKS_DIR/manifest.json")
  upload "$MUSIC_ID" "$TRACKS_DIR/CREDITS.md" text/markdown >/dev/null || PROBLEMS+=("upload failed: CREDITS.md")

  say "playlist \"$PLAYLIST\""
  PL_ID=$(find_titled guest /playlists - pair name "$PLAYLIST")
  if [[ -z $PL_ID ]]; then
    api_json guest POST /playlists "$(json_obj name "$PLAYLIST" is_shared :false)" || die "could not create the playlist"
    PL_ID=$(jget "$WORK/resp.json" id)
    say "  created playlist $PL_ID"
  else
    say "  playlist exists (id $PL_ID)"
  fi
  state_set playlist_ids "[$PL_ID]"
  added=0
  for id in "${TRACK_IDS[@]}"; do
    if api_json guest POST "/playlists/$PL_ID/tracks" "$(json_obj file_id ":$id")" 2>/dev/null; then
      added=$((added + 1))
    elif [[ $HTTP != 409 ]]; then  # 409 = already in the playlist (a --reuse run)
      PROBLEMS+=("could not add file $id to the playlist (HTTP $HTTP)")
    fi
  done
  say "  added $added track(s); playlist now has $(api guest GET "/playlists/$PL_ID" && jget "$WORK/resp.json" tracks | python3 -I -c 'import json,sys; print(len(json.load(sys.stdin)))')"
fi

# ── 4. Sample files ───────────────────────────────────────────────────────
say "sample files in \"$SAMPLE_FOLDER\""
SAMPLE_ID=$(folder_id "$SAMPLE_FOLDER") || die "could not create the sample folder"
mkdir -p "$WORK/samples"
cat > "$WORK/samples/README.md" <<'EOF'
# Welcome to Forge

Hi, and thanks for trying Forge. This is a shared demo account, so anything you add here
can be seen by the other guests, and it is all deleted after the demo. Please don't put
anything private in it.

## Things to try

- **Music**: open *Music*, play the "Demo mix" playlist, and turn on crossfade in the
  player settings. Open the **Deck** for the full-screen visualizer.
- **Files**: upload a photo from your phone, then open it on the laptop.
- **Chat**: send a message from one device and watch it arrive on the other.
- **Notes**: there are three to start with; edit the "Things to try" checklist.
- **Projects**: open "Forge demo" and look at its tags and description.
- **The phone app**: the same account works in the Forge app on Android.

The music is by Kevin MacLeod, used under CC BY; see CREDITS.md in the "Music CC BY" folder.
EOF
cat > "$WORK/samples/hello.txt" <<'EOF'
Hello from Forge.

This is a small plain-text file, here so there is something to open, download and share.
Forge keeps every upload on the server's own disk; nothing goes to a cloud service.
EOF
ffmpeg -nostdin -v error -y -f lavfi -i testsrc=size=640x360:rate=1 -frames:v 1 "$WORK/samples/test-pattern.png"
ffmpeg -nostdin -v error -y -f lavfi -i mandelbrot=size=640x480:rate=1 -frames:v 1 "$WORK/samples/mandelbrot.png"
upload "$SAMPLE_ID" "$WORK/samples/README.md" text/markdown >/dev/null || PROBLEMS+=("upload failed: README.md")
upload "$SAMPLE_ID" "$WORK/samples/hello.txt" text/plain >/dev/null || PROBLEMS+=("upload failed: hello.txt")
upload "$SAMPLE_ID" "$WORK/samples/test-pattern.png" image/png >/dev/null || PROBLEMS+=("upload failed: test-pattern.png")
upload "$SAMPLE_ID" "$WORK/samples/mandelbrot.png" image/png >/dev/null || PROBLEMS+=("upload failed: mandelbrot.png")

# ── 5. Notes ──────────────────────────────────────────────────────────────
say "notes"
note() {  # TITLE (body on stdin)
  local title=$1 body id
  body=$(cat)
  id=$(find_titled guest /notes notes cursor title "$title")
  if [[ -n $id ]]; then
    say "  note \"$title\" exists (id $id)"
  elif api_json guest POST /notes "$(json_obj title "$title" body_md "$body")"; then
    id=$(jget "$WORK/resp.json" id)
    say "  created note \"$title\" (id $id)"
  else
    PROBLEMS+=("could not create note: $title")
    return 0
  fi
  state_set note_ids "[$id]"
}
note "Welcome to Forge" <<'EOF'
# Welcome to Forge

Forge is a small, private server for a few people: files, music, chat, notes and projects,
in the browser and in the phone app. It runs on a PC at home and is reached over Tailscale,
so nothing here is on the public internet.

This guest account is shared by everyone at the demo and is **deleted afterwards**.
EOF
note "Things to try" <<'EOF'
# Things to try

- [ ] Play the "Demo mix" playlist
- [ ] Turn on crossfade and skip a track
- [ ] Open the Deck visualizer
- [ ] Upload a photo from your phone
- [ ] Send a chat message between two devices
- [ ] Tick off an item on this list
- [ ] Open the "Forge demo" project
EOF
note "Shopping list" <<'EOF'
# Shopping list

- Coffee beans
- Oat milk
- Bread
- Apples (the crunchy ones)
- Batteries for the remote
EOF

# ── 6. Project ────────────────────────────────────────────────────────────
say "project"
PROJECT_TITLE="Forge demo"
PROJ_ID=$(find_titled guest "/projects?owner_id=$GUEST_ID" projects cursor title "$PROJECT_TITLE")
if [[ -n $PROJ_ID ]]; then
  say "  project \"$PROJECT_TITLE\" exists (id $PROJ_ID)"
else
  read -r -d '' PROJECT_MD <<'EOF' || true
A short tour of what Forge does, set up for a live demo.

## What it is

- A home server written from scratch in C++, with a React web app and an Android app
- Files, music streaming, chat, notes, projects and a dashboard, for a small invited group
- Private: reached over Tailscale, with no public address

## In this demo

- **Music**: CC BY tracks by Kevin MacLeod (credits in the music folder)
- **Files**: a few sample files and whatever you upload
- **Notes** and this **project**, to show how they look
EOF
  if api_json guest POST /projects "$(json_obj title "$PROJECT_TITLE" description_md "$PROJECT_MD" \
        is_public :true tags ':["demo","music","cc-by","self-hosted"]' status active area Demo)"; then
    PROJ_ID=$(jget "$WORK/resp.json" id)
    say "  created project \"$PROJECT_TITLE\" (id $PROJ_ID, public within Forge)"
  else
    PROBLEMS+=("could not create the project")
  fi
fi
[[ -n $PROJ_ID ]] && state_set project_ids "[$PROJ_ID]"

# ── 7. Summary ────────────────────────────────────────────────────────────
state_set seeded_at "\"$(date -Is)\""
echo
say "done. State for remove-guest.sh: $STATE_FILE"
python3 -I -c '
import json, sys
d = json.load(open(sys.argv[1]))
for k in ("guest_id", "invite_id", "folder_ids", "file_ids", "playlist_ids", "note_ids", "project_ids"):
    v = d.get(k)
    n = len(v) if isinstance(v, list) else v
    print("  %-13s %s" % (k, n if not isinstance(v, list) else "%d: %s" % (n, v)))' "$STATE_FILE"
echo
echo "  Open:      $FORGE_URL  (from other devices: your https://<TSNAME> address)"
echo "  Username:  $GUEST_USER"
if (( GENERATED_PW )); then
  echo "  Password:  $GUEST_PASSWORD   (shown only now; remove-guest.sh needs it too)"
else
  echo "  Password:  the GUEST_PASSWORD you gave"
fi
if (( ${#PROBLEMS[@]} )); then
  echo
  for p in "${PROBLEMS[@]}"; do warn "$p"; done
  exit 1
fi
