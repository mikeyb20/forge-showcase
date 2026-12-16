#!/usr/bin/env bash
# pass() always succeeds, so `test && pass || fail` is a safe if/else here.
# shellcheck disable=SC2015
# Self-contained test for deploy/games/build-games.sh (docs/games.md). Builds a stub
# game from a local git repo through the real checks, including the headless
# Chromium boot check, and walks through: first build, a second build swapping in,
# no-op nightly, a failed build (browser and files) leaving live alone, the
# save-version gate, make-live and rollback through Forge-style request files,
# bad requests, keep-3 pruning, the lock and installing a zip.
#
#   deploy/games/test-build-games.sh
#
# Needs bash, git, python3, flock, unzip, zip, node and Playwright with Chromium
# (the Claude cloud has them; elsewhere run npm ci in deploy/games first).
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d)
trap '[[ -n ${KEEP_T:-} ]] || rm -rf "$T"' EXIT
fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

export GAMES_PATH=$T/games GAMES_STATE=$T/state GAMES_CONF=$T/games.conf
export GAMES_SKIP_EMSDK=1 GAMES_CHECK_TIMEOUT=${GAMES_CHECK_TIMEOUT:-15} GAMES_LOCK_WAIT=2
mkdir -p "$GAMES_PATH/requests" "$GAMES_STATE"
B="$HERE/build-games.sh"
G=$GAMES_PATH/stub_game

# ---- stub game repo ----
REPO=$T/stub-src
git init -q -b main "$REPO"
git -C "$REPO" config user.email t@example.invalid
git -C "$REPO" config user.name test
mkdir -p "$REPO/scripts"
cat >"$REPO/scripts/build-web.sh" <<'EOF'
#!/usr/bin/env bash
# Stub game build: follows the game contract (docs/games.md). MODE picks a fault.
set -euo pipefail
out=$1; mode=$(cat MODE); mkdir -p "$out"
[[ $mode == fail ]] && { echo "stub: compile error" >&2; exit 1; }
cat >"$out/index.html" <<'HTML'
<!doctype html><html><body><canvas id="c"></canvas><script src="stub_game.js"></script></body></html>
HTML
cat >"$out/stub_game.js" <<JS
(async () => {
  const data = new URLSearchParams(location.search).get('data');
  const r = await fetch('stub_game.wasm');
  await WebAssembly.instantiate(await r.arrayBuffer());
  const gl = document.getElementById('c').getContext('webgl2');
  console.log('stub: data=' + data + ' webgl2=' + !!gl + ' version=$(cat VERSION)');
  if ('$mode' !== 'noready') {
    console.log('[forge-game] menu ready');
    window.parent.postMessage({ type: 'forge-game', event: 'ready' }, '*');
  }
})();
JS
printf '\0asm\1\0\0\0' >"$out/stub_game.wasm"
[[ $mode == nodata ]] || head -c 4096 /dev/urandom >"$out/stub_game.data"
cat SAVE_VERSION >"$out/save_version.txt"
EOF
chmod +x "$REPO/scripts/build-web.sh"
commit() { # commit <mode> <save_version> <version label>
  echo "$1" >"$REPO/MODE"; echo "$2" >"$REPO/SAVE_VERSION"; echo "$3" >"$REPO/VERSION"
  git -C "$REPO" add -A; git -C "$REPO" commit -q -m "$3"
  git -C "$REPO" rev-parse --short=12 HEAD
}
cat >"$GAMES_CONF" <<EOF
[stub_game]
title=Stub Game
repo=test/stub_game
git_url=$REPO
branch=main
build=scripts/build-web.sh
EOF

live() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["commit"])' "$G/manifest.json" 2>/dev/null || echo none; }
sj() { python3 -I -c 'import json,sys; s=json.load(open(sys.argv[1])); v=eval(sys.argv[2], {}, {"s": s}); print("" if v is None else v)' "$G/status.json" "$1"; }
nbuilds() { find "$G/builds" -mindepth 1 -maxdepth 1 -not -name '.*' | wc -l; }
leftovers() { find "$G/builds" -mindepth 1 -maxdepth 1 -name '.*' | wc -l; }
request() { # request <id> <json body>; written like Forge: dot name, then rename
  printf '%s' "$2" >"$GAMES_PATH/requests/.tmp-$1"
  mv "$GAMES_PATH/requests/.tmp-$1" "$GAMES_PATH/requests/$1.json"
}
run() { "$B" "$@" >"$T/out" 2>&1; }

