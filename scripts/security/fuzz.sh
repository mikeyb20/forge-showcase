#!/usr/bin/env bash
# Build and run the libFuzzer harnesses in server/fuzz (security audit, lane L6).
#   scripts/security/fuzz.sh [seconds-per-target]   (default 600)
# Needs clang and its runtime (Ubuntu: apt install clang libclang-rt-18-dev).
# Crashes land in $OUT/<target>/crash-*; the run fails if any target found one.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SECS="${1:-600}"
BUILD="$ROOT/server/build-fuzz"
OUT="${FUZZ_OUT:-/tmp/forge-fuzz}"
# FUZZ_TARGETS="fuzz_image_decode" runs a subset.
read -r -a TARGETS <<< "${FUZZ_TARGETS:-fuzz_http_parser fuzz_multipart_stream fuzz_ws_frame fuzz_image_decode}"

CC=clang CXX=clang++ cmake -S "$ROOT/server" -B "$BUILD" -DFORGE_FUZZ=ON -DCMAKE_BUILD_TYPE=Debug \
    -DCMAKE_CXX_FLAGS="-fsanitize=fuzzer-no-link" >/dev/null
make -C "$BUILD" -j"${FUZZ_JOBS:-4}" "${TARGETS[@]}" >/dev/null 2>&1

mkdir -p /tmp/forge-fuzz-spool
fail=0
for t in "${TARGETS[@]}"; do
    mkdir -p "$OUT/$t/corpus"
    seeds=(); max_len=4096
    if [[ $t == fuzz_image_decode ]]; then  # S-07: start from real images, room for headers
        seeds=("$ROOT/server/fuzz/seeds/image"); max_len=65536
    fi
    (cd "$OUT/$t" && "$BUILD/$t" -max_total_time="$SECS" -max_len="$max_len" -rss_limit_mb=2048 \
        corpus "${seeds[@]}" > run.log 2>&1) || true
    if ls "$OUT/$t"/crash-* "$OUT/$t"/leak-* "$OUT/$t"/oom-* >/dev/null 2>&1; then
        echo "$t: FOUND A CRASH, see $OUT/$t"; fail=1
    else
        echo "$t: $(grep -o 'Done [0-9]* runs' "$OUT/$t/run.log" || echo 'no summary') - no crash"
    fi
done
exit $fail
