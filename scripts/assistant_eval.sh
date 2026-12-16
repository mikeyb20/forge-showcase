#!/usr/bin/env bash
# Skill-accuracy eval of local models (fix list 24; docs/assistant-eval.md).
#   scripts/assistant_eval.sh MODEL[,MODEL...] [URL]
# Runs every request in server/tests/data/assistant_eval.jsonl through the real router and
# group prompts of each model on the llama-server router (no skill runs, nothing is written),
# then prints one table per model. Needs a built server/build/forge-tests and the dev DB
# (the skills' registry is built on it). FORGE_EVAL_ROUTER=<model> makes one model route for all.
# Works if: it ends with a table per model; JSON is in $FORGE_EVAL_OUT (default /tmp/assistant-eval.json).
set -euo pipefail

die() { echo "[eval] $*" >&2; exit 1; }
[[ $# -ge 1 ]] || die "usage: assistant_eval.sh MODEL[,MODEL...] [URL]"
root=$(cd "$(dirname "$0")/.." && pwd)
tests="$root/server/build/forge-tests"
[[ -x "$tests" ]] || die "build the server first (cd server/build && make -j\$(nproc))"

export FORGE_EVAL_MODELS=$1
export FORGE_EVAL_URL=${2:-${FORGE_EVAL_URL:-http://127.0.0.1:8091}}
export FORGE_EVAL_OUT=${FORGE_EVAL_OUT:-/tmp/assistant-eval.json}
rm -f "$FORGE_EVAL_OUT"

(cd "$root/server/build" && "$tests" "[assistant_eval]" 2>/dev/null) | grep -E '^(PASS|FAIL)' || true
[[ -s "$FORGE_EVAL_OUT" ]] || die "no results; is the model server up at $FORGE_EVAL_URL and the DB reachable?"

python3 - "$FORGE_EVAL_OUT" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print(f"\nEndpoint {d['endpoint']} · router: {d['router']} · {d['cases']} requests · now {d['now_local']}")
cols = [("router_accuracy_pct", "Router %"), ("skill_accuracy_pct", "Skill %"), ("valid_args_pct", "Valid args %"),
        ("args_correct_pct", "Args right %"), ("p50_ms", "p50 ms"), ("p95_ms", "p95 ms"),
        ("avg_router_prompt_tokens", "Router tok"), ("avg_pick_prompt_tokens", "Pick tok"), ("errors", "Errors")]
for model, res in d["models"].items():
    print(f"\n{model}")
    print(f"{'group':<12}" + "".join(f"{h:>14}" for _, h in cols))
    rows = list(res["groups"].items()) + [("ALL", res["all"])]
    for g, r in rows:
        print(f"{g:<12}" + "".join(f"{r[k]:>14}" for k, _ in cols))
    print(f"misses: {len(res['misses'])} (listed in the JSON)")
PY
