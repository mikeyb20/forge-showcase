import { formatDistanceStrict } from 'date-fns';

/** A backup older than this is overdue: the same 26 h (93600 s) limit that
 *  scripts/outage-drill.sh checks against /var/backups/forge/last-success. */
export const BACKUP_STALE_HOURS = 26;

export interface BackupStatus {
  text: string;
  stale: boolean;
}

/** "Backup: 5 hours ago" / "Backup: never" for the System Stats widget.
 *  `undefined` (a server that does not report it) gives null: show nothing. */
export function describeBackup(
  lastBackupAt: string | null | undefined,
  now: Date = new Date(),
): BackupStatus | null {
  if (lastBackupAt === undefined) return null;
  const at = lastBackupAt === null ? NaN : new Date(lastBackupAt).getTime();
  if (Number.isNaN(at)) return { text: 'Backup: never', stale: true };
  const ageMs = now.getTime() - at;
  return {
    text: `Backup: ${formatDistanceStrict(at, now, { addSuffix: true })}`,
    stale: ageMs > BACKUP_STALE_HOURS * 60 * 60 * 1000,
  };
}
