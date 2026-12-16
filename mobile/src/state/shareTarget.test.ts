import { describe, expect, it } from 'vitest';
import {
  allImages,
  shareFileToUploadInput,
  shareFilesToUploadInputs,
  type ShareFile,
} from './shareTarget.ts';

describe('shareFileToUploadInput', () => {
  it('maps fields, defaulting missing size/mime', () => {
    const input = shareFileToUploadInput(
      { path: 'file:///cache/a.jpg', fileName: 'a.jpg', mimeType: 'image/jpeg', size: 2048 },
      0,
    );
    expect(input).toEqual({
      name: 'a.jpg',
      size: 2048,
      uri: 'file:///cache/a.jpg',
      mimeType: 'image/jpeg',
    });

    const bare = shareFileToUploadInput({ path: 'file:///cache/b.bin', fileName: 'b.bin' }, 0);
    expect(bare.size).toBe(0);
    expect(bare.mimeType).toBe('application/octet-stream');
  });

  it('basename-hardens a malicious or query-laden name', () => {
    expect(
      shareFileToUploadInput({ path: 'file:///cache/x', fileName: '../../etc/passwd' }, 0).name,
    ).toBe('passwd');
    expect(
      shareFileToUploadInput({ path: 'file:///cache/x', fileName: 'photo.png?token=abc' }, 0).name,
    ).toBe('photo.png');
  });

  it('derives a name from path when fileName absent, else shared_<index>', () => {
    expect(shareFileToUploadInput({ path: 'content://media/external/img.png' }, 3).name).toBe(
      'img.png',
    );
    expect(shareFileToUploadInput({ path: '' }, 5).name).toBe('shared_5');
  });
});

describe('allImages', () => {
  it('is true only when every input is image/*', () => {
    const img = { name: 'a', size: 1, uri: 'u', mimeType: 'image/png' };
    const doc = { name: 'b', size: 1, uri: 'u', mimeType: 'application/pdf' };
    expect(allImages([img, img])).toBe(true);
    expect(allImages([img, doc])).toBe(false);
    expect(allImages([])).toBe(false);
  });
});

describe('shareFilesToUploadInputs', () => {
  it('maps an array, using the index in fallback names', () => {
    const files: ShareFile[] = [{ path: 'file:///cache/a.jpg', fileName: 'a.jpg' }, { path: '' }];
    const inputs = shareFilesToUploadInputs(files);
    expect(inputs).toHaveLength(2);
    expect(inputs[0].name).toBe('a.jpg');
    expect(inputs[1].name).toBe('shared_1');
  });
});
