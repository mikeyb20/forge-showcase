import { describe, expect, test } from 'vitest';
import {
  ALLOW_HTTP,
  HTTPS_ONLY_MESSAGE,
  checkServerUrl,
  isPrivateHost,
  parseServerUrl,
  resolveStoredServer,
  warnOnInsecure,
} from './network.ts';

describe('parseServerUrl', () => {
  test('adds https when scheme missing', () => {
    const u = parseServerUrl('example.com');
    expect(u).not.toBeNull();
    expect(u!.protocol).toBe('https:');
    expect(u!.hostname).toBe('example.com');
  });

  test('preserves explicit http scheme', () => {
    const u = parseServerUrl('http://192.168.1.1:8080');
    expect(u).not.toBeNull();
    expect(u!.protocol).toBe('http:');
    expect(u!.port).toBe('8080');
  });

  test('preserves explicit https scheme', () => {
    const u = parseServerUrl('https://forge.example.com');
    expect(u!.protocol).toBe('https:');
  });

  test('rejects ftp scheme', () => {
    expect(parseServerUrl('ftp://x')).toBeNull();
  });

  test('rejects empty input', () => {
    expect(parseServerUrl('')).toBeNull();
    expect(parseServerUrl('   ')).toBeNull();
  });

  test('rejects malformed URL', () => {
    expect(parseServerUrl('http://')).toBeNull();
  });
});

describe('isPrivateHost', () => {
  test('10/8 range', () => {
    expect(isPrivateHost('10.0.0.1')).toBe(true);
    expect(isPrivateHost('10.255.255.255')).toBe(true);
  });

  test('192.168/16 range', () => {
    expect(isPrivateHost('192.168.1.1')).toBe(true);
    expect(isPrivateHost('192.168.255.255')).toBe(true);
    expect(isPrivateHost('192.169.0.1')).toBe(false);
  });

  test('172.16/12 boundaries', () => {
    expect(isPrivateHost('172.15.0.1')).toBe(false);
    expect(isPrivateHost('172.16.0.1')).toBe(true);
    expect(isPrivateHost('172.31.255.255')).toBe(true);
    expect(isPrivateHost('172.32.0.1')).toBe(false);
  });

  test('100.64/10 CGNAT (Tailscale)', () => {
    expect(isPrivateHost('100.63.0.1')).toBe(false);
    expect(isPrivateHost('100.64.0.1')).toBe(true);
    expect(isPrivateHost('100.127.255.255')).toBe(true);
    expect(isPrivateHost('100.128.0.1')).toBe(false);
  });

  test('loopback', () => {
    expect(isPrivateHost('127.0.0.1')).toBe(true);
    expect(isPrivateHost('localhost')).toBe(true);
  });

  test('public IPs are not private', () => {
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('1.1.1.1')).toBe(false);
  });

  test('non-IP hostnames are not private', () => {
    expect(isPrivateHost('example.com')).toBe(false);
    expect(isPrivateHost('forge.example.com')).toBe(false);
  });
});

describe('warnOnInsecure', () => {
  test('https returns no warning', () => {
    const u = new URL('https://example.com');
    expect(warnOnInsecure(u)).toEqual({ allow: true, warning: null });
  });

  test('http on private host returns no warning', () => {
    const u = new URL('http://192.168.1.1:8080');
    expect(warnOnInsecure(u)).toEqual({ allow: true, warning: null });
  });

  test('http on public host warns', () => {
    const u = new URL('http://example.com');
    const result = warnOnInsecure(u);
    expect(result.allow).toBe(true);
    expect(result.warning).toMatch(/HTTPS/);
  });
});

describe('checkServerUrl (N10 HTTPS-only release)', () => {
  test('https is always allowed', () => {
    expect(checkServerUrl(new URL('https://forge.example.com'), false)).toEqual({ ok: true, warning: null });
    expect(checkServerUrl(new URL('https://forge.example.com'), true)).toEqual({ ok: true, warning: null });
  });

  test('release build refuses http, even on a private or tailnet address', () => {
    for (const raw of ['http://forge.example.com', 'http://192.168.1.5:8080', 'http://100.101.1.2', 'http://localhost:8080']) {
      expect(checkServerUrl(new URL(raw), false)).toEqual({ ok: false, error: HTTPS_ONLY_MESSAGE });
    }
  });

  test('dev build allows http, warning only for public hosts', () => {
    expect(checkServerUrl(new URL('http://192.168.1.5:8080'), true)).toEqual({ ok: true, warning: null });
    const pub = checkServerUrl(new URL('http://forge.example.com'), true);
    expect(pub.ok).toBe(true);
    if (pub.ok) expect(pub.warning).toMatch(/HTTPS/);
  });

  test('ALLOW_HTTP is false outside React Native (no __DEV__)', () => {
    expect(ALLOW_HTTP).toBe(false);
  });
});

describe('resolveStoredServer', () => {
  test('nothing saved -> onboard', () => {
    expect(resolveStoredServer(null, false)).toEqual({ kind: 'none' });
    expect(resolveStoredServer('  ', false)).toEqual({ kind: 'none' });
  });

  test('saved https origin is used', () => {
    expect(resolveStoredServer('https://box.tail1.ts.net', false)).toEqual({
      kind: 'ok',
      baseUrl: 'https://box.tail1.ts.net',
    });
  });

  test('saved http origin is refused in a release build, kept in dev', () => {
    expect(resolveStoredServer('http://192.168.1.5:8080', false)).toEqual({
      kind: 'refused',
      previous: 'http://192.168.1.5:8080',
      notice: HTTPS_ONLY_MESSAGE,
    });
    expect(resolveStoredServer('http://192.168.1.5:8080', true)).toEqual({
      kind: 'ok',
      baseUrl: 'http://192.168.1.5:8080',
    });
  });

  test('garbage is refused', () => {
    expect(resolveStoredServer('ftp://x', false).kind).toBe('refused');
  });
});
