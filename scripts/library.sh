#!/usr/bin/env bash
# Offline library upkeep. See docs/offline.md.
#   library.sh index  ROOT          rebuild ROOT/library.xml from ROOT/zim/*.zim (kiwix-manage)
#   library.sh verify ROOT          sha256sum -c ROOT/SHA256SUMS; exit 1 on any mismatch
#   library.sh mirror ROOT DEST     copy ROOT to DEST (another drive), then verify DEST
#                                   (LIBRARY_MIRROR_VERIFY=0 skips the verify: the nightly timer
#                                   copies only, forge-library-verify.timer checks monthly)
# ROOT layout (offline-library/README.md): zim/ docs/ SHA256SUMS manifest.json [library.xml]
set -euo pipefail

die() { echo "[library] $*" >&2; exit 1; }
need_root() { [[ -d "$1/zim" ]] || die "$1 has no zim/ folder"; }

cmd=${1:-}; root=${2:-}
[[ -n "$cmd" && -n "$root" ]] || die "usage: library.sh index|verify ROOT | mirror ROOT DEST"
root=$(cd "$root" && pwd)
need_root "$root"

case "$cmd" in
  index)
    command -v kiwix-manage >/dev/null || die "kiwix-manage not installed (kiwix-tools)"
    tmp="$root/library.xml.tmp"
    rm -f "$tmp"
    shopt -s nullglob
    zims=("$root"/zim/*.zim)
    (( ${#zims[@]} )) || die "no .zim files in $root/zim"
    for z in "${zims[@]}"; do kiwix-manage "$tmp" add "$z"; done
    mv "$tmp" "$root/library.xml"
    echo "[library] indexed ${#zims[@]} ZIMs into $root/library.xml"
    ;;
  verify)
    [[ -f "$root/SHA256SUMS" ]] || die "$root/SHA256SUMS missing"
    (cd "$root" && sha256sum --quiet -c SHA256SUMS) || die "checksum mismatch in $root"
    echo "[library] $(wc -l < "$root/SHA256SUMS") files OK in $root"
    ;;
  mirror)
    dest=${3:-}
    [[ -n "$dest" ]] || die "usage: library.sh mirror ROOT DEST"
    mkdir -p "$dest"
    # Old builds are kept on purpose (offline-library/README.md): no --delete.
    # -rt, not -a: the backup drive may be NTFS, which can't take Unix owners or
    # modes; checksums, not metadata, prove the copy.
    rsync -rt --modify-window=2 --info=stats1 "$root/" "$dest/"
    if [[ "${LIBRARY_MIRROR_VERIFY:-1}" != 0 ]]; then
      "$0" verify "$dest"
    fi
    ;;
  *) die "unknown command '$cmd'" ;;
esac
