import { describe, expect, test } from 'vitest';
import {
  formatDateLabel,
  groupImagesByDate,
  photoTimestamp,
} from './photoTimeline.ts';
import type { ImageListItem } from '../types/image.ts';

function item(fileId: number, takenAt: string | null, createdAt: string): ImageListItem {
  return {
    fileId,
    filename: `img${fileId}.jpg`,
    mimeType: 'image/jpeg',
    sizeBytes: 100,
    width: 10,
    height: 10,
    orientation: 1,
    takenAt,
    createdAt,
    cameraMake: null,
    cameraModel: null,
    thumbnailUrl: `/api/v1/files/${fileId}/thumbnail`,
  };
}

describe('groupImagesByDate', () => {
  test('groups items from the same day into one section', () => {
    const items = [
      item(1, null, '2026-06-02T10:00:00Z'),
      item(2, null, '2026-06-02T09:00:00Z'),
      item(3, null, '2026-06-02T08:00:00Z'),
    ];
    const groups = groupImagesByDate(items);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items).toHaveLength(3);
    expect(groups[0]!.key).toBe('2026-06-02');
    expect(groups[0]!.label).toBe('June 2, 2026');
  });

  test('splits consecutive dates into ordered sections', () => {
    const items = [
      item(1, null, '2026-06-02T10:00:00Z'),
      item(2, null, '2026-06-01T23:00:00Z'),
    ];
    const groups = groupImagesByDate(items);
    expect(groups.map((g) => g.key)).toEqual(['2026-06-02', '2026-06-01']);
  });

  test('takenAt takes precedence over createdAt for grouping', () => {
    const items = [item(1, '2026-05-10T12:00:00Z', '2026-06-02T10:00:00Z')];
    const groups = groupImagesByDate(items);
    expect(groups[0]!.key).toBe('2026-05-10');
  });

  test('returns an empty array for empty input', () => {
    expect(groupImagesByDate([])).toEqual([]);
  });
});

describe('photoTimestamp', () => {
  test('prefers takenAt, falls back to createdAt', () => {
    expect(photoTimestamp(item(1, '2026-05-10T12:00:00Z', '2026-06-02T10:00:00Z'))).toBe(
      '2026-05-10T12:00:00Z',
    );
    expect(photoTimestamp(item(2, null, '2026-06-02T10:00:00Z'))).toBe('2026-06-02T10:00:00Z');
  });
});

describe('formatDateLabel', () => {
  test('formats a valid YYYY-MM-DD key', () => {
    expect(formatDateLabel('2026-01-15')).toBe('January 15, 2026');
  });

  test('passes a malformed key through unchanged', () => {
    expect(formatDateLabel('not-a-date')).toBe('not-a-date');
    expect(formatDateLabel('2026-13-40')).toBe('2026-13-40');
  });
});
