#!/usr/bin/env bash
# pass() always succeeds, so `test && pass || fail` is a safe if/else here.
# shellcheck disable=SC2015
# Installs or updates the game build tooling on homebox (docs/games.md). Safe to
# run again after every Forge update; it only changes what differs.
#
#   sudo ~/forge-main/deploy/games/install-tooling.sh
#
# What it does, one PASS/FAIL line each:
#   1. the forge-build system user (home /var/lib/forge-games, no login)
#   2. folders and rights: /srv/forge/games (forge-build writes, Forge's user reads),
#      /srv/forge/games/requests (Forge's user may only drop files there),
#      /var/lib/forge-games (clones, Emscripten cache, logs), /etc/forge-games (keys)
#   3. the scripts and the game list (games.conf) to /opt/forge-games/bin
#   4. playwright-core (npm ci) and Chrome Headless Shell to /opt/forge-games/ms-playwright
#   5. the systemd units, timer and path unit enabled
# It does not install the Emscripten SDK (docs/games.md step 1), make deploy keys
# or touch Forge's config, database or service.
#
# Env: FORGE_USER (default forge once H9 made that user, else homebox), GAMES_PATH (default /srv/forge/games),
#      EMSDK (default /opt/emsdk), SKIP_BROWSER=1 to skip step 4's download.
set -euo pipefail

[[ $(id -u) == 0 ]] || { echo "run it with sudo"; exit 2; }
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$SRC/../.." && pwd)
# H9 (docs/hosting-homebox.md) moves Forge to its own `forge` user.
if id forge >/dev/null 2>&1; then FORGE_USER=${FORGE_USER:-forge}; else FORGE_USER=${FORGE_USER:-homebox}; fi
GAMES_PATH=${GAMES_PATH:-/srv/forge/games}
EMSDK=${EMSDK:-/opt/emsdk}
OPT=/opt/forge-games
STATE=/var/lib/forge-games
fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

id "$FORGE_USER" >/dev/null 2>&1 || { echo "no user $FORGE_USER (set FORGE_USER to the user forge.service runs as)"; exit 2; }
FORGE_GROUP=$(id -gn "$FORGE_USER")

# 1. user
if ! id forge-build >/dev/null 2>&1; then
  useradd --system --home-dir "$STATE" --no-create-home --shell /usr/sbin/nologin --user-group forge-build
fi
id forge-build >/dev/null 2>&1 && pass "user forge-build" || fail "user forge-build"

# 2. folders
install -d -o root -g root -m 755 "$(dirname "$GAMES_PATH")"
install -d -o forge-build -g "$FORGE_GROUP" -m 2750 "$GAMES_PATH"
install -d -o forge-build -g "$FORGE_GROUP" -m 2770 "$GAMES_PATH/requests"
install -d -o forge-build -g forge-build -m 750 "$STATE"
install -d -o root -g forge-build -m 750 /etc/forge-games
if sudo -u "$FORGE_USER" test -r "$GAMES_PATH" && sudo -u "$FORGE_USER" test -w "$GAMES_PATH/requests" \
  && ! sudo -u "$FORGE_USER" test -w "$GAMES_PATH" && sudo -u forge-build test -w "$GAMES_PATH"; then
  pass "folders: $FORGE_USER reads $GAMES_PATH and writes only requests/; forge-build writes"
else
  fail "folder rights under $GAMES_PATH"
fi

# 3. scripts
install -d -o root -g root -m 755 "$OPT" "$OPT/bin"
install -o root -g root -m 755 "$SRC/build-games.sh" "$SRC/install-game-build.sh" "$SRC/games_state.py" "$OPT/bin/"
install -o root -g root -m 644 "$SRC/check-game-build.mjs" "$SRC/package.json" "$SRC/package-lock.json" "$OPT/bin/"
install -o root -g root -m 644 "$SRC/games.conf" "$OPT/bin/games.conf"
rev=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo unknown)
echo "$rev" >"$OPT/VERSION"
python3 -I "$OPT/bin/games_state.py" conf-slugs "$OPT/bin/games.conf" >/dev/null \
  && pass "scripts in $OPT/bin (forge $rev), games: $(python3 -I "$OPT/bin/games_state.py" conf-slugs "$OPT/bin/games.conf" | tr '\n' ' ')" \
  || fail "games.conf does not parse"

# 4. node packages + headless browser
NODE_BIN=$(dirname "$(command -v node 2>/dev/null || true)")
if [[ ! -x $NODE_BIN/node ]]; then
  for d in "$EMSDK"/node/*/bin; do [[ -x $d/node ]] && NODE_BIN=$d; done
fi
if [[ -x $NODE_BIN/node ]]; then
  export PATH="$NODE_BIN:$PATH"
  if (cd "$OPT/bin" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error); then
    pass "playwright-core $(node -p 'require("'"$OPT"'/bin/node_modules/playwright-core/package.json").version') (node $(node --version))"
  else
    fail "npm ci in $OPT/bin"
  fi
  if [[ ${SKIP_BROWSER:-0} == 1 ]]; then
    echo "SKIP  headless browser (SKIP_BROWSER=1)"
  elif PLAYWRIGHT_BROWSERS_PATH=$OPT/ms-playwright node "$OPT/bin/node_modules/playwright-core/cli.js" install chromium-headless-shell; then
    chmod -R a+rX "$OPT/ms-playwright"
    pass "Chrome Headless Shell in $OPT/ms-playwright ($(du -sh "$OPT/ms-playwright" | cut -f1))"
  else
    fail "headless browser download"
  fi
else
  fail "no node found (install the Emscripten SDK first, docs/games.md step 1; it brings node)"
fi

# 5. units
install -o root -g root -m 644 "$REPO/deploy/homebox/forge-games-build@.service" \
  "$REPO/deploy/homebox/forge-games-build.timer" "$REPO/deploy/homebox/forge-games-build.path" /etc/systemd/system/
if [[ $GAMES_PATH != /srv/forge/games ]]; then
  echo "note: the units use /srv/forge/games; edit them for $GAMES_PATH"
fi
systemctl daemon-reload || true
systemctl enable --now forge-games-build.timer forge-games-build.path >/dev/null 2>&1 \
  && systemctl is-active --quiet forge-games-build.timer && systemctl is-active --quiet forge-games-build.path \
  && pass "units installed; timer ($(systemctl show -p NextElapseUSecRealtime --value forge-games-build.timer)) and path unit active" \
  || fail "units: systemctl status forge-games-build.timer forge-games-build.path"

[[ -f $EMSDK/emsdk_env.sh ]] && pass "Emscripten SDK at $EMSDK" || fail "no Emscripten SDK at $EMSDK yet (docs/games.md step 1)"

echo
if ((fails)); then echo "$fails step(s) FAILED"; exit 1; fi
echo "tooling ready"
