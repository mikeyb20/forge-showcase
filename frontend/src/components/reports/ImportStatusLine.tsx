import { formatLastChecked } from '@forge/sdk';
import type { AutomationImportStatus } from '@forge/sdk';

/** "Last checked 05:20", plus the error when the last check failed (D-32). */
export function ImportStatusLine({ status }: { status: AutomationImportStatus | null }) {
  if (!status) return null;
  const when = formatLastChecked(status.lastRunAt);
  if (!when) return null;
  return (
    <p className="text-xs text-text-muted" data-testid="import-status">
      {when}
      {!status.ok && status.error && (
        <span className="text-warning"> · Failed: {status.error}</span>
      )}
    </p>
  );
}