# ---- 1. first build goes live ----
C1=$(commit ok s1 v1)
run nightly && pass "nightly exits 0 on a good first build" || { fail "first nightly failed"; cat "$T/out"; }
[[ $(live) == "$C1" ]] && pass "first build $C1 is live" || fail "live is $(live), want $C1"
[[ $(readlink "$G/current") == "builds/$C1" ]] && pass "current -> builds/$C1" || fail "current -> $(readlink "$G/current")"
for f in index.html stub_game.js stub_game.wasm stub_game.data save_version.txt manifest.json; do
  [[ -f $G/builds/$C1/$f ]] || fail "builds/$C1/$f missing"
done
python3 -I - "$G/manifest.json" "$G/builds/$C1/manifest.json" "$C1" <<'EOF' && pass "manifest fields (live true at the top, false in the build)" || fail "manifest fields wrong"
import json, sys
top, b, c = json.load(open(sys.argv[1])), json.load(open(sys.argv[2])), sys.argv[3]
keys = {"slug", "title", "repo", "commit", "built_at", "size_bytes", "save_version", "live"}
assert set(top) == keys and set(b) == keys, (set(top), set(b))
assert top["live"] is True and b["live"] is False
assert top["commit"] == c and top["slug"] == "stub_game" and top["repo"] == "test/stub_game"
assert top["save_version"] == "s1" and top["size_bytes"] > 4096
assert top["built_at"].endswith("Z")
EOF
[[ $(sj 's["ok"]') == True && $(sj 's["waiting"]') == "" && $(sj 's["commit"]') == "$C1" ]] && pass "status.json ok, nothing waiting" || fail "status.json: $(cat "$G/status.json")"
grep -q 'menu ready after' "$GAMES_STATE"/logs/stub_game/"$C1"-*.log && pass "browser check saw the ready line" || fail "no browser check line in the log"
perm=$(stat -c %a "$G/builds/$C1/stub_game.wasm")
[[ $perm == 640 ]] && pass "build files are 0640 (forge reads through the group)" || fail "wasm mode $perm"

# ---- 2. nothing new ----
run nightly && grep -q 'already built' "$T/out" && pass "nightly with no new commit builds nothing" || fail "no-op nightly: $(cat "$T/out")"

# ---- 3. second build swaps in ----
C2=$(commit ok s1 v2)
run nightly && [[ $(live) == "$C2" && -d $G/builds/$C1 ]] && pass "second build $C2 swaps in, $C1 kept" || fail "second build: live $(live)"
[[ $(sj 's["history"][:2]') == "['$C2', '$C1']" ]] && pass "history records the swap" || fail "history $(sj 's["history"]')"

# ---- 4. a build that never reaches the menu ----
C3=$(commit noready s1 v3)
rc=0; run nightly || rc=$?
[[ $rc == 1 && $(live) == "$C2" && ! -d $G/builds/$C3 && $(leftovers) == 0 ]] && pass "browser-check failure: exit 1, live stays $C2, no folder left" || fail "noready: rc $rc live $(live)"
[[ $(sj 's["ok"]') == False && $(sj 's["step"]') == check-browser && $(sj 's["commit"]') == "$C3" ]] && pass "status.json records the failed check" || fail "status after noready: $(sj 's')"
sj 's["log_tail"]' | grep -q 'check FAILED' && pass "log_tail carries the check result" || fail "log_tail: $(sj 's["log_tail"]')"
run nightly && grep -q 'failed last time' "$T/out" && pass "nightly skips a commit that already failed" || fail "retry skip: $(cat "$T/out")"

# ---- 5. missing file / compile error ----
C4=$(commit nodata s1 v4)
rc=0; run build stub_game || rc=$?
[[ $rc == 1 && $(live) == "$C2" && $(sj 's["step"]') == check-files && $(sj 's["commit"]') == "$C4" ]] && pass "missing .data fails the file check, live unchanged" || fail "nodata: rc $rc step $(sj 's["step"]')"
sj 's["log_tail"]' | grep -q 'expected exactly one \*.data' && pass "file check names the missing file" || fail "nodata log: $(sj 's["log_tail"]')"
C5=$(commit fail s1 v5)
rc=0; run build stub_game || rc=$?
[[ $rc == 1 && $(live) == "$C2" && $(sj 's["step"]') == build && $(sj 's["commit"]') == "$C5" && $(leftovers) == 0 ]] && pass "compile error: live unchanged, nothing left behind" || fail "compile fail: rc $rc"

