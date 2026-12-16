import { describe, it, expect } from 'vitest';
import { pickFileName, sanitizeDownloadFilename } from './downloadFilename.ts';

const DL_URL = 'http://localhost:8080/api/v1/files/123/download';

describe('sanitizeDownloadFilename', () => {
  it('replaces path separators', () => {
    expect(sanitizeDownloadFilename('a/b\\c.txt')).toBe('a_b_c.txt');
  });

  it('strips control chars and null bytes', () => {
    const bel = String.fromCharCode(7);
    const nul = String.fromCharCode(0);
    expect(sanitizeDownloadFilename(`report${bel}${nul}.pdf`)).toBe('report.pdf');
  });

  it('removes leading dots (no hidden/traversal names)', () => {
    expect(sanitizeDownloadFilename('...secret.txt')).toBe('secret.txt');
  });

  it('falls back to download.bin when empty after sanitizing', () => {
    expect(sanitizeDownloadFilename('   ')).toBe('download.bin');
    expect(sanitizeDownloadFilename('')).toBe('download.bin');
  });

  it('caps length while preserving the extension', () => {
    const long = 'a'.repeat(300) + '.jpg';
    const out = sanitizeDownloadFilename(long);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith('.jpg')).toBe(true);
  });
});

describe('pickFileName', () => {
  it('prefers an explicit filename', () => {
    expect(pickFileName('report.pdf', {}, DL_URL)).toBe('report.pdf');
  });

  it('falls back to a quoted Content-Disposition filename', () => {
    const headers = { 'Content-Disposition': 'attachment; filename="photo.png"' };
    expect(pickFileName(undefined, headers, DL_URL)).toBe('photo.png');
  });

  it('honors RFC 5987 filename* over plain filename', () => {
    const headers = {
      'content-disposition':
        'attachment; filename="fallback.bin"; ' + "filename*=UTF-8''na%C3%AFve.txt",
    };
    expect(pickFileName(undefined, headers, DL_URL)).toBe('naïve.txt');
  });

  it('falls back to the URL basename when no name is available', () => {
    expect(pickFileName(undefined, {}, 'http://h/files/cover.jpg')).toBe('cover.jpg');
  });

  it('returns the bare download-endpoint basename when nothing better exists', () => {
    expect(pickFileName(undefined, {}, DL_URL)).toBe('download');
  });

  it('sanitizes whatever source it picks (separators replaced, leading dots dropped)', () => {
    // '/' -> '_' gives '.._.._etc_passwd', then leading dots are stripped.
    expect(pickFileName('../../etc/passwd', {}, DL_URL)).toBe('_.._etc_passwd');
  });
});
