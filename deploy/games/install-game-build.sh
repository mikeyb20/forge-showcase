#!/usr/bin/env bash
# Installs a game build made on another machine (docs/games.md), through the same
# checks, save-version gate and atomic switch as a build made here.
#
#   install-game-build.sh <slug> <zip> <commit>
#
# The zip holds the build files (index.html, <game>.js, .wasm, .data,
# save_version.txt), flat or inside one folder. <commit> is the game repo commit it
# was built from (7-40 hex characters; the first 12 are used). Run it as forge-build:
#   sudo -u forge-build /opt/forge-games/bin/install-game-build.sh arcane_bastion ~/bastion-web.zip 1a2b3c4d5e6f
set -euo pipefail
[[ $# -eq 3 ]] || { sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2; }
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/build-games.sh" install "$1" "$(realpath "$2")" "$3"
