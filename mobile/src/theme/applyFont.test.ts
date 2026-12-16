import { describe, expect, test } from 'vitest';
import { applyFont } from './applyFont.ts';

const sheet = {
  container: { flex: 1, backgroundColor: '#000' },
  body: { color: '#fff', fontSize: 16 },
  title: { color: '#fff', fontSize: 20, fontWeight: '700' as const },
  medium: { fontSize: 14, fontWeight: '500' as const },
  code: { fontSize: 13, fontFamily: 'monospace' },
};

// AC-143: all text uses the picked font through the shared makeStyles sheets.
describe('applyFont', () => {
  test('the device font leaves every style untouched', () => {
    expect(applyFont(sheet, 'system')).toBe(sheet);
  });

  test('text styles get the regular face; 600+ get the bold face without a second bold', () => {
    const out = applyFont(sheet, 'opendyslexic');
    expect(out.container).toEqual(sheet.container);
    expect(out.body).toEqual({ color: '#fff', fontSize: 16, fontFamily: 'OpenDyslexic-Regular' });
    expect(out.title).toEqual({ color: '#fff', fontSize: 20, fontFamily: 'OpenDyslexic-Bold' });
    expect(out.medium).toEqual({ fontSize: 14, fontWeight: '500', fontFamily: 'OpenDyslexic-Regular' });
  });

  test('a style with its own fontFamily (monospace) keeps it', () => {
    expect(applyFont(sheet, 'lexend').code).toEqual(sheet.code);
  });

  test('Inter is applied like any other bundled font', () => {
    expect(applyFont(sheet, 'inter').body).toMatchObject({ fontFamily: 'Inter-Regular' });
  });
});
