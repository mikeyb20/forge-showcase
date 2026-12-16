#!/usr/bin/env bash
# Local LLM runtime for the Forge assistant. See docs/assistant.md.
#   llm.sh fetch [name...]  download the pinned llama.cpp Vulkan build into $FORGE_LLM_HOME and the named models
#                           (default: the default model) into $FORGE_LLM_MODELS (default /srv/models), all
#                           sha256-checked, then rewrite the router preset. Models are big: fetch one at a time.
#   llm.sh list             the model table: name, file, size, and whether it is on disk
#   llm.sh preset           rewrite $FORGE_LLM_HOME/llm-models.ini from the models on disk (fetch does this)
#   llm.sh run              llama-server in ROUTER mode on $FORGE_LLM_ADDR (what forge-llm.service calls): the
#                           request's "model" picks the model, loading it if needed; $FORGE_LLM_MODELS_MAX in memory
#   llm.sh run-single [name]  the old one-model server (-m), for comparison
#   llm.sh bench [ngl] [name] llama-bench on a model (ngl=99 all layers on GPU, 0 = CPU only)
#   llm.sh smoke [url] [name] ask the running server for one schema-constrained skill pick; exit 1 if it fails
# Nothing here needs root. The systemd unit in deploy/assistant/ does.
set -euo pipefail

die() { echo "[llm] $*" >&2; exit 1; }

FORGE_LLM_HOME=${FORGE_LLM_HOME:-$HOME/opt/forge-llm}
# Models live on the /srv NVMe and are copied nightly to the backup drive (forge-mirror.timer).
FORGE_LLM_MODELS=${FORGE_LLM_MODELS:-/srv/models}
FORGE_LLM_ADDR=${FORGE_LLM_ADDR:-127.0.0.1:8091}
FORGE_LLM_CTX=${FORGE_LLM_CTX:-8192}
# Models held in memory at once (router mode). 1: the RX 6700 XT has 12 GB (Michael's pick, 2026-12-09).
FORGE_LLM_MODELS_MAX=${FORGE_LLM_MODELS_MAX:-1}

# Pinned versions. Bump both the name and the sha256 together.
LLAMA_TAG=b12633
LLAMA_PKG="llama-${LLAMA_TAG}-bin-ubuntu-vulkan-x64.tar.gz"
LLAMA_SHA=33223bb1f421eb4120210fc61648acf1f7ba8deece1183c63af417c80a9ff013

