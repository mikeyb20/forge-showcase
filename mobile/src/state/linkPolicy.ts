import { resolveNotificationDeeplink, type DeeplinkTarget } from './deeplink.ts';

/**
 * Audit A-25 (public-Forge hardening): what a tapped link in user content (note and project
 * markdown, bookmark and project links) may do. Only http, https and mailto leave the app;
 * a site path like /notes/12 opens that screen; every other scheme (intent:, file:, sms:,
 * market:, javascript:, app schemes) is ignored, so a shared note can't launch other apps.
 */
export type LinkDecision =
  | { kind: 'open'; url: string }
  | { kind: 'route'; target: DeeplinkTarget }
  | { kind: 'ignore' };

const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

export function decideLink(raw: string | null | undefined): LinkDecision {
  if (typeof raw !== 'string') return { kind: 'ignore' };
  // Browsers drop tabs/newlines inside a scheme ("java\nscript:"); refuse anything with control chars.
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return { kind: 'ignore' };
  }
  const url = raw.trim();
  if (url.length === 0) return { kind: 'ignore' };
  if (url.startsWith('/') && !url.startsWith('//')) {
    const target = resolveNotificationDeeplink(url);
    return target ? { kind: 'route', target } : { kind: 'ignore' };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: 'ignore' };
  }
  if (!EXTERNAL_SCHEMES.has(parsed.protocol)) return { kind: 'ignore' };
  if (parsed.protocol !== 'mailto:' && !parsed.hostname) return { kind: 'ignore' };
  return { kind: 'open', url };
}
