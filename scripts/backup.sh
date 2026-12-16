#!/usr/bin/env bash
# Forge backup: pg_dump + restic to a local repo and a Backblaze B2 repo.
# Config comes from the environment (systemd: /etc/forge/backup.env):
#   PGPASSWORD, RESTIC_PASSWORD, FORGE_BACKUP_LOCAL_REPO,
#   and optionally FORGE_BACKUP_B2_REPO + B2_ACCOUNT_ID + B2_ACCOUNT_KEY
#   (when unset, the off-site leg is skipped and the run is local-only)
#   and optionally FORGE_BACKUP_DRIVE_REPO: a second local repo on another drive
#   (the offline library drive, docs/offline.md). It is the copy that counts in an
#   internet outage. Skipped with a warning when that drive isn't mounted.
# Deployment layout:
#   FORGE_BACKUP_PG_MODE=host (default)  pg_dump against Postgres on localhost
#                                        (bare-metal systemd install)
#   FORGE_BACKUP_PG_MODE=compose         pg_dump inside the deploy/ compose stack's
#                                        postgres container (no host port needed);
#                                        FORGE_COMPOSE_FILE overrides the compose file
#   FORGE_BACKUP_STORAGE                 storage dir to back up (default
#                                        /var/lib/forge/storage; for compose, the
#                                        forgedata volume's host path + /storage)
#   FORGE_BACKUP_DB / FORGE_BACKUP_DB_USER  database and role to dump (default forge / forge;
#                                        homebox uses forge_live, docs/hosting-homebox.md)
# See docs/backups.md for setup and the restore runbook.
set -euo pipefail
# The dump is the whole database in plain text (password hashes, sessions, notes): nothing
# this script writes is readable by other accounts (audit A-4). last-success is opened up below.
umask 077

STAGING=/var/backups/forge/staging
STORAGE=${FORGE_BACKUP_STORAGE:-/var/lib/forge/storage}
PG_MODE=${FORGE_BACKUP_PG_MODE:-host}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
COMPOSE_FILE=${FORGE_COMPOSE_FILE:-$SCRIPT_DIR/../deploy/docker-compose.yml}
KEEP=(--keep-daily 14 --keep-weekly 8 --keep-monthly 12)
DB_DUMP="$STAGING/forge.dump"
DB_NAME=${FORGE_BACKUP_DB:-forge}
DB_USER=${FORGE_BACKUP_DB_USER:-forge}

mkdir -p "$STAGING"

echo "[backup] dumping database"
# Dump to .tmp then mv so a failed dump never clobbers the last good one.
case "$PG_MODE" in
  host)
    pg_dump -Fc -h localhost -U "$DB_USER" -d "$DB_NAME" -f "$DB_DUMP.tmp"
    ;;
  compose)
    docker compose -f "$COMPOSE_FILE" exec -T postgres \
      pg_dump -Fc -U "$DB_USER" -d "$DB_NAME" > "$DB_DUMP.tmp"
    ;;
  *)
    echo "[backup] unknown FORGE_BACKUP_PG_MODE '$PG_MODE' (expected host or compose)" >&2
    exit 1
    ;;
esac
mv "$DB_DUMP.tmp" "$DB_DUMP"

REPOS=("$FORGE_BACKUP_LOCAL_REPO")
if [[ -n "${FORGE_BACKUP_DRIVE_REPO:-}" ]]; then
  # A repo on an unmounted drive would silently land on the system disk instead.
  drive_parent=$(dirname "$FORGE_BACKUP_DRIVE_REPO")
  if [[ -d "$drive_parent" ]] && findmnt -T "$drive_parent" -n -o TARGET | grep -vqx /; then
    REPOS+=("$FORGE_BACKUP_DRIVE_REPO")
  else
    echo "[backup] WARNING: $FORGE_BACKUP_DRIVE_REPO is not on a mounted drive; drive copy skipped" >&2
    DRIVE_SKIPPED=1
  fi
fi
if [[ -n "${FORGE_BACKUP_B2_REPO:-}" ]]; then
  REPOS+=("$FORGE_BACKUP_B2_REPO")
else
  echo "[backup] FORGE_BACKUP_B2_REPO not set — local repo only (no off-site copy)"
fi

for repo in "${REPOS[@]}"; do
  echo "[backup] repo: $repo"
  restic -r "$repo" backup --tag forge "$STAGING" "$STORAGE"
  restic -r "$repo" forget --prune "${KEEP[@]}"
  restic -r "$repo" check
done

# Exit non-zero (after the other repos ran) so the timer shows the missed drive
# copy, and leave last-success alone: it means every configured repo got a copy.
if [[ -n "${DRIVE_SKIPPED:-}" ]]; then exit 2; fi
date -Is > /var/backups/forge/last-success
# Forge reads it for the dashboard's backup age (backup_status_path).
chmod 644 /var/backups/forge/last-success
echo "[backup] done"
