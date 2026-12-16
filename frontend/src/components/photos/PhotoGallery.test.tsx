import { describe, expect, test, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ImageListItem } from '@forge/sdk';
import { PhotoGallery } from './PhotoGallery.tsx';
import { justifyRows, photoAspect } from './justifyRows.ts';

const api = vi.hoisted(() => ({ listImages: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  imagesApi: {
    listImages: api.listImages,
    thumbnailUrl: vi.fn(() => ''),
    fullImageUrl: vi.fn(() => ''),
    getImageMeta: vi.fn(),
  },
}));

function photo(id: number, width: number, height: number, orientation = 1): ImageListItem {
  return {
    fileId: id, filename: `p${id}.jpg`, mimeType: 'image/jpeg', sizeBytes: 1, width, height, orientation,
    takenAt: null, createdAt: '2026-12-10T12:00:00Z', cameraMake: null, cameraModel: null, thumbnailUrl: '',
  };
}

beforeEach(() => {
  api.listImages.mockReset();
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe('PhotoGallery', () => {
  test('renders the empty state when there are no photos', async () => {
    api.listImages.mockResolvedValue({ images: [], hasMore: false, nextCursor: null, total: 0 });
    render(<PhotoGallery />);
    expect(await screen.findByText('No photos yet')).toBeInTheDocument();
  });

  test('fix 64: header shows the count with Select and Upload; Select marks photos', async () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    api.listImages.mockResolvedValue({ images: [photo(1, 400, 300), photo(2, 300, 400)], hasMore: true, nextCursor: 'c', total: 75 });
    render(<PhotoGallery />);
    expect(await screen.findByText('75 photos')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upload/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Select/ }));
    fireEvent.click(screen.getByRole('button', { name: 'p1.jpg' }));
    expect(screen.getByRole('button', { name: 'p1.jpg' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getAllByTestId('photo-row').length).toBeGreaterThan(0);
    spy.mockRestore();
  });

  test('fix 64: a failed load shows an error with Try again, not a skeleton forever', async () => {
    api.listImages.mockRejectedValueOnce(new Error('Server unreachable'));
    render(<PhotoGallery />);
    expect(await screen.findByText("Couldn't load your photos")).toBeInTheDocument();
    api.listImages.mockResolvedValue({ images: [], hasMore: false, nextCursor: null, total: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No photos yet')).toBeInTheDocument();
  });
});

describe('fix 64: justified rows', () => {
  test('photos keep their shape (rotated EXIF swaps), unknown sizes are square', () => {
    expect(photoAspect(photo(1, 400, 200))).toBe(2);
    expect(photoAspect(photo(1, 400, 200, 6))).toBe(0.5);
    expect(photoAspect(photo(1, 0, 0))).toBe(1);
    expect(photoAspect(photo(1, 5000, 100))).toBe(3); // clamped
  });

  test('full rows fill the width exactly; the last row keeps the target height', () => {
    const aspects = [1.5, 0.75, 1, 1.5, 1];
    const rows = justifyRows(aspects, (a) => a, 1000, 200, 4);
    for (const row of rows.slice(0, -1)) {
      const used = row.items.reduce((s, i) => s + i.width, 0) + 4 * (row.items.length - 1);
      expect(used).toBeCloseTo(1000, 6);
      expect(row.height).toBeLessThanOrEqual(200);
    }
    expect(rows.flatMap((r) => r.items.map((i) => i.item))).toEqual(aspects);
    // A short last row is not stretched to fill the width.
    const short = justifyRows([1.5, 1.5, 1.5, 1.5, 1.5, 0.5], (a) => a, 1000, 200, 4);
    const last = short[short.length - 1]!;
    expect(last.height).toBe(200);
    expect(last.items[0]!.width).toBe(300);
  });

  test('no width yet: no rows', () => {
    expect(justifyRows([1, 2], (a) => a, 0, 200)).toEqual([]);
  });
});
