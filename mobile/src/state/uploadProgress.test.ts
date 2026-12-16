import { describe, it, expect } from 'vitest';
import {
  CHUNKED_UPLOAD_THRESHOLD_BYTES,
  isChunked,
  percentLoaded,
  formatBytesProgress,
} from './uploadProgress.ts';

describe('uploadProgress', () => {
  describe('isChunked', () => {
    it('returns true at exactly the 10MB threshold', () => {
      expect(isChunked(CHUNKED_UPLOAD_THRESHOLD_BYTES)).toBe(true);
    });

    it('returns false one byte below the threshold', () => {
      expect(isChunked(CHUNKED_UPLOAD_THRESHOLD_BYTES - 1)).toBe(false);
    });
  });

  describe('percentLoaded', () => {
    it('returns 50 for the happy path', () => {
      expect(percentLoaded({ loaded: 50, total: 100 })).toBe(50);
    });

    it('returns 0 (not NaN) when total is 0', () => {
      expect(percentLoaded({ loaded: 0, total: 0 })).toBe(0);
    });

    it('floors fractional progress (50.99 -> 50)', () => {
      expect(percentLoaded({ loaded: 5099, total: 10000 })).toBe(50);
    });

    it('clamps to 100 when loaded exceeds total', () => {
      expect(percentLoaded({ loaded: 150, total: 100 })).toBe(100);
    });
  });

  describe('formatBytesProgress', () => {
    it('formats both sides via fileSize', () => {
      expect(formatBytesProgress({ loaded: 1024, total: 2048 })).toBe('1.0 KB / 2.0 KB');
    });
  });
});
