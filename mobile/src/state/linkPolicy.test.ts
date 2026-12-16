import { describe, expect, test } from 'vitest';
import { decideLink } from './linkPolicy.ts';

describe('decideLink (audit A-25)', () => {
  test('http, https and mailto open', () => {
    expect(decideLink('https://example.com/a?b=1')).toEqual({ kind: 'open', url: 'https://example.com/a?b=1' });
    expect(decideLink(' http://192.168.1.5:8080/x ')).toEqual({ kind: 'open', url: 'http://192.168.1.5:8080/x' });
    expect(decideLink('mailto:someone@example.com')).toEqual({ kind: 'open', url: 'mailto:someone@example.com' });
    expect(decideLink('HTTPS://EXAMPLE.COM')).toEqual({ kind: 'open', url: 'HTTPS://EXAMPLE.COM' });
  });

  test('other schemes are ignored', () => {
    for (const raw of [
      'intent://scan/#Intent;scheme=zxing;package=com.example;end',
      'file:///sdcard/Download/x.apk',
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'sms:+15555550100?body=hi',
      'tel:+15555550100',
      'market://details?id=com.example',
      'content://com.android.providers/x',
      'data:text/html,<b>x</b>',
      'whatsapp://send?text=hi',
      'forge://notes/1',
    ]) {
      expect(decideLink(raw)).toEqual({ kind: 'ignore' });
    }
  });

  test('control characters and junk are ignored', () => {
    expect(decideLink('java\nscript:alert(1)')).toEqual({ kind: 'ignore' });
    expect(decideLink('https://exa\tmple.com')).toEqual({ kind: 'ignore' });
    expect(decideLink('')).toEqual({ kind: 'ignore' });
    expect(decideLink(null)).toEqual({ kind: 'ignore' });
    expect(decideLink('not a url')).toEqual({ kind: 'ignore' });
    expect(decideLink('http://')).toEqual({ kind: 'ignore' });
  });

  test('site paths open in-app screens, unknown paths are ignored', () => {
    expect(decideLink('/notes/12')).toEqual({
      kind: 'route',
      target: { stack: 'Notes', screen: 'NoteDetail', params: { noteId: 12 } },
    });
    expect(decideLink('/projects/3')).toEqual({
      kind: 'route',
      target: { stack: 'Projects', screen: 'ProjectDetail', params: { projectId: 3 } },
    });
    expect(decideLink('/admin/users')).toEqual({ kind: 'ignore' });
    expect(decideLink('/notes/../files/1')).toEqual({ kind: 'ignore' });
    expect(decideLink('//evil.example.com/x')).toEqual({ kind: 'ignore' });
  });
});
