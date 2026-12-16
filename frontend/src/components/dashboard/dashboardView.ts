import type { WidgetType } from '@forge/sdk';

/**
 * Pure helpers for the Dashboard layout (fix item 60): the greeting, the widgets My day already
 * covers, and how many grid rows a widget's content needs.
 */

/** "Good morning" before noon, "Good afternoon" before 6 PM, else "Good evening" (local time). */
export function greetingFor(now: Date): string {
  const h = now.getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

/** "Thursday, December 10" (no year: it's today). */
export function dashboardDate(now: Date): string {
  return now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

/**
 * Widgets that repeat what the My day column shows (agenda and to-dos). They stay saved in the
 * layout and come back as soon as My day isn't on screen (narrower window, or the column folded).
 */
export const MY_DAY_DUPLICATES: readonly WidgetType[] = ['calendar', 'todos'];

/** Grid geometry shared by WidgetGrid and the row fitting below. */
export const GRID_ROW_HEIGHT = 120;
export const GRID_MARGIN = 16;

/**
 * Rows a widget needs to show `contentPx` of content plus its header and padding, never more than
 * the saved height (the saved height is the most the user gave it) and never under the widget's
 * minimum. `chromePx` = header + body padding + borders.
 */
export function fitRows(contentPx: number, chromePx: number, savedRows: number, minRows = 1): number {
  if (!Number.isFinite(contentPx) || contentPx <= 0) return savedRows;
  const px = contentPx + chromePx;
  const rows = Math.ceil((px + GRID_MARGIN) / (GRID_ROW_HEIGHT + GRID_MARGIN));
  return Math.max(minRows, Math.min(savedRows, rows));
}
