// Pure helpers for choosing + sanitizing the filename of a downloaded file.
// The download URL is /api/v1/files/:id/download (no name), so the name comes
// from explicit metadata, the Content-Disposition header, or the URL basename.

// Drop control characters (code < 32 and DEL=127) without a control-char regex
// literal, so the source stays plain ASCII.
function stripControlChars(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code !== 127) out += ch;
  }
  return out;
}

export function sanitizeDownloadFilename(name: string): string {
  let s = stripControlChars(name)
    .replace(/[/\\]/g, '_') // path separators -> safe
    .trim()
    .replace(/^\.+/, ''); // no leading dots (hidden files / traversal)

  if (s.length > 200) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 ? s.slice(dot) : '';
    s = s.slice(0, 200 - ext.length) + ext;
  }
  return s.length > 0 ? s : 'download.bin';
}

function lower(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(headers)) out[k.toLowerCase()] = headers[k];
  return out;
}

function fromContentDisposition(headers: Record<string, string>): string | null {
  const cd = lower(headers)['content-disposition'];
  if (!cd) return null;
  // RFC 5987 filename*=UTF-8''encoded takes precedence over plain filename.
  const star = cd.match(/filename\*\s*=\s*[^']*''([^;]+)/i);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* fall through to plain filename */
    }
  }
  const quoted = cd.match(/filename\s*=\s*"([^"]+)"/i);
  if (quoted?.[1]) return quoted[1];
  const bare = cd.match(/filename\s*=\s*([^;]+)/i);
  if (bare?.[1]) return bare[1].trim();
  return null;
}

function fromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return decodeURIComponent(last);
  } catch {
    /* not a parseable URL */
  }
  return null;
}

// Precedence: explicit name (file metadata) -> Content-Disposition -> URL basename
// -> "download.bin". Result is always sanitized and non-empty.
export function pickFileName(
  explicit: string | undefined,
  headers: Record<string, string>,
  url: string,
): string {
  const candidate =
    (explicit && explicit.trim()) ||
    fromContentDisposition(headers) ||
    fromUrl(url) ||
    'download.bin';
  return sanitizeDownloadFilename(candidate);
}
