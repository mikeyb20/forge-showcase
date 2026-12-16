#!/usr/bin/env bash
# Remove the demo guest made by seed-guest.sh, and everything it owns.
#   scripts/demo/remove-guest.sh                   show what will go, ask, then delete
#   scripts/demo/remove-guest.sh --yes             no question
# Runs against FORGE_URL (default http://127.0.0.1:8080) as an admin (FORGE_ADMIN_USER,
# FORGE_ADMIN_PASS, or it asks), and as the guest (GUEST_PASSWORD, or it asks).
#
# Why as the guest too: deleting a user removes their database rows (files, folders, notes,
# projects, playlists cascade), but not their uploaded files on disk; FileService leaves
# content blobs alone because SHA-256 dedup may share them. So the guest's files are
# deleted through the API first, which unlinks each blob once nothing else uses it.
#
# Needs a Forge build with migration 021: before it, a user who signed up with an invite
# could not be deleted (500). If the delete still fails, this script locks the account
# (random password) and exits 3; deploy a current build and run it again.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TAG=remove-guest
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$HERE/lib.sh"

YES=0
for a in "$@"; do
  case "$a" in
    --yes|-y) YES=1 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown option $a" ;;
  esac
done
need_tools curl python3
WORK=$(mktemp -d)
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT

curl -fsS -m 5 "$FORGE_URL/api/health" >/dev/null || die "Forge is not answering at $FORGE_URL/api/health"
admin_login

STATE_INVITE=
if [[ -f $STATE_FILE ]]; then
  STATE_INVITE=$(jget "$STATE_FILE" invite_id)
  say "state file $STATE_FILE (invite ${STATE_INVITE:-none}, guest $(jget "$STATE_FILE" guest_id))"
fi

find_guest || die "could not list users"
if [[ -n $GUEST_ID && $GUEST_ROLE != member ]]; then
  die "'$GUEST_USER' (id $GUEST_ID) has role '$GUEST_ROLE', not member; refusing to delete it"
fi
if [[ -n $GUEST_ID && $GUEST_ID == "$ADMIN_ID" ]]; then
  die "'$GUEST_USER' is the admin you logged in as; refusing"
fi

