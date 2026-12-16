import { groupMessages, type ChatRow, type Message } from '@forge/sdk';

/** The device's time zone, for day and time lines (AC-75, AC-76). */
export const DEVICE_TIME_ZONE: string = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/**
 * Rows for the phone thread's inverted FlatList (M-18): the SDK grouping (D-39), newest row
 * first. Inside a group the bubbles stay oldest first, so a group reads top to bottom.
 */
export function threadRows(
  messages: readonly Message[],
  myUserId: number | null | undefined,
  timeZone: string = DEVICE_TIME_ZONE,
  now: Date = new Date(),
): ChatRow[] {
  return groupMessages(messages, myUserId, timeZone, now).reverse();
}
