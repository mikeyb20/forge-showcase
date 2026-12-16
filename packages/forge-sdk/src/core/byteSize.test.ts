import { describe, expect, it } from 'vitest';
import { formatBytes } from './byteSize.ts';

describe('formatBytes', () => {
  it('gives "0 B" for zero, negative and non-finite input', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-1)).toBe('0 B');
    expect(formatBytes(-1024)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  });

  it('shows whole bytes below 1 KB', () => {
    expect(formatBytes(1)).toBe('1 B');
    expect(formatBytes(900)).toBe('900 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(0.4)).toBe('0 B');
  });

  it('shows one decimal from KB up, on 1024 boundaries', () => {
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1048576)).toBe('1.0 MB');
    expect(formatBytes(1572864)).toBe('1.5 MB');
    expect(formatBytes(1073741824)).toBe('1.0 GB');
    expect(formatBytes(2.5 * 1024 ** 4)).toBe('2.5 TB');
  });

  it('keeps toFixed rounding just under a boundary', () => {
    expect(formatBytes(1024 * 1024 - 1)).toBe('1024.0 KB');
  });

  it('caps at TB by default', () => {
    expect(formatBytes(1024 ** 5)).toBe('1024.0 TB');
  });

  it('caps at maxUnit when given', () => {
    expect(formatBytes(5 * 1024 ** 4, { maxUnit: 'GB' })).toBe('5120.0 GB');
    expect(formatBytes(1.5 * 1024 ** 3, { maxUnit: 'MB' })).toBe('1536.0 MB');
    expect(formatBytes(1536, { maxUnit: 'MB' })).toBe('1.5 KB');
    expect(formatBytes(500, { maxUnit: 'MB' })).toBe('500 B');
    expect(formatBytes(4096, { maxUnit: 'B' })).toBe('4096 B');
  });
});