# The model table: name (what Forge sends as "model", and the preset section) | file | URL | sha256
# [| preset extras, comma-separated key=value, keys = llama-server flags without the dashes].
# Add a row only after Michael approves the download (fix list 24). The first row is the default
# and the one loaded when the service starts. Hashes are the Hugging Face LFS sha256 of each file.
# Qwen3/Qwen3.5 think by default and Gemma 4 can; reasoning=off keeps skill picks short.
MODELS=(
  "qwen3-4b-instruct-2507|Qwen3-4B-Instruct-2507-Q4_K_M.gguf|https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf|3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597"
  # Approved by Michael 2026-12-09 (all three, 21.4 GB).
  "qwen3.5-9b|Qwen3.5-9B-Q4_K_M.gguf|https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/main/Qwen3.5-9B-Q4_K_M.gguf|03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8|reasoning=off"
  "gemma-4-12b-qat|gemma-4-12B-it-qat-UD-Q4_K_XL.gguf|https://huggingface.co/unsloth/gemma-4-12b-it-qat-GGUF/resolve/main/gemma-4-12B-it-qat-UD-Q4_K_XL.gguf|90fd44e29e0d7cffeb0fd00dc73cfdab9ed0b0e95306ecf7821ea634c940c370|reasoning=off"
  "qwen3-14b|Qwen3-14B-Q4_K_M.gguf|https://huggingface.co/unsloth/Qwen3-14B-GGUF/resolve/main/Qwen3-14B-Q4_K_M.gguf|5eaa0870bd81ed3b58a630a271234cfa604e43ffb3a19cd68e54a80dd9d52a66|reasoning=off"
)
# Extra rows, same format, one per line ('#' comments): for trying a model before it goes in the table.
if [[ -f "$FORGE_LLM_HOME/models.local" ]]; then
  while IFS= read -r line; do
    [[ -z "$line" || "$line" == \#* ]] && continue
    MODELS+=("$line")
  done < "$FORGE_LLM_HOME/models.local"
fi
DEFAULT_MODEL=${MODELS[0]%%|*}

bin_dir="$FORGE_LLM_HOME/llama-$LLAMA_TAG"
preset="$FORGE_LLM_HOME/llm-models.ini"

# model_row NAME -> "name|file|url|sha" (dies on an unknown name)
model_row() {
  local row
  for row in "${MODELS[@]}"; do [[ "${row%%|*}" == "$1" ]] && { echo "$row"; return; }; done
  die "unknown model '$1' (llm.sh list shows the table)"
}
model_file() { local r; r=$(model_row "$1"); r=${r#*|}; echo "$FORGE_LLM_MODELS/${r%%|*}"; }

write_preset() {
  mkdir -p "$FORGE_LLM_HOME"
  local tmp="$preset.tmp" row name file extras kv p n=0
  {
    echo "; Written by scripts/llm.sh preset: one section per model on disk. Do not edit; edit the table in llm.sh."
    echo "version = 1"
    echo
    echo "[*]"
    echo "c = $FORGE_LLM_CTX"
    echo "ngl = 99"
    echo "parallel = 2"
    for row in "${MODELS[@]}"; do
      IFS='|' read -r name file _ _ extras <<<"$row"; file="$FORGE_LLM_MODELS/$file"
      [[ -f "$file" ]] || continue
      echo
      echo "[$name]"
      echo "model = $file"
      if [[ -n "$extras" ]]; then
        IFS=',' read -ra kv <<<"$extras"
        for p in "${kv[@]}"; do echo "${p%%=*} = ${p#*=}"; done
      fi
      [[ "$name" == "$DEFAULT_MODEL" ]] && echo "load-on-startup = true"
      n=$((n + 1))
    done
  } > "$tmp"
  mv "$tmp" "$preset"
  echo "[llm] $preset: $n model(s)"
  [[ $n -gt 0 ]] || die "no model on disk in $FORGE_LLM_MODELS: run 'llm.sh fetch' first"
}

fetch_checked() {  # url dest sha256
  local url=$1 dest=$2 sha=$3
  if [[ -f "$dest" ]] && echo "$sha  $dest" | sha256sum --quiet -c - 2>/dev/null; then
    echo "[llm] have $(basename "$dest")"; return
  fi
  curl -fL --retry 3 -o "$dest.part" "$url"
  echo "$sha  $dest.part" | sha256sum --quiet -c - || { rm -f "$dest.part"; die "sha256 mismatch for $url"; }
  mv "$dest.part" "$dest"
}

cmd=${1:-}
case "$cmd" in
  fetch)
    shift
    names=("$@"); [[ ${#names[@]} -gt 0 ]] || names=("$DEFAULT_MODEL")
    for n in "${names[@]}"; do model_row "$n" >/dev/null; done  # unknown names fail before any download
    mkdir -p "$FORGE_LLM_HOME/dl"
    [[ -d "$FORGE_LLM_MODELS" && -w "$FORGE_LLM_MODELS" ]] \
      || die "$FORGE_LLM_MODELS must exist and be writable (docs/offline.md, Storage on homebox)"
    if [[ ! -x "$bin_dir/llama-server" ]]; then
      fetch_checked "https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_TAG/$LLAMA_PKG" \
        "$FORGE_LLM_HOME/dl/$LLAMA_PKG" "$LLAMA_SHA"
      tmp=$(mktemp -d "$FORGE_LLM_HOME/dl/x.XXXX")
      tar xzf "$FORGE_LLM_HOME/dl/$LLAMA_PKG" -C "$tmp"
      rm -rf "$bin_dir" && mv "$tmp/llama-$LLAMA_TAG" "$bin_dir" && rmdir "$tmp"
    fi
    for n in "${names[@]}"; do
      IFS='|' read -r _ file url sha _ <<<"$(model_row "$n")"
      fetch_checked "$url" "$FORGE_LLM_MODELS/$file" "$sha"
    done
    ln -sfn "$bin_dir" "$FORGE_LLM_HOME/current"
    write_preset
    "$bin_dir/llama-cli" --list-devices 2>&1 | sed -n '/Available devices/,$p'
    ;;
  list)
    printf '%-28s %-44s %s\n' NAME FILE ON-DISK
    for row in "${MODELS[@]}"; do
      IFS='|' read -r name file _ _ <<<"$row"
      if [[ -f "$FORGE_LLM_MODELS/$file" ]]; then
        have=$(du -h "$FORGE_LLM_MODELS/$file" | cut -f1)
      else
        have=no
      fi
      printf '%-28s %-44s %s\n' "$name" "$file" "$have"
    done
    ;;
  preset)
    write_preset
    ;;
  run)
    [[ -x "$bin_dir/llama-server" ]] || die "run 'llm.sh fetch' first"
    [[ -f "$preset" ]] || write_preset
    # Router mode: no -m. Each model runs as a child llama-server with the preset's flags
    # (-ngl 99: every layer on the GPU through Vulkan; -c and --parallel 2 per model).
    # --jinja: the model's own chat template. The request's "model" picks the preset section.
    exec "$bin_dir/llama-server" --models-preset "$preset" --models-max "$FORGE_LLM_MODELS_MAX" \
      --host "${FORGE_LLM_ADDR%:*}" --port "${FORGE_LLM_ADDR##*:}" --jinja --no-webui --metrics
    ;;
  run-single)
    [[ -x "$bin_dir/llama-server" ]] || die "run 'llm.sh fetch' first"
    exec "$bin_dir/llama-server" -m "$(model_file "${2:-$DEFAULT_MODEL}")" \
      --host "${FORGE_LLM_ADDR%:*}" --port "${FORGE_LLM_ADDR##*:}" \
      -ngl 99 -c "$FORGE_LLM_CTX" --parallel 2 --jinja --no-webui --metrics
    ;;
  bench)
    "$bin_dir/llama-bench" -m "$(model_file "${3:-$DEFAULT_MODEL}")" -ngl "${2:-99}" -p 512 -n 128
    ;;
  smoke)
    url=${2:-http://$FORGE_LLM_ADDR}
    name=${3:-$DEFAULT_MODEL}
    body='{"model":"'"$name"'","messages":[{"role":"system","content":"Pick exactly one skill for the request."},
      {"role":"user","content":"take me to my calendar"}],
      "temperature":0,"max_tokens":64,
      "response_format":{"type":"json_schema","json_schema":{"name":"pick","schema":{
        "type":"object","required":["skill"],"additionalProperties":false,
        "properties":{"skill":{"enum":["navigate","search","explain"]}}}}}}'
    # -m 180: in router mode the first request to a model waits for it to load.
    out=$(curl -fsS -m 180 "$url/v1/chat/completions" -H 'Content-Type: application/json' -d "$body") \
      || die "no answer from $url"
    content=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["choices"][0]["message"]["content"])' <<<"$out")
    echo "[llm] $content"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if d["skill"]=="navigate" else 1)' "$content" \
      || die "expected skill=navigate"
    echo "[llm] smoke OK"
    ;;
  *) die "usage: llm.sh fetch [name...] | list | preset | run | run-single [name] | bench [ngl] [name] | smoke [url] [name]" ;;
esac
