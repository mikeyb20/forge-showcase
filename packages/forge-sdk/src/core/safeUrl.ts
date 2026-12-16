/**
 * Return the URL trimmed if it is an http(s) link, else null.
 *
 * Use before rendering a user-supplied URL as a link: javascript:, data: and
 * other schemes would run or render on click. The server rejects them on
 * save (projects), but rows saved before that check may still hold them.
 */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  const url = raw?.trim();
  if (!url) return null;
  return /^https?:\/\/[^\s/]/i.test(url) ? url : null;
}
