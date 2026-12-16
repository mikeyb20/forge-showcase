#!/usr/bin/env bash
# Debt ratchet: counts a few bad patterns and fails if any count rises above debt-limits.txt.
#
#   scripts/debt-ratchet.sh           check (part of scripts/ci.sh)
#   scripts/debt-ratchet.sh --show    print counts and limits only
#   scripts/debt-ratchet.sh --lower   rewrite debt-limits.txt where counts dropped (never raises)
#
# Rules: a limit never rises without a reason written in the PR. Whoever lowers a count lowers
# the limit in the same PR (--lower). Counts cover tracked files only; tests are excluded.
set -uo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO"
LIMITS=debt-limits.txt
SRC_TS=(frontend/src mobile/src packages/forge-sdk/src packages/forge-sdk-react/src)
NOT_TESTS=(':!*.test.ts' ':!*.test.tsx' ':!*__tests__*' ':!*/test/*')

count() {
  case $1 in
    todo_fixme)          git grep -nE '\b(TODO|FIXME|XXX|HACK)\b' -- server/src "${SRC_TS[@]}" "${NOT_TESTS[@]}" | wc -l ;;
    record_casts)        git grep -nE 'as Record<string, *unknown>' -- "${SRC_TS[@]}" "${NOT_TESTS[@]}" | wc -l ;;
    eslint_disable)      git grep -n 'eslint-disable' -- "${SRC_TS[@]}" "${NOT_TESTS[@]}" | wc -l ;;
    ts_ignore)           git grep -nE '@ts-(ignore|nocheck|expect-error)' -- "${SRC_TS[@]}" "${NOT_TESTS[@]}" | wc -l ;;
    sql_concat)          git grep -nE '"(SELECT|INSERT|UPDATE|DELETE)\b[^"]*"\s*\+' -- server/src | wc -l ;;
    cpp_files_over_1000) git ls-files 'server/src/*.cpp' 'server/src/*.h' | xargs wc -l | awk '$2!="total" && $1>1000' | wc -l ;;
    ts_files_over_800)   git ls-files "${SRC_TS[@]/%//*.ts}" "${SRC_TS[@]/%//*.tsx}" "${NOT_TESTS[@]}" 2>/dev/null | xargs -r wc -l | awk '$2!="total" && $1>800' | wc -l ;;
  esac
}

[ -f "$LIMITS" ] || { echo "$LIMITS missing"; exit 1; }
mode=${1:-check}
fail=0; tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
while IFS= read -r line; do
  case $line in ''|\#*) echo "$line" >> "$tmp"; continue ;; esac
  read -r name limit _ <<< "$line"
  n=$(count "$name" | tr -d ' ')
  if [ "$n" -gt "$limit" ]; then status=FAIL; fail=1
  elif [ "$n" -lt "$limit" ]; then status="ok (below limit: run --lower)"
  else status=ok; fi
  printf '%-22s %5s / %-5s %s\n' "$name" "$n" "$limit" "$status"
  if [ "$mode" = --lower ] && [ "$n" -lt "$limit" ]; then limit=$n; fi
  echo "$name $limit" >> "$tmp"
done < "$LIMITS"

if [ "$mode" = --lower ]; then cp "$tmp" "$LIMITS"; echo "updated $LIMITS"; exit 0; fi
[ "$mode" = --show ] && exit 0
[ "$fail" = 0 ] && echo "debt ratchet: PASS" || echo "debt ratchet: FAIL (a count went up; fix it or explain the new limit in the PR)"
exit $fail
