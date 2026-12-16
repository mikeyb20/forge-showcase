import { describe, expect, test } from 'vitest';
import {
  getPreviewKind,
  isTextFile,
  isPdfFile,
  TEXT_PREVIEW_MAX_BYTES,
  PDF_PREVIEW_MAX_BYTES,
} from './filePreview.ts';
import { isImageFile } from '../api/images.ts';

const f = (mime: string | null, size = 100) => ({ mime_type: mime, size_bytes: size });

describe('isImageFile', () => {
  test('true for image/*', () => expect(isImageFile(f('image/png'))).toBe(true));
  test('false for non-image / null', () => {
    expect(isImageFile(f('text/plain'))).toBe(false);
    expect(isImageFile(f(null))).toBe(false);
  });
});

describe('isTextFile', () => {
  test('true for text/* and allow-listed app types', () => {
    expect(isTextFile(f('text/plain'))).toBe(true);
    expect(isTextFile(f('application/json'))).toBe(true);
  });
  test('false for binary / null', () => {
    expect(isTextFile(f('application/octet-stream'))).toBe(false);
    expect(isTextFile(f(null))).toBe(false);
  });
});

describe('isPdfFile', () => {
  test('true only for application/pdf', () => {
    expect(isPdfFile(f('application/pdf'))).toBe(true);
    expect(isPdfFile(f('image/png'))).toBe(false);
    expect(isPdfFile(f(null))).toBe(false);
  });
});

describe('getPreviewKind', () => {
  test("'image' for images", () => expect(getPreviewKind(f('image/jpeg'))).toBe('image'));
  test("'pdf' for a small PDF", () =>
    expect(getPreviewKind(f('application/pdf', 10))).toBe('pdf'));
  test("'pdf' exactly at the cap", () =>
    expect(getPreviewKind(f('application/pdf', PDF_PREVIEW_MAX_BYTES))).toBe('pdf'));
  test("'none' for a PDF over the cap", () =>
    expect(getPreviewKind(f('application/pdf', PDF_PREVIEW_MAX_BYTES + 1))).toBe('none'));
  test("'text' for small text", () => expect(getPreviewKind(f('text/markdown', 10))).toBe('text'));
  test("'none' for text over the cap", () =>
    expect(getPreviewKind(f('text/plain', TEXT_PREVIEW_MAX_BYTES + 1))).toBe('none'));
  test("'text' exactly at the cap", () =>
    expect(getPreviewKind(f('text/plain', TEXT_PREVIEW_MAX_BYTES))).toBe('text'));
  test("'none' for binary / null", () => {
    expect(getPreviewKind(f('application/zip'))).toBe('none');
    expect(getPreviewKind(f(null))).toBe('none');
  });
});
