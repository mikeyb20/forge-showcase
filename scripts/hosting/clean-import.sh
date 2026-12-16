#!/usr/bin/env bash
# Move Forge from an old box into a NEW, clean database on this box.
# See docs/hosting-homebox.md (step H2) for when to run each command.
#
#   clean-import.sh export                 on the OLD box: dump the database and pack
#                                          the storage folder into ~/forge-export/
#   sudo clean-import.sh plan  DIR         on the NEW box: practice run. Restores DIR
#                                          into a scratch database, shows what would be
#                                          dropped and merged, then throws it all away
#   sudo clean-import.sh run   DIR         the real thing: same steps, then builds the
#                                          clean database and copies the files
#
# What "clean" means:
#   - a fresh schema built by the current migrations (nothing left over from old ones)
#   - the accounts in DROP_USERS removed with everything they own
#   - files one person uploaded more than once (same SHA-256) merged into the oldest
#     copy; playlists, projects, chat attachments and share links follow it
#   - stored paths rewritten from the old storage folder to this box's
#   - only files still referenced are copied into the storage folder
# The old box and the export are never modified: they are the way back.
#
# Settings (environment, defaults in brackets):
#   DROP_USERS     [michael,member,testuser1,testuser2]  demo/test accounts to remove
#   FORGE_CONF     [/etc/forge/server.conf]   new box config (db name, role, storage, binary)
#   FORGE_ENV      [/etc/forge/forge.env]     its secrets (FORGE_DB_PASSWORD, FORGE_JWT_SECRET)
#   FORGE_BIN      [/opt/forge/bin/forge-server]
#   FORGE_USER     [the owner of the storage folder]  account the server runs as
#   IMPORT_DB      [forge_import]             scratch database name
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DROP_USERS=${DROP_USERS:-michael,member,testuser1,testuser2}
FORGE_CONF=${FORGE_CONF:-/etc/forge/server.conf}
FORGE_ENV=${FORGE_ENV:-/etc/forge/forge.env}
FORGE_BIN=${FORGE_BIN:-/opt/forge/bin/forge-server}
IMPORT_DB=${IMPORT_DB:-forge_import}
BOOT_PORT=${BOOT_PORT:-18080}

say() { echo "[import] $*"; }
die() { echo "[import] ERROR: $*" >&2; exit 1; }

