# Game demos: builds and updates

Forge lets signed-in users play Michael's games in the browser (fix list item 80, plan
"Forge game demos plan"). This page covers the build side on homebox: how a game build is
made, checked, put live, rolled back, and the one-time setup. The server side (the `/games/`
route, `games_path`, the admin endpoints) is in [server_config.md](server_config.md) and
[api_reference.md](api_reference.md); the Play page is on the Projects page.

Games built today: **Arcane Bastion** (`arcane_bastion`). arcane_industry joins once its browser
port lands; add a section to `deploy/games/games.conf` then.

## How a new build goes live

Forge never builds anything itself. The build runs as its own user, `forge-build`, at low
priority, through `deploy/games/build-games.sh` (installed to `/opt/forge-games/bin`):

1. **Fetch.** Clone or fetch the game repo with that repo's read-only deploy key. Nothing
   happens if the branch head is already built, or if that same commit failed last time (until
   the branch moves or someone asks for a rebuild). With `ref=<commit>` in `games.conf`, the
   pinned commit is built instead of the branch head; it must be on the branch. Game code runs
   inside Forge's page (audit S-03), so pin a commit you have played: to update, play the new
   commit on a test box, then change `ref=`.
2. **Build into a new folder.** The game's own `scripts/build-web.sh <folder>` runs with the
   Emscripten SDK on PATH, into `builds/.incoming-<commit>-<pid>/`. Forge never serves a folder
   whose name starts with a dot, so a half-built folder is invisible. Time limit 90 minutes.
3. **Check.** Files: `index.html` loading the one `<game>.js`, one `.wasm` (WebAssembly magic
   bytes), one `.data`, no sub-folders, symlinks or hidden files, under 400 MB in all. Browser:
   `check-game-build.mjs` serves the folder on 127.0.0.1, opens it in headless Chromium with
   software WebGL2, and waits up to 60 s for the game's `[forge-game] menu ready` console line.
