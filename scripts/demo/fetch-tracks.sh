#!/usr/bin/env bash
# Fetch the demo guest's music from Wikimedia Commons, keeping only CC BY tracks.
#   scripts/demo/fetch-tracks.sh OUT_DIR
# For each title in scripts/demo/tracks.txt (TRACKS_LIST overrides) it asks the Commons API
# for the file's licence and URLs, keeps the track only if LicenseShortName is plain CC BY
# (any version; SA, NC, ND, public domain and missing licences are rejected), downloads the
# original (capped at 30 MB), checks it is audio with ffprobe, transcodes it to MP3 with ID3
# tags, and writes OUT_DIR/CREDITS.md (TASL attribution) and OUT_DIR/manifest.json.
# Nothing is hard-coded: every URL comes from the API answer at run time.
#   COMMONS_API      API endpoint (default https://commons.wikimedia.org/w/api.php); tests stub it
#   COMMONS_DELAY    seconds between titles, to be polite to Wikimedia (default 1)
#   MAX_TRACK_BYTES  download cap per file (default 31457280, 30 MB)
# Needs curl, python3, ffmpeg, ffprobe. Exits non-zero only if no track was accepted.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
API=${COMMONS_API:-https://commons.wikimedia.org/w/api.php}
LIST=${TRACKS_LIST:-$HERE/tracks.txt}
DELAY=${COMMONS_DELAY:-1}
CAP=${MAX_TRACK_BYTES:-31457280}
UA="forge-demo-seed/1.0 (self-hosted; contact via repo)"
ALBUM="Forge demo (CC BY)"
say() { echo "[fetch-tracks] $*"; }
die() { echo "[fetch-tracks] $*" >&2; exit 1; }

[[ $# -eq 1 ]] || die "usage: $0 OUT_DIR"
OUT=$1
for tool in curl python3 ffmpeg ffprobe; do
  command -v "$tool" >/dev/null || die "missing tool: $tool"
done
[[ -f $LIST ]] || die "track list not found: $LIST"
if [[ -d $OUT ]] && [[ -n $(ls -A "$OUT") ]]; then
  die "$OUT is not empty; give a new or empty directory"
fi
mkdir -p "$OUT"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# One JSON object per accepted track, in list order; CREDITS.md and manifest.json come from it.
ACCEPTED=$WORK/accepted.jsonl
: > "$ACCEPTED"
declare -a SUMMARY=()
n_ok=0 n_bad=0

reject() {  # title reason
  say "REJECT $1: $2"
  SUMMARY+=("rejected|$1|$2")
  n_bad=$((n_bad + 1))
}

# Parse one Commons API answer. Prints, joined by \x1f (unit separator, keeps empty fields):
# verdict(ok|reject) reason title artist licence licence_url description_url file_url size mime
parse_answer() {
  python3 -I - "$1" "$2" <<'PY'
import html, json, re, sys

path, wanted = sys.argv[1], sys.argv[2]
SEP = "\x1f"

def clean(v):
    """extmetadata values may hold HTML: strip tags, unescape, squash whitespace."""
    if v is None:
        return ""
    v = re.sub(r"<[^>]*>", "", str(v))
    v = html.unescape(v)
    return re.sub(r"\s+", " ", v).strip()

def out(verdict, reason, *fields):
    vals = [verdict, reason] + [clean(f) for f in fields]
    vals += [""] * (10 - len(vals))
    print(SEP.join(v.replace(SEP, " ") for v in vals))

def licence_verdict(short):
    """Plain CC BY only, any version: 'CC BY 3.0', 'cc-by-4.0', 'CC BY'."""
    norm = re.sub(r"[\s_\-]+", "-", short.strip().lower())
    if re.fullmatch(r"cc-by(-\d+(\.\d+)?)?", norm):
        return None
    if not norm:
        return "no licence in the file's metadata"
    parts = norm.split("-")
    if "sa" in parts:
        return "share-alike licence (%s), not plain CC BY" % short
    if "nc" in parts:
        return "non-commercial licence (%s), not plain CC BY" % short
    if "nd" in parts:
        return "no-derivatives licence (%s), not plain CC BY" % short
    if norm in ("cc0", "pd", "public-domain") or "pd" in parts or "public" in parts or norm.startswith("cc0"):
        return "public domain (%s), not the CC BY we asked for" % short
    return "licence is %s, not CC BY" % short

try:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
except (OSError, ValueError) as e:
    out("reject", "API answer is not JSON (%s)" % e)
    sys.exit(0)
if "error" in data:
    out("reject", "API error: %s" % clean(data["error"].get("info", data["error"])))
    sys.exit(0)
pages = (data.get("query") or {}).get("pages") or {}
if not pages:
    out("reject", "API answer has no pages")
    sys.exit(0)
page = next(iter(pages.values()))
if "missing" in page or "invalid" in page:
    out("reject", "no such file on Commons (%s)" % page.get("title", wanted))
    sys.exit(0)
info = (page.get("imageinfo") or [None])[0]
if not info:
    out("reject", "no imageinfo for this file")
    sys.exit(0)
meta = info.get("extmetadata") or {}
val = lambda k: clean((meta.get(k) or {}).get("value"))
short, lic_url, artist = val("LicenseShortName"), val("LicenseUrl"), val("Artist")
desc, url = info.get("descriptionurl", ""), info.get("url", "")
size, mime = str(info.get("size", "")), info.get("mime", "")
fields = (page.get("title", wanted), artist, short, lic_url, desc, url, size, mime)
why = licence_verdict(short)
if why:
    out("reject", why, *fields)
elif not url.startswith(("https://", "http://")):
    out("reject", "no original file URL in the API answer", *fields)
elif not desc:
    out("reject", "no file description page URL in the API answer", *fields)
else:
    out("ok", "", *fields)
PY
}

# Track title from the file title: the part after the first " - ", without "File:" and
# the extension. "File:Kevin MacLeod - Carefree.ogg" -> "Carefree";
# "File:MacLeod, Kevin - Snowdrop.ogg" -> "Snowdrop".
track_title() {
  local t=${1#File:}
  t=${t%.*}
  [[ $t == *" - "* ]] && t=${t#* - }
  printf '%s' "$t"
}

i=0
while IFS= read -r line || [[ -n $line ]]; do
  line=${line%$'\r'}
  [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
  title=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"$line")
  i=$((i + 1))
  (( i > 1 )) && sleep "$DELAY"
  say "[$i] $title"

  enc=$(python3 -I -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$title")
  ans=$WORK/answer.json
  if ! curl -sS --fail -A "$UA" -m 60 -o "$ans" \
       "$API?action=query&format=json&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&titles=$enc"; then
    reject "$title" "Commons API request failed"
    continue
  fi
  IFS=$'\x1f' read -r verdict reason ptitle artist lic lic_url desc url size mime < <(parse_answer "$ans" "$title")
  if [[ $verdict != ok ]]; then
    reject "$title" "$reason"
    continue
  fi
  say "    licence: $lic ($lic_url); artist: ${artist:-?}; $mime, $size bytes"
  if [[ $size =~ ^[0-9]+$ ]] && (( size > CAP )); then
    reject "$title" "file is $size bytes, over the $CAP-byte cap"
    continue
  fi

  orig=$WORK/original.bin
  rm -f "$orig"
  if ! curl -sS --fail -L -A "$UA" -m 300 --max-filesize "$CAP" -o "$orig" "$url"; then
    reject "$title" "download failed or over the $CAP-byte cap ($url)"
    continue
  fi
  got=$(stat -c %s "$orig")
  if (( got > CAP )); then
    reject "$title" "downloaded $got bytes, over the $CAP-byte cap"
    continue
  fi
  kind=$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_type,codec_name -of csv=p=0 "$orig" 2>/dev/null || true)
  if [[ $kind != *audio* ]]; then
    reject "$title" "ffprobe finds no audio stream in the download"
    continue
  fi

  name=$(track_title "$ptitle")
  # Only the characters Forge keeps in file names (FileService::sanitizeFilename), so the
  # uploaded name matches this one; also safe for curl -F.
  fname=${name//[^A-Za-z0-9 ._-]/_}.mp3
  comment="Licence: $lic ($lic_url). Source: $desc. Transcoded from the original to MP3."
  if ! ffmpeg -nostdin -v error -y -i "$orig" -map 0:a:0 -vn -map_metadata -1 \
        -c:a libmp3lame -q:a 4 -id3v2_version 3 \
        -metadata title="$name" -metadata artist="Kevin MacLeod" -metadata album="$ALBUM" \
        -metadata comment="$comment" "$OUT/$fname"; then
    rm -f "$OUT/$fname"
    reject "$title" "ffmpeg could not transcode it to MP3"
    continue
  fi

  python3 -I -c 'import json, sys; k = ["file","title","artist","licence","licence_url","source","original_url","commons_title"]; print(json.dumps(dict(zip(k, sys.argv[1:]))))' \
    "$fname" "$name" "${artist:-Kevin MacLeod}" "$lic" "$lic_url" "$desc" "$url" "$ptitle" >> "$ACCEPTED"
  SUMMARY+=("accepted|$title|$lic -> $fname")
  n_ok=$((n_ok + 1))
  say "    ok -> $fname"
done < "$LIST"

python3 -I - "$ACCEPTED" "$OUT" <<'PY'
import json, os, re, sys

src, out = sys.argv[1], sys.argv[2]
tracks = [json.loads(l) for l in open(src, encoding="utf-8") if l.strip()]

def licence_link(t):
    url = t["licence_url"]
    if not url:  # CC BY needs a link to the licence; derive it from the version.
        m = re.search(r"(\d+(\.\d+)?)", t["licence"])
        url = "https://creativecommons.org/licenses/by/%s/" % (m.group(1) if m else "4.0")
    if url.startswith("//"):
        url = "https:" + url
    return url

lines = [
    "# Music credits",
    "",
    "These tracks are used under the Creative Commons Attribution licence (CC BY), with",
    "attribution as below. Each was converted from the Ogg original on Wikimedia Commons to",
    "MP3 for this demo; nothing else was changed.",
    "",
]
for t in tracks:
    lines.append('- "%s" by %s, from [Wikimedia Commons](%s), licensed under [%s](%s).'
                 % (t["title"], t["artist"], t["source"], t["licence"], licence_link(t)))
lines.append("")
with open(os.path.join(out, "CREDITS.md"), "w", encoding="utf-8") as f:
    f.write("\n".join(lines))
with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as f:
    json.dump(tracks, f, indent=2)
    f.write("\n")
PY

echo
say "summary: $n_ok accepted, $n_bad rejected"
printf '  %-9s %-52s %s\n' RESULT TITLE DETAIL
for row in "${SUMMARY[@]}"; do
  IFS='|' read -r r t d <<<"$row"
  printf '  %-9s %-52s %s\n' "$r" "$t" "$d"
done
say "wrote $OUT/CREDITS.md and $OUT/manifest.json"
(( n_ok > 0 )) || die "no track was accepted"