# ---- 6. save version changes: waits for OK ----
C6=$(commit ok s2 v6)
run nightly && [[ $(live) == "$C2" && $(sj 's["waiting"]') == "$C6" && -d $G/builds/$C6 ]] && pass "save version s1->s2: $C6 built but waits, $C2 stays live" || fail "gate: live $(live) waiting $(sj 's["waiting"]')"
sj 's["waiting_reason"]' | grep -q "'s1' to 's2'" && pass "waiting_reason names both versions" || fail "reason: $(sj 's["waiting_reason"]')"

# ---- 7. make-live and rollback through request files ----
request "1-stub_game-make-live" "{\"id\":\"1-stub_game-make-live\",\"action\":\"make-live\",\"slug\":\"stub_game\",\"commit\":\"$C6\",\"by\":1,\"at\":\"2026-12-13T22:00:00Z\"}"
run requests && [[ $(live) == "$C6" && $(sj 's["waiting"]') == "" && ! -e $GAMES_PATH/requests/1-stub_game-make-live.json ]] && pass "make-live request: $C6 live, waiting cleared, file removed" || fail "make-live request: live $(live) $(cat "$T/out")"
[[ $(sj 's["done_requests"][0]["ok"]') == True && $(sj 's["done_requests"][0]["action"]') == make-live ]] && pass "done_requests records it" || fail "done_requests: $(sj 's["done_requests"]')"
request "2-stub_game-rollback" '{"id":"2-stub_game-rollback","action":"rollback","slug":"stub_game","commit":null,"by":1,"at":"2026-12-13T22:01:00Z"}'
run requests && [[ $(live) == "$C2" && $(readlink "$G/current") == "builds/$C2" ]] && pass "rollback request: back to $C2" || fail "rollback: live $(live)"
run rollback stub_game && [[ $(live) == "$C1" ]] && pass "second rollback: back to $C1" || fail "rollback 2: live $(live) $(cat "$T/out")"
rc=0; run rollback stub_game || rc=$?
[[ $rc == 3 && $(live) == "$C1" ]] && pass "nothing older kept: rollback exits 3, live unchanged" || fail "rollback 3: rc $rc live $(live)"
run make-live stub_game "$C6" && [[ $(live) == "$C6" ]] && pass "make-live by hand" || fail "make-live by hand: $(cat "$T/out")"

# ---- 8. bad requests are dropped and change nothing ----
request "3-x" '{"action":"make-live","slug":"stub_game","commit":"../../etc"}'
request "4-x" '{"action":"make-live","slug":"stub_game","commit":"abcdef123456"}'
request "5-x" '{"action":"format-disk","slug":"stub_game"}'
request "6-x" '{"action":"rebuild","slug":"../../etc"}'
request "7-x" 'not json'
ln -s /etc/passwd "$GAMES_PATH/requests/8-x.json"
head -c 5000 /dev/zero | tr '\0' ' ' >"$GAMES_PATH/requests/9-x.json"
printf '{"action":"rollback","slug":"stub_game"}' >"$GAMES_PATH/requests/.tmp-half"
run requests
[[ $(live) == "$C6" ]] && pass "bad requests leave live alone" || fail "bad requests changed live to $(live)"
left=$(find "$GAMES_PATH/requests" -mindepth 1 -not -name '.*' | wc -l)
[[ $left == 0 && -e $GAMES_PATH/requests/.tmp-half ]] && pass "bad request files removed, half-written dot file ignored" || fail "requests left: $(ls -a "$GAMES_PATH/requests")"
[[ $(sj 'sum(1 for r in s["done_requests"] if not r["ok"])') -ge 3 ]] && pass "refusals recorded for known games" || fail "refusals: $(sj 's["done_requests"]')"
rm -f "$GAMES_PATH/requests/.tmp-half"

