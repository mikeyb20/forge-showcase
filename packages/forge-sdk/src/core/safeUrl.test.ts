import { describe, expect, it } from 'vitest';
import { safeHttpUrl } from './safeUrl.ts';

describe('safeHttpUrl', () => {
  it('keeps http and https links, trimmed', () => {
    expect(safeHttpUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHttpUrl('  HTTP://example.com ')).toBe('HTTP://example.com');
  });

  it('drops empty and non-http(s) values', () => {
    for (const v of [null, undefined, '', '   ', 'javascript:alert(1)', 'JavaScript:x',
      'data:text/html,x', 'vbscript:x', '//evil.example', 'ftp://x', 'https://', 'http:///x']) {
      expect(safeHttpUrl(v)).toBeNull();
    }
  });
});
