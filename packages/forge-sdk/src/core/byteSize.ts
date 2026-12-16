/** Human-readable byte sizes for web and mobile (file rows, uploads, quotas, stats). */

export type ByteUnit = 'B' | 'KB' | 'MB' | 'GB' | 'TB';

const BYTE_UNITS: readonly ByteUnit[] = ['B', 'KB', 'MB', 'GB', 'TB'];

export interface FormatBytesOptions {
  /** Largest unit to scale up to; bigger values stay in this unit (e.g. "2048.0 GB"). Default `'TB'`. */
  maxUnit?: ByteUnit;
}

/**
 * Binary (1024-based) size with the JEDEC labels the apps already show:
 * whole bytes below 1 KB ("900 B"), one decimal above ("1.5 KB", "1.0 GB").
 * Zero, negative and non-finite input give "0 B".
 */
export function formatBytes(bytes: number, options: FormatBytesOptions = {}): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const maxIndex = BYTE_UNITS.indexOf(options.maxUnit ?? 'TB');
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), maxIndex));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${BYTE_UNITS[i]}`;
}
