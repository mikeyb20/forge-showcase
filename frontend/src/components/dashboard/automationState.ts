import { SdkError } from '@forge/sdk';

/** Message for a failed To-dos / Focus Projects load: 403 and 503 get fixed
 *  wording (the data is the automation owner's alone; 503 means the server
 *  has no automation_repo), anything else its own message. */
export function automationErrorMessage(err: unknown): string {
  if (err instanceof SdkError) {
    if (err.status === 403) return 'Only the automation owner can see this.';
    if (err.status === 503) return 'Connect the automation repo in settings.';
  }
  return err instanceof Error ? err.message : 'Failed to load';
}

/** Whole days between an ISO time and now, or null when it does not parse. */
export function daysSince(iso: string, now: Date = new Date()): number | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

export const AUTOMATION_REFRESH_MS = 10 * 60 * 1000;