# The invite: the one the state file names, else the one the guest used.
INVITE_ID=
paginate admin /invites items pair > "$WORK/invites.jsonl" || die "could not list invites"
INVITE_ID=$(python3 -I -c '
import json, sys
inv = [json.loads(l) for l in open(sys.argv[1])]
want, gid = sys.argv[2], sys.argv[3]
hit = [i for i in inv if want and str(i["id"]) == want] or [i for i in inv if gid and str(i.get("used_by")) == gid]
print(hit[0]["id"] if hit else "")' "$WORK/invites.jsonl" "$STATE_INVITE" "$GUEST_ID")

if [[ -z $GUEST_ID && -z $INVITE_ID ]]; then
  say "no user '$GUEST_USER' and no demo invite: nothing to do"
  rm -f "$STATE_FILE"
  exit 0
fi

# ── Inventory as the guest ────────────────────────────────────────────────
HAVE_GUEST=0
: > "$WORK/files.jsonl"; : > "$WORK/folders.jsonl"; : > "$WORK/notes.jsonl"
: > "$WORK/projects.jsonl"; : > "$WORK/playlists.jsonl"
if [[ -n $GUEST_ID ]]; then
  if [[ -z ${GUEST_PASSWORD:-} && -t 0 ]]; then
    read -rsp "Password of $GUEST_USER (Enter to skip deleting its files): " GUEST_PASSWORD
    echo
  fi
  if [[ -n ${GUEST_PASSWORD:-} ]] && login guest "$GUEST_USER" GUEST_PASSWORD; then
    HAVE_GUEST=1
    paginate guest "/files?folder_id=-1" files pair > "$WORK/files.jsonl" || die "could not list the guest's files"
    api guest GET /folders || die "could not list the guest's folders"
    python3 -I -c 'import json,sys; [print(json.dumps(f)) for f in json.load(open(sys.argv[1])).get("folders", [])]' "$WORK/resp.json" > "$WORK/folders.jsonl"
    paginate guest /notes notes cursor > "$WORK/notes.jsonl" || die "could not list the guest's notes"
    paginate guest "/projects?owner_id=$GUEST_ID" projects cursor > "$WORK/projects.jsonl" || die "could not list the guest's projects"
    # GET /playlists lists only the caller's own playlists (MediaService::listPlaylists).
    paginate guest /playlists - pair > "$WORK/playlists.jsonl" || die "could not list the guest's playlists"
  else
    warn "not logged in as $GUEST_USER: any files it still has cannot be deleted first and would stay on disk"
  fi
fi

echo
say "this will be deleted from $FORGE_URL:"
if [[ -n $GUEST_ID ]]; then
  echo "  user      $GUEST_USER (id $GUEST_ID, member), with its chat messages, sessions and events"
else
  echo "  user      (none named $GUEST_USER)"
fi
python3 -I - "$WORK" <<'PY'
import json, os, sys
w = sys.argv[1]
def load(n):
    return [json.loads(l) for l in open(os.path.join(w, n + ".jsonl")) if l.strip()]
for kind, key in (("files", "filename"), ("folders", "name"), ("notes", "title"),
                  ("projects", "title"), ("playlists", "name")):
    items = load(kind)
    names = ", ".join(str(i.get(key)) for i in items[:8]) + (", ..." if len(items) > 8 else "")
    print("  %-9s %d%s" % (kind, len(items), "  (" + names + ")" if items else ""))
PY
[[ -n $INVITE_ID ]] && echo "  invite    $INVITE_ID"
echo
if (( ! YES )); then
  [[ -t 0 ]] || die "not confirmed: pass --yes to run without a terminal"
  read -rp "Delete all of this? Type yes: " ok
  [[ $ok == yes ]] || die "stopped; nothing deleted"
fi

FAILED=0
del() {  # AS PATH LABEL
  if api "$1" DELETE "$2"; then say "  deleted $3"; else FAILED=$((FAILED + 1)); fi
}
ids() { python3 -I -c 'import json,sys; [print(json.loads(l)["id"]) for l in open(sys.argv[1]) if l.strip()]' "$WORK/$1.jsonl"; }

# ── Content, as the guest ─────────────────────────────────────────────────
if (( HAVE_GUEST )); then
  say "deleting the guest's content"
  for id in $(ids playlists); do del guest "/playlists/$id" "playlist $id"; done
  for id in $(ids projects); do del guest "/projects/$id" "project $id"; done
  for id in $(ids notes); do del guest "/notes/$id" "note $id"; done
  for id in $(ids files); do del guest "/files/$id" "file $id"; done
  for id in $(ids folders); do del guest "/folders/$id" "folder $id"; done
  left=$(paginate guest "/files?folder_id=-1" files pair | wc -l)
  (( left == 0 )) || { warn "$left file(s) still listed for the guest"; FAILED=$((FAILED + 1)); }
fi

# ── The user, as admin ────────────────────────────────────────────────────
USER_GONE=0 DEL_HTTP=
if [[ -n $GUEST_ID ]]; then
  say "deleting user $GUEST_USER (id $GUEST_ID)"
  if api admin DELETE "/admin/users/$GUEST_ID"; then
    USER_GONE=1
  else
    DEL_HTTP=$HTTP
  fi
  if (( USER_GONE )); then
    say "  deleted user $GUEST_ID"
  fi
fi

# ── The invite ────────────────────────────────────────────────────────────
if [[ -n $INVITE_ID && -n $GUEST_ID ]] && (( ! USER_GONE )); then
  say "keeping invite $INVITE_ID for now: Forge refuses to delete a used invite while its user exists"
elif [[ -n $INVITE_ID ]]; then
  if paginate admin /invites items pair | python3 -I -c '
import json, sys
sys.exit(0 if any(str(json.loads(l)["id"]) == sys.argv[1] for l in sys.stdin) else 1)' "$INVITE_ID"; then
    del admin "/invites/$INVITE_ID" "invite $INVITE_ID" || true
  else
    say "invite $INVITE_ID is already gone"
  fi
fi

if [[ -n $GUEST_ID ]] && (( ! USER_GONE )); then
  FAILED=$((FAILED + 1))
  echo >&2
  warn "Forge could not delete user $GUEST_USER (id $GUEST_ID) (HTTP $DEL_HTTP). Builds before
  migration 021 cannot delete a user who signed up with an invite."
  if (( HAVE_GUEST )); then
    say "locking the account instead: setting a random password and signing this session out"
    NEWPW=$(python3 -I -c 'import secrets; print(secrets.token_urlsafe(24))')
    if api guest PUT /users/me/password -H 'Content-Type: application/json' --data-binary @- <<<"$(
         P_OLD=$GUEST_PASSWORD P_NEW=$NEWPW python3 -I -c '
import json, os
print(json.dumps({"current_password": os.environ["P_OLD"], "new_password": os.environ["P_NEW"]}))')"; then
      api guest POST /auth/logout >/dev/null 2>&1 || true
      say "  password changed; nobody can log in as $GUEST_USER any more"
      warn "devices already signed in as $GUEST_USER stay signed in until their session expires
  (jwt_refresh_ttl_seconds, 7 days by default): sign out of Forge on each demo device."
    fi
  fi
  echo >&2
  echo "  To finish, deploy a current Forge build and run this again:" >&2
  echo "    $0" >&2
fi

if (( FAILED )); then
  warn "$FAILED step(s) failed; see above"
  exit 3
fi
rm -f "$STATE_FILE"
say "done: $GUEST_USER and its content are gone"
