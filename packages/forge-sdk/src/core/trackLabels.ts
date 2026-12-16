/**
 * Track labels shared by the web and mobile players, so a track reads the same
 * on both: the title and the m:ss clock.
 */

/**
 * The tag title, trimmed; without one, the filename minus its extension
 * ("Low Tide.Engine.flac" → "Low Tide.Engine"). A name that is only an
 * extension (".flac") is shown whole rather than as an empty string.
 */
export function trackTitle(t: { title?: string | null; filename: string }): string {
  const title = t.title?.trim();
  if (title) return title;
  return t.filename.replace(/\.[^./]+$/, '') || t.filename;
}

/**
 * Seconds as m:ss (minutes are not wrapped into hours: 3725 s → "62:05").
 * Unknown, negative or non-finite values give `fallback` ("--:--" by default;
 * the player bar's running clock passes "0:00").
 */
export function formatTrackTime(seconds: number | null | undefined, fallback = '--:--'): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return fallback;
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}