4. **Rename** to `builds/<commit>/`, the 12-character commit, and write its `manifest.json`.
5. **Save-version gate.** The game writes `save_version.txt`. If it differs from the live
   build's, the new build **waits** for Michael's OK (old saves won't load in it). Otherwise it
   goes live at once.
6. **Go live in one step.** `current` is swapped to `builds/<commit>` with one atomic rename and
   `<slug>/manifest.json` is replaced with one atomic rename. Each build's files have their own
   URL (`/games/<slug>/b/<commit>/...`), so a browser never mixes two builds, and a game already
   open keeps running the build it started on.
7. **Keep 3.** The newest 3 builds stay, plus the live and waiting ones if they are older.
   The rest are deleted. Logs: the last 20 per game in `/var/lib/forge-games/logs/<slug>/`.

A failed fetch, build or check leaves the live build untouched. The result, with the last 40
lines of the log, is in `<slug>/status.json`, which Forge's Builds panel shows.

**When it runs.** Every night at 3 AM (`forge-games-build.timer`, catches up at boot if the PC
was off), and whenever an admin presses **Rebuild now**, **Make live** or **Roll back** in
Forge: Forge drops a request file in `games_path/requests/`, and `forge-games-build.path` starts
the build service, which handles it and deletes it. A lock makes runs wait for each other.

## Files on disk

`games_path` = `/srv/forge/games`, owned by `forge-build`, group `forge` (Forge's user since H9; `homebox` before it). Forge
can read everything and write only into `requests/`.

| Path | What | Written by |
|---|---|---|
| `<slug>/manifest.json` | the live build's manifest (`live: true`); missing = nothing live | build-games.sh |
| `<slug>/current` | symlink to `builds/<commit>` | build-games.sh |
| `<slug>/builds/<commit>/` | the build files + its own `manifest.json` (`live: false`) | build-games.sh |
| `<slug>/status.json` | `at`, `ok`, `commit`, `step`, `log_tail`, `waiting`, `waiting_reason`, `live`, `history`, `builds[]`, `done_requests[]` | build-games.sh |
| `requests/<id>.json` | `{id, action, slug, commit, requested_by, at}`, action `rebuild`, `make-live` or `rollback` | Forge (`.tmp-<id>` then rename, mode 0640) |

`manifest.json` = `{slug, title, repo, commit, built_at, size_bytes, save_version, live}`.
Slugs are the game repo names (`arcane_bastion`), so Forge can match a game to its project.

Outside `games_path`: `/opt/forge-games/bin` (the scripts, `games.conf`, `node_modules`),
`/opt/forge-games/ms-playwright` (the headless browser), `/opt/emsdk` (Emscripten),
`/var/lib/forge-games` (forge-build's home: repo clones, Emscripten cache, logs, the lock) and
`/etc/forge-games` (one deploy key per game repo).

## Game contract

What `build-games.sh` expects from a game repo (lanes D and E follow it):

- `scripts/build-web.sh <out_folder>` from the repo root writes `index.html`, `<game>.js`,
  `<game>.wasm`, `<game>.data` and `save_version.txt` (one line) into the folder and exits 0.
  It must not run `emsdk activate`; its CMake build folder must be git-ignored (the script runs
  `git clean -fd`, keeping ignored files, so rebuilds are incremental).
- The page takes `?data=<name>` and keeps every file it writes in IndexedDB under `/<name>`.
- When the main menu is up it prints `[forge-game] menu ready` and posts
  `{type: 'forge-game', event: 'ready'}` to its parent page.

## Setup on homebox (once)

Needs the Forge release with the `/games/` route deployed first (*Updating Forge later* in
[hosting-homebox.md](hosting-homebox.md)), and the Bastion web build merged on its `main`.
Paste each block in a terminal on homebox.

**1. Install the Emscripten SDK 7.0.5.** Downloads 339 MB (wasm-binaries 307.8 MB + its own
node 31.6 MB, measured 2026-12-13) and takes 1.65 GB on disk in `/opt/emsdk`.
```bash
sudo git clone -q https://github.com/emscripten-core/emsdk.git /opt/emsdk
sudo /opt/emsdk/emsdk install 7.0.5 && sudo /opt/emsdk/emsdk activate 7.0.5
sudo chmod -R a+rX /opt/emsdk
bash -c 'source /opt/emsdk/emsdk_env.sh >/dev/null 2>&1; emcc --version | head -1'
cmake --version | head -1; g++ --version | head -1
```
Works if it prints a line starting `emcc (Emscripten gcc/clang-like replacement` and ending
`7.0.5`, then a cmake and a g++ version (the Bastion build needs both; `sudo apt install cmake g++`
if not).

**2. Install the build tooling.** Creates the `forge-build` user and the folders, copies the
scripts to `/opt/forge-games/bin`, downloads Chrome Headless Shell for the boot check (about
300 MB on disk; the cloud copy measured 296 MB), and turns on the timer and the path unit.
```bash
git -C ~/forge-main fetch origin && git -C ~/forge-main checkout --detach origin/main
sudo ~/forge-main/deploy/games/install-tooling.sh
```
Works if every line says `PASS` and the last line is `tooling ready`. If the browser check later
fails with `error while loading shared libraries`, add the missing system libraries once:
`sudo PLAYWRIGHT_BROWSERS_PATH=/opt/forge-games/ms-playwright /opt/emsdk/node/*/bin/node /opt/forge-games/bin/node_modules/playwright-core/cli.js install-deps chromium-headless-shell`.

**3. Make the read-only deploy key for arcane_bastion.** GitHub needs a separate key for each
repo.
```bash
K=/etc/forge-games/arcane_bastion_ed25519
sudo test -e $K || sudo ssh-keygen -q -t ed25519 -N '' -C 'forge-games-arcane_bastion' -f $K
sudo chown forge-build:forge-build $K $K.pub && sudo chmod 600 $K
sudo cat $K.pub
```
Works if the last line starts with `ssh-ed25519` and ends with `forge-games-arcane_bastion`. On
GitHub open `mikeyb20/arcane_bastion` > Settings > Deploy keys > Add deploy key, title
`Forge game builds on homebox`, paste that line, leave **Allow write access** unticked, press
Add key. Then:
```bash
sudo -u forge-build -H env GIT_SSH_COMMAND="ssh -i /etc/forge-games/arcane_bastion_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new" git ls-remote git@github.com:mikeyb20/arcane_bastion.git refs/heads/main
```
Works if it prints one line: a 40-character commit, a tab, `refs/heads/main`.
`Permission denied (publickey)` means the key isn't on the repo yet.

**4. Point Forge at the games folder.** Restarts Forge (a few seconds).
```bash
sudo cp /etc/forge/server.conf /etc/forge/server.conf.bak-$(date +%F)
sudo grep -q '^games_path=' /etc/forge/server.conf || echo 'games_path=/srv/forge/games' | sudo tee -a /etc/forge/server.conf
sudo systemctl restart forge
sleep 3; sudo grep '^games_path=' /etc/forge/server.conf; curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/v1/games
```
Works if it prints `games_path=/srv/forge/games`, then `401` (the games list needs a sign-in;
`404` means the running Forge has no games route yet).

**4b. Give the games their own origin (audit S-03).** Game code then runs on
`https://<homebox>.<tailnet>.ts.net:8443`, never on the origin that holds your login.
Restarts Forge (a few seconds).
```bash
TS=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
sudo cp /etc/forge/server.conf /etc/forge/server.conf.bak-$(date +%F-%H%M)
for kv in "games_listen_port=8081" "games_origin=https://$TS:8443"; do
  k=${kv%%=*}
  if sudo grep -q "^$k=" /etc/forge/server.conf; then sudo sed -i "s#^$k=.*#$kv#" /etc/forge/server.conf
  else echo "$kv" | sudo tee -a /etc/forge/server.conf >/dev/null; fi
done
sudo grep -q '^allowed_origins=' /etc/forge/server.conf || echo "allowed_origins=https://$TS" | sudo tee -a /etc/forge/server.conf
sudo systemctl restart forge
sudo tailscale serve --bg --https=8443 http://127.0.0.1:8081
sleep 3
curl -s -o /dev/null -w 'games origin, API: %{http_code}\n' https://$TS:8443/api/v1/users/me
curl -s -o /dev/null -w 'games origin, game: %{http_code}\n' https://$TS:8443/games/arcane_bastion/manifest.json
curl -s -o /dev/null -w 'main origin, game: %{http_code}\n' https://$TS/games/arcane_bastion/manifest.json
```
Works if it prints `games origin, API: 404`, `games origin, game: 401` (it needs the pass) and
`main origin, game: 404`. Saves made before this step stay on the old origin and are not
carried over (Michael's call, 2026-12-14). To undo: set `games_listen_port=0`, restart, and
`sudo tailscale serve --https=8443 off`.

If the offline library is set up (`docs/offline.md`), also map it on the games origin, so a book
whose scripts you turn on opens there and not beside your login (audit S-04, D-111):
```bash
sudo tailscale serve --bg --https=8443 --set-path /kiwix http://127.0.0.1:8090/kiwix
sleep 2
curl -s -o /dev/null -w 'games origin, library: %{http_code}\n' https://$TS:8443/kiwix/catalog/v2/entries
tailscale serve status
```
Works if it prints `games origin, library: 200` and the status lists `/kiwix` under both
`:443` and `:8443`. Without this step a scripts-on book still runs, in a frame with an origin of
its own, and books that load their own files with scripts may not work.

**5. First build.** Takes a while: the first build also downloads the SDL2, SDL2_ttf and
SDL2_mixer sources (and their font and audio libraries) from GitHub into the Emscripten cache
and compiles them once. Later builds are incremental.
```bash
sudo systemctl start forge-games-build@nightly.service
sudo -u forge-build /opt/forge-games/bin/build-games.sh status
```
Works if the status shows `arcane_bastion: live <commit>` and `last build ... ok`. Then open
Projects > Arcane Bastion > Play in Forge. If it says `FAILED at check-browser` or `build`, the
log is the line `journalctl -u forge-games-build@nightly -n 40 --no-pager` prints, and the full
one is in `/var/lib/forge-games/logs/arcane_bastion/` (`sudo ls -t` it).

## By hand

Run as the build user so files get the right owner. All of them take the lock, so they wait for
a running build.

| Task | Command |
|---|---|
| Show every game's builds | `sudo -u forge-build /opt/forge-games/bin/build-games.sh status` (your own user can't read the games folder since H9) |
| Build the branch head now | `sudo systemctl start forge-games-build@nightly.service` |
| Build one game, even a commit that failed | `sudo -u forge-build -H /opt/forge-games/bin/build-games.sh build arcane_bastion` |
| Put a waiting build live | `sudo -u forge-build -H /opt/forge-games/bin/build-games.sh make-live arcane_bastion <commit>` |
| Roll back to the build before | `sudo -u forge-build -H /opt/forge-games/bin/build-games.sh rollback arcane_bastion` |
| Install a build made elsewhere (zip) | `sudo -u forge-build -H /opt/forge-games/bin/install-game-build.sh arcane_bastion <zip> <commit>` |
| Check a folder without installing it | `/opt/forge-games/bin/build-games.sh check <folder>` |

Exit codes: 0 ok, 1 a build or check failed (the live build is unchanged), 2 usage or config
error, 3 nothing to do (e.g. no earlier build to roll back to), 4 another run held the lock for
2 hours.

**After a Forge update** that changes `deploy/games/` or the `forge-games-build` units, run
`sudo ~/forge-main/deploy/games/install-tooling.sh` again. **Adding a game:** a section in
`deploy/games/games.conf` (slug = repo name), a deploy key like step 3, then install-tooling.

**Turn it off:** `sudo systemctl disable --now forge-games-build.timer forge-games-build.path`
and set `games_path=` (empty) in `/etc/forge/server.conf`, then restart Forge.

## Tests

`deploy/games/test-build-games.sh` builds a stub game from a local git repo through the real
checks, the headless Chromium boot check included, and walks through: first build, a second
build swapping in, a no-op nightly, failed builds (no ready line, missing file, compile error)
leaving the live one alone, the save-version gate, make-live and rollback through request files,
bad and hostile request files, keep-3 pruning, the lock and installing a zip. It runs in the
Claude cloud in about 40 s (needs git, python3, flock, zip, unzip, node and Playwright with
Chromium); 37 checks.