# key=value from a forge server.conf ('#' starts a comment, like the server's parser).
conf_get() { sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" "$1" | sed 's/#.*//; s/[[:space:]]*$//' | tail -1; }
# field=value inside the libpq db_connection string.
conn_get() { tr ' ' '\n' <<<"$1" | sed -n "s/^$2=//p" | tail -1; }

pg() { runuser -u postgres -- "$@"; }
psql_db() { pg psql -X -q -v ON_ERROR_STOP=1 -d "$@"; }

cmd_export() {
  local conf=${FORGE_CONF} out=${EXPORT_DIR:-$HOME/forge-export}
  [[ -r $conf ]] || conf=$(systemctl cat forge.service 2>/dev/null | sed -n 's/^Environment=FORGE_CONFIG=//p' | tail -1)
  [[ -n $conf ]] || die "can't find the old server.conf; set FORGE_CONF=/path/to/server.conf"
  local conn db storage
  conn=$(sudo cat "$conf" | sed -n 's/^[[:space:]]*db_connection[[:space:]]*=//p' | tail -1)
  db=$(conn_get "$conn" dbname); db=${db:-forge}
  storage=$(sudo cat "$conf" | sed -n 's/^[[:space:]]*storage_path[[:space:]]*=[[:space:]]*//p' | sed 's/#.*//; s/[[:space:]]*$//' | tail -1)
  [[ -d $storage ]] || die "storage folder $storage (from $conf) not found"
  mkdir -p "$out"
  say "dumping database '$db' (read-only)"
  sudo -u postgres pg_dump -Fc -d "$db" > "$out/forge.dump"
  say "packing $storage (skipping caches and unfinished uploads)"
  sudo tar -C "$storage" --exclude=./chunks --exclude=./visual -czf "$out/storage.tar.gz" .
  sudo chown "$(id -u):$(id -g)" "$out/storage.tar.gz"
  {
    echo "OLD_STORAGE=$storage"
    echo "OLD_DB=$db"
    echo "EXPORTED_AT=$(date -Is)"
    echo "EXPORTED_FROM=$(hostname)"
  } > "$out/info.env"
  (cd "$out" && sha256sum forge.dump storage.tar.gz info.env > SHA256SUMS)
  ls -lh "$out"
  say "done. Next: send the four files to the new box (docs/hosting-homebox.md, H2)"
}

# Start the current forge-server against $IMPORT_DB once, so its migrations run,
# then stop it. Uses a throwaway config: other port, scratch storage folder.
boot_migrate() {
  local work=$1 conf=$work/boot.conf log=$work/boot.log
  sed -e "s/^[[:space:]]*port[[:space:]]*=.*/port=$BOOT_PORT/" \
      -e "s/^[[:space:]]*storage_path[[:space:]]*=.*/storage_path=${work//\//\\/}\/boot-storage/" \
      -e "s/^[[:space:]]*log_file[[:space:]]*=.*/log_file=${work//\//\\/}\/server.log/" \
      -e "s/^[[:space:]]*bootstrap_admin_[a-z]*[[:space:]]*=.*//" \
      -e "/^[[:space:]]*db_connection[[:space:]]*=/s/dbname=[^ ]*/dbname=$IMPORT_DB/" \
      "$FORGE_CONF" > "$conf"
  mkdir -p "$work/boot-storage"; chown -R "$FORGE_USER" "$work"
  (
    set -a; # shellcheck disable=SC1090
    source "$FORGE_ENV"; set +a
    cd "$(dirname "$FORGE_BIN")"
    exec runuser -u "$FORGE_USER" -- env FORGE_DB_PASSWORD="${FORGE_DB_PASSWORD:-}" \
      FORGE_JWT_SECRET="${FORGE_JWT_SECRET:-}" "$FORGE_BIN" --config "$conf"
  ) > "$log" 2>&1 &
  local pid=$! ok=
  for _ in $(seq 1 120); do
    if curl -fsS -m 2 "http://127.0.0.1:$BOOT_PORT/api/health" 2>/dev/null | grep -q '"database":"connected"'; then ok=1; break; fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true
  [[ -n $ok ]] || { tail -30 "$log" "$work/server.log" 2>/dev/null; die "forge-server did not start on $IMPORT_DB (log above)"; }
}

prepare() {
  local dir=$1 work=$2
  [[ $EUID -eq 0 ]] || die "run with sudo"
  [[ -f $dir/forge.dump && -f $dir/storage.tar.gz && -f $dir/info.env ]] || die "$dir must hold forge.dump, storage.tar.gz, info.env, SHA256SUMS"
  (cd "$dir" && sha256sum --quiet -c SHA256SUMS) || die "checksum mismatch in $dir: copy the export again"
  [[ -r $FORGE_CONF && -r $FORGE_ENV ]] || die "$FORGE_CONF / $FORGE_ENV missing (do H1 first)"
  [[ -x $FORGE_BIN ]] || die "$FORGE_BIN missing (do H1 first)"
  # shellcheck disable=SC1091
  OLD_STORAGE=$(sed -n 's/^OLD_STORAGE=//p' "$dir/info.env")
  local conn; conn=$(conf_get "$FORGE_CONF" db_connection)
  LIVE_DB=$(conn_get "$conn" dbname); DB_ROLE=$(conn_get "$conn" user)
  NEW_STORAGE=$(conf_get "$FORGE_CONF" storage_path)
  [[ -n $LIVE_DB && -n $DB_ROLE && -n $NEW_STORAGE ]] || die "db_connection/storage_path not set in $FORGE_CONF"
  FORGE_USER=${FORGE_USER:-$(stat -c %U "$NEW_STORAGE")}
  if systemctl is-active --quiet forge 2>/dev/null; then die "forge.service is running; stop it first"; fi
  if pg psql -XAtc "SELECT 1 FROM pg_database WHERE datname = '$LIVE_DB'" | grep -q 1; then
    die "database $LIVE_DB already exists. To redo the import: sudo -u postgres dropdb $LIVE_DB"
  fi
  say "old storage: $OLD_STORAGE -> new: $NEW_STORAGE; database: $LIVE_DB (role $DB_ROLE); drop users: $DROP_USERS"

  say "restoring the export into scratch database $IMPORT_DB"
  pg dropdb --if-exists "$IMPORT_DB"
  pg createdb -O "$DB_ROLE" "$IMPORT_DB"
  # Postgres 14 leaves "public" owned by postgres; the app role must own it to restore and migrate.
  pg psql -XAtqd "$IMPORT_DB" -c "ALTER SCHEMA public OWNER TO $DB_ROLE"
  # Owned by the app role so the server can migrate it; old grants are not carried over.
  runuser -u postgres -- pg_restore --no-owner --no-privileges --role="$DB_ROLE" \
    --exit-on-error -d "$IMPORT_DB" < "$dir/forge.dump"
  say "bringing the old data up to the current schema"
  boot_migrate "$work"
}

clean() {
  local finish=$1
  psql_db "$IMPORT_DB" -v drop_users="$DROP_USERS" -v old_storage="$OLD_STORAGE" \
    -v new_storage="$NEW_STORAGE" -v finish="$finish" -f "$HERE/sql/clean.sql"
}

cmd_plan() {
  local dir=${1:?usage: clean-import.sh plan DIR}
  WORK=$(mktemp -d /tmp/forge-import.XXXXXX); local work=$WORK
  trap 'pg dropdb --if-exists "$IMPORT_DB" >/dev/null 2>&1; rm -rf "$WORK"' EXIT
  prepare "$dir" "$work"
  say "PRACTICE RUN: nothing below is kept"
  clean ROLLBACK
  echo
  say "practice run finished; scratch database removed, nothing changed."
  say "If the lists look right: sudo $0 run $dir"
}

cmd_run() {
  local dir=${1:?usage: clean-import.sh run DIR}
  WORK=$(mktemp -d /tmp/forge-import.XXXXXX); local work=$WORK
  trap 'rm -rf "$WORK"' EXIT
  prepare "$dir" "$work"
  clean COMMIT

  say "building a fresh schema with the current migrations"
  psql_db "$IMPORT_DB" -c "ALTER SCHEMA public RENAME TO old" -c "CREATE SCHEMA public AUTHORIZATION $DB_ROLE"
  boot_migrate "$work"
  say "copying the cleaned data into the fresh schema"
  psql_db "$IMPORT_DB" -f "$HERE/sql/copy.sql"

  say "copying the files still in use into $NEW_STORAGE"
  mkdir -p "$work/old-storage"
  tar -C "$work/old-storage" -xzf "$dir/storage.tar.gz"
  psql_db "$IMPORT_DB" -At -v p="$NEW_STORAGE/" > "$work/paths.txt" <<'SQL'
SELECT substr(path, length(:'p') + 1) FROM (
  SELECT filepath AS path FROM files
  UNION SELECT cover_art_path FROM media_metadata WHERE cover_art_path IS NOT NULL
  UNION SELECT thumb_path FROM image_metadata WHERE thumb_path IS NOT NULL) x
WHERE path LIKE :'p' || '%'
UNION
SELECT 'avatars/' || regexp_replace(avatar_path, '^.*/', '') FROM users WHERE avatar_path IS NOT NULL
ORDER BY 1;
SQL
  local missing=0
  mkdir -p "$NEW_STORAGE"
  while IFS= read -r rel; do
    if [[ -e $work/old-storage/$rel ]]; then
      (cd "$work/old-storage" && cp -a --parents -- "$rel" "$NEW_STORAGE/")
    else
      echo "  missing in export: $rel"; missing=$((missing + 1))
    fi
  done < "$work/paths.txt"
  chown -R "$FORGE_USER:" "$NEW_STORAGE"
  say "$(wc -l < "$work/paths.txt") files referenced, $missing missing from the export"

  pg psql -XAtqc "ALTER DATABASE $IMPORT_DB RENAME TO $LIVE_DB"
  say "done: clean database $LIVE_DB is ready. Start Forge: sudo systemctl start forge"
}

case "${1:-}" in
  export) shift; cmd_export "$@" ;;
  plan)   shift; cmd_plan "$@" ;;
  run)    shift; cmd_run "$@" ;;
  *) sed -n '2,14p' "$0"; exit 1 ;;
esac
