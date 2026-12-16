#!/usr/bin/env bash
# List (default) or delete remote branches whose pull requests are all merged or closed.
#
#   scripts/prune-branches.sh           dry run: print what would be deleted
#   scripts/prune-branches.sh --apply   delete those branches on origin
#
# Never deletes main, the branch you have checked out, a branch with an open PR, or a branch
# that never had a PR (those are listed separately for you to decide). A merged PR keeps its
# commits on GitHub, and GitHub can restore a deleted PR branch from the PR page.
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO"
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
SLUG=$(git remote get-url origin | sed -E 's#.*github\.com[:/]##; s#\.git$##' | awk -F/ '{print $(NF-1)"/"$NF}')
CURRENT=$(git rev-parse --abbrev-ref HEAD)

fetch_all() {  # paginated REST (gh --paginate can stop after page 1)
  local path=$1 page=1 out
  while :; do
    out=$(gh api "$path?per_page=100&page=$page${2:-}")
    echo "$out"
    [ "$(echo "$out" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')" -lt 100 ] && break
    page=$((page + 1))
  done
}

PRS=$(fetch_all "repos/$SLUG/pulls" "&state=all" | python3 -c '
import json,sys
dec=json.JSONDecoder(); s=sys.stdin.read(); i=0; out=[]
while i < len(s):
    while i < len(s) and s[i].isspace(): i += 1
    if i >= len(s): break
    obj, i = dec.raw_decode(s, i); out += obj
print(json.dumps([[p["head"]["ref"], p["state"]] for p in out]))')
BRANCHES=$(fetch_all "repos/$SLUG/branches" | python3 -c '
import json,sys
dec=json.JSONDecoder(); s=sys.stdin.read(); i=0
while i < len(s):
    while i < len(s) and s[i].isspace(): i += 1
    if i >= len(s): break
    obj, i = dec.raw_decode(s, i)
    for b in obj: print(b["name"])')

PLAN=$(PRS="$PRS" BRANCHES="$BRANCHES" CURRENT="$CURRENT" python3 -c '
import json, os
states = {}
for ref, st in json.loads(os.environ["PRS"]):
    states.setdefault(ref, []).append(st)
for b in os.environ["BRANCHES"].split():
    if b in ("main", os.environ["CURRENT"]):
        continue
    if b not in states:
        print("nopr", b)
    elif all(s == "closed" for s in states[b]):
        print("delete", b)
')

DEL=$(echo "$PLAN" | awk '$1=="delete"{print $2}')
NOPR=$(echo "$PLAN" | awk '$1=="nopr"{print $2}')
echo "Branches with only merged/closed PRs: $(echo "$DEL" | grep -c . || true)"
echo "$DEL" | sed 's/^/  /'
echo "Branches with no PR (kept; decide yourself): $(echo "$NOPR" | grep -c . || true)"
echo "$NOPR" | sed 's/^/  /'

if [ "$APPLY" = 0 ]; then echo "Dry run. Re-run with --apply to delete the first list."; exit 0; fi
for b in $DEL; do git push origin --delete "$b" && echo "deleted $b"; done