# ---- 9. keep 3 ----
commit ok s2 v7 >/dev/null; run nightly
commit ok s2 v8 >/dev/null; run nightly
C9=$(commit ok s2 v9); run nightly
[[ $(live) == "$C9" && $(nbuilds) == 3 && ! -d $G/builds/$C1 && ! -d $G/builds/$C2 ]] && pass "keeps the newest 3 builds" || fail "keep 3: $(ls "$G/builds")"
[[ $(sj 'len(s["builds"])') == 3 && $(sj 's["builds"][0]["live"]') == True ]] && pass "status.json lists the 3 builds, newest live first" || fail "status builds: $(sj '[b["commit"] for b in s["builds"]]')"

# ---- 10. a waiting build is never pruned ----
commit ok s3 v10 >/dev/null; run nightly
commit ok s3 v11 >/dev/null; run nightly
C12=$(commit ok s3 v12); run nightly
[[ $(live) == "$C9" && -d $G/builds/$C9 && $(sj 's["waiting"]') == "$C12" ]] && pass "live build kept while newer ones wait (live $C9, waiting $C12)" || fail "waiting prune: live $(live) $(ls "$G/builds")"

# ---- 11. lock ----
( exec 8>"$GAMES_STATE/build.lock"; flock 8; sleep 6 ) &
lockpid=$!
sleep 0.5
rc=0; run nightly || rc=$?
[[ $rc == 4 ]] && grep -q 'another build-games run' "$T/out" && pass "second run waits on the lock, then gives up with exit 4" || fail "lock: rc $rc $(cat "$T/out")"
wait "$lockpid"

# ---- 12. install a zip made elsewhere ----
mkdir -p "$T/zipsrc/bastion-web"
( cd "$REPO" && echo ok >MODE && echo s3 >SAVE_VERSION && scripts/build-web.sh "$T/zipsrc/bastion-web" )
( cd "$T/zipsrc" && zip -qr "$T/build.zip" bastion-web )
run make-live stub_game "$C12"
"$HERE/install-game-build.sh" stub_game "$T/build.zip" 0123456789abcdef0123 >"$T/out" 2>&1 && [[ $(live) == 0123456789ab ]] && pass "install-game-build.sh puts a zip live as 0123456789ab" || { fail "install: $(cat "$T/out")"; }
rc=0; "$HERE/install-game-build.sh" stub_game "$T/build.zip" not-a-commit >"$T/out" 2>&1 || rc=$?
[[ $rc == 2 ]] && pass "install refuses a non-hex commit" || fail "install bad commit rc $rc"

# ---- 13. status and usage ----
"$B" status stub_game >"$T/out" 2>&1 && grep -q "live 0123456789ab" "$T/out" && pass "status prints the live build" || fail "status: $(cat "$T/out")"
rc=0; "$B" build no_such_game >"$T/out" 2>&1 || rc=$?
[[ $rc == 2 ]] && pass "unknown game is a usage error" || fail "unknown game rc $rc"
rc=0; "$B" check "$G/builds/0123456789ab" >"$T/out" 2>&1 || rc=$?
[[ $rc == 0 ]] && grep -q 'check passed' "$T/out" && pass "check <folder> on a live build passes" || fail "check: $(cat "$T/out")"

# ---- 14. pinned ref (audit S-03): only the approved commit is built ----
C13=$(commit ok s3 v13)
C9FULL=$(git -C "$REPO" rev-parse "$C9")
cp "$GAMES_CONF" "$T/games.conf.bak"
printf 'ref=%s\n' "$C9FULL" >>"$GAMES_CONF"
run build stub_game --force && grep -q "building $C9" "$T/out" && ! grep -q "$C13" "$T/out" && pass "ref= builds the pinned $C9, not the branch head $C13" || fail "ref pin: $(cat "$T/out")"
cp "$T/games.conf.bak" "$GAMES_CONF"; printf 'ref=0123456789abcdef\n' >>"$GAMES_CONF"
rc=0; run build stub_game || rc=$?
[[ $rc == 1 ]] && grep -q 'fetch FAILED' "$T/out" && pass "a ref that isn't on the branch is refused" || fail "bad ref: rc $rc $(cat "$T/out")"
cp "$T/games.conf.bak" "$GAMES_CONF"; printf 'ref=main\n' >>"$GAMES_CONF"
rc=0; run build stub_game || rc=$?
[[ $rc == 2 ]] && pass "ref= must be a hex commit" || fail "ref=main rc $rc"
cp "$T/games.conf.bak" "$GAMES_CONF"

echo
if ((fails)); then echo "$fails check(s) FAILED"; exit 1; fi
echo "all checks passed"
