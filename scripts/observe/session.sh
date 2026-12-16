#!/usr/bin/env bash
#
# session.sh — record a live verification session as a tracked markdown file
# in .design-audit/. One row per checklist item; a running results table Claude
# and the tester fill in as they drive the app.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DESIGN_AUDIT="$REPO_ROOT/.design-audit"
CURRENT_MARKER="$DESIGN_AUDIT/.current-session"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat >&2 <<'EOF'
Usage: session.sh <subcommand> [--session <path>] [args]

  start <name>                          create .design-audit/session-<date>-<name>.md
  pass  <#> "<item>" <surface> "<evidence>"   append a PASS row
  fail  <#> "<item>" <surface> "<evidence>"   append a FAIL row
  skip  <#> "<item>" <surface> "<evidence>"   append a SKIP row
  note  "<text>"                        append a > blockquote observation
  summary                               print PASS/FAIL/SKIP counts + FAIL rows

  --session <path>   operate on this file instead of the current session
  -h, --help         this help
EOF
}

# ── extract a global --session override, leave the rest in ARGS ───────
SESSION_OVERRIDE=""
ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --session)   [[ $# -ge 2 ]] || die "--session needs a path"; SESSION_OVERRIDE="$2"; shift 2 ;;
    --session=*) SESSION_OVERRIDE="${1#*=}"; shift ;;
    -h|--help)   usage; exit 0 ;;
    *)           ARGS+=("$1"); shift ;;
  esac
done
set -- "${ARGS[@]:-}"

resolve_session() {
  if [[ -n "$SESSION_OVERRIDE" ]]; then
    printf '%s\n' "$SESSION_OVERRIDE"; return 0
  fi
  [[ -f "$CURRENT_MARKER" ]] || die "no current session; run 'session.sh start <name>' first, or pass --session <path>"
  cat "$CURRENT_MARKER"
}

# escape '|' so item/evidence text can't break the markdown table
esc() { printf '%s' "$1" | sed 's/|/\\|/g'; }

append_row() {  # append_row <result> <#> <item> <surface> <evidence>
  local result="$1" num="$2" item="$3" surface="$4" evidence="$5" file
  file="$(resolve_session)"
  [[ -f "$file" ]] || die "session file not found: $file (run 'session.sh start' first)"
  printf '| %s | %s | %s | %s | %s |\n' \
    "$(esc "$num")" "$(esc "$item")" "$(esc "$surface")" "$result" "$(esc "$evidence")" >> "$file"
  printf 'recorded: %s  (#%s %s)\n' "$result" "$num" "$file" >&2
}

cmd_start() {
  local name="${1:-}"
  [[ -n "$name" ]] || die "start needs a <name>"
  mkdir -p "$DESIGN_AUDIT"
  local date file
  date="$(date +%F)"
  file="$DESIGN_AUDIT/session-${date}-${name}.md"
  if [[ -f "$file" ]]; then
    printf 'session already exists (not overwritten): %s\n' "$file"
  else
    {
      printf '# Verification session — %s — %s\n\n' "$date" "$name"
      printf 'Started: %s\n\n' "$(date -Iseconds)"
      printf '| # | Item | Surface | Result | Evidence |\n'
      printf '| --- | --- | --- | --- | --- |\n'
    } > "$file"
    printf 'created: %s\n' "$file"
  fi
  printf '%s\n' "$file" > "$CURRENT_MARKER"
}

cmd_row() {  # cmd_row <result-label> <args...>
  local result="$1"; shift
  [[ $# -ge 4 ]] || die "need: <#> \"<item>\" <surface> \"<evidence>\""
  append_row "$result" "$1" "$2" "$3" "$4"
}

cmd_note() {
  local text="${1:-}" file
  [[ -n "$text" ]] || die "note needs \"<text>\""
  file="$(resolve_session)"
  [[ -f "$file" ]] || die "session file not found: $file"
  printf '> %s\n' "$text" >> "$file"
  printf 'noted: %s\n' "$file" >&2
}

cmd_summary() {
  local file
  file="$(resolve_session)"
  [[ -f "$file" ]] || die "session file not found: $file"
  local pass fail skip
  pass="$(grep -c 'PASS ✅' "$file" || true)"
  fail="$(grep -c 'FAIL ❌' "$file" || true)"
  skip="$(grep -c 'SKIP ⊘' "$file" || true)"
  printf 'Session: %s\n' "$file"
  printf 'PASS: %s   FAIL: %s   SKIP: %s\n' "$pass" "$fail" "$skip"
  if [[ "$fail" -gt 0 ]]; then
    printf '\nFAIL rows:\n'
    grep 'FAIL ❌' "$file"
  fi
}

[[ $# -ge 1 ]] || { usage; exit 1; }
sub="$1"; shift || true
case "$sub" in
  start)   cmd_start "$@" ;;
  pass)    cmd_row 'PASS ✅' "$@" ;;
  fail)    cmd_row 'FAIL ❌' "$@" ;;
  skip)    cmd_row 'SKIP ⊘' "$@" ;;
  note)    cmd_note "$@" ;;
  summary) cmd_summary ;;
  ''|-h|--help|help) usage; exit 0 ;;
  *)       printf 'error: unknown subcommand: %s\n\n' "$sub" >&2; usage; exit 1 ;;
esac
