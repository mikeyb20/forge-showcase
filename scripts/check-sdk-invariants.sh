#!/usr/bin/env bash
#
# check-sdk-invariants.sh — enforce neutrality contract for @forge/sdk and
# import-surface contract for @forge/sdk-react.
#
# Ban sources: docs/mobile/implementation_plan.md §"Banned in @forge/sdk" (lines 125-133).
#
# Exit 0 on clean scan, 1 on any violation (file:line report printed to stdout).
# Test files (*.test.ts / *.test.tsx) are excluded — they may use jsdom globals.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"

SDK_SRC="$REPO_ROOT/packages/forge-sdk/src"
REACT_SRC="$REPO_ROOT/packages/forge-sdk-react/src"

HITS="$(mktemp)"
trap 'rm -f "$HITS"' EXIT

# Patterns banned in @forge/sdk (platform-neutral core)
SDK_PATTERNS=(
  "^[[:space:]]*(import|export)[^;]*from[[:space:]]+['\"](react|react-dom|react-native)['\"]"
  "^[[:space:]]*(import|export)[^;]*from[[:space:]]+['\"]expo-"
  "require\\(['\"](react|react-dom|react-native)['\"]\\)"
  "require\\(['\"]expo-"
  "\\b(window|document|navigator|localStorage|sessionStorage)\\."
  "\\bXMLHttpRequest\\b"
  "\\bBuffer\\b"
  "\\bprocess\\.env\\b"
  "import\\.meta\\.env"
)

# Patterns banned in @forge/sdk-react (React allowed, DOM / RN / Expo not)
REACT_PATTERNS=(
  "^[[:space:]]*(import|export)[^;]*from[[:space:]]+['\"]react-native['\"]"
  "^[[:space:]]*(import|export)[^;]*from[[:space:]]+['\"]expo-"
  "require\\(['\"]react-native['\"]\\)"
  "require\\(['\"]expo-"
  "\\b(window|document|navigator|localStorage|sessionStorage)\\."
)

GREP_FLAGS=(
  -rEn
  --include='*.ts'
  --include='*.tsx'
  --exclude='*.test.ts'
  --exclude='*.test.tsx'
  --exclude-dir=node_modules
  --exclude-dir=dist
  --exclude-dir=build
  --exclude-dir=coverage
)

scan() {
  local dir="$1"
  shift
  local patterns=("$@")
  if [ ! -d "$dir" ]; then
    echo "warning: scan target missing: $dir" >&2
    return 0
  fi
  for pattern in "${patterns[@]}"; do
    # grep exits 1 on no-match; || true keeps set -e happy
    grep "${GREP_FLAGS[@]}" "$pattern" "$dir" >> "$HITS" || true
  done
}

scan "$SDK_SRC" "${SDK_PATTERNS[@]}"
scan "$REACT_SRC" "${REACT_PATTERNS[@]}"

if [ -s "$HITS" ]; then
  echo "SDK invariants violated:" >&2
  cat "$HITS" >&2
  echo "" >&2
  echo "See packages/forge-sdk/README.md for the neutrality contract." >&2
  exit 1
fi

echo "SDK invariants OK"
