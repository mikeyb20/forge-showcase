function isIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (part.length === 0) return false;
    if (!/^\d+$/.test(part)) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

export function isPrivateHost(hostname: string): boolean {
  if (hostname === 'localhost') return true;
  if (!isIpv4(hostname)) return false;

  const [a, b] = hostname.split('.').map(Number);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  return false;
}

export function parseServerUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return null;
  }
  const candidate = schemeMatch ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * N10 (public-Forge hardening): a release build talks to its server over HTTPS only. Plain
 * http:// is allowed only in a dev build (Metro / `expo run:android` debug), where the debug
 * manifest also turns Android cleartext back on. React Native sets `__DEV__`; Node tests don't.
 */
export const ALLOW_HTTP: boolean =
  typeof (globalThis as { __DEV__?: unknown }).__DEV__ === 'boolean'
    ? ((globalThis as { __DEV__?: boolean }).__DEV__ as boolean)
    : false;

export const HTTPS_ONLY_MESSAGE =
  'This app only connects over HTTPS. Use your server\'s https:// address.';

export type ServerUrlCheck =
  | { ok: true; warning: string | null }
  | { ok: false; error: string };

/** Decide whether a parsed server URL may be used. `allowHttp` is ALLOW_HTTP outside tests. */
export function checkServerUrl(url: URL, allowHttp: boolean): ServerUrlCheck {
  if (url.protocol === 'https:') return { ok: true, warning: null };
  if (!allowHttp) return { ok: false, error: HTTPS_ONLY_MESSAGE };
  return { ok: true, warning: warnOnInsecure(url).warning };
}

export type StoredServer =
  | { kind: 'none' }
  | { kind: 'ok'; baseUrl: string }
  /** A saved address this build may not use (e.g. an old http:// one): re-onboard with a notice. */
  | { kind: 'refused'; previous: string; notice: string };

/** What to do at boot with the saved server address. */
export function resolveStoredServer(raw: string | null, allowHttp: boolean): StoredServer {
  if (raw === null || raw.trim().length === 0) return { kind: 'none' };
  const url = parseServerUrl(raw);
  if (url === null) return { kind: 'refused', previous: raw, notice: 'The saved server address is not valid.' };
  const check = checkServerUrl(url, allowHttp);
  if (!check.ok) return { kind: 'refused', previous: raw, notice: check.error };
  return { kind: 'ok', baseUrl: url.origin };
}

export interface InsecureCheck {
  allow: boolean;
  warning: string | null;
}

export function warnOnInsecure(url: URL): InsecureCheck {
  if (url.protocol === 'https:') return { allow: true, warning: null };
  if (isPrivateHost(url.hostname)) return { allow: true, warning: null };
  return {
    allow: true,
    warning: 'Insecure (HTTP) connection. Use HTTPS for public servers.',
  };
}
