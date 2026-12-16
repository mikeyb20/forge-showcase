import { describe, expect, it } from 'vitest';
import {
  deriveFileName,
  extensionForMime,
  imageAssetToUploadInput,
  imageAssetsToUploadInputs,
  type PickedImageAsset,
} from './photoAsset.ts';

describe('imageAssetToUploadInput', () => {
  it('maps a full asset unchanged', () => {
    const asset: PickedImageAsset = {
      uri: 'file:///cache/IMG_1.jpg',
      fileName: 'IMG_1.jpg',
      mimeType: 'image/jpeg',
      fileSize: 1234,
    };
    expect(imageAssetToUploadInput(asset, 0)).toEqual({
      name: 'IMG_1.jpg',
      size: 1234,
      uri: 'file:///cache/IMG_1.jpg',
      mimeType: 'image/jpeg',
    });
  });

  it('size 0 when fileSize missing; default mime image/jpeg', () => {
    const asset: PickedImageAsset = { uri: 'file:///cache/a.jpg', fileName: 'a.jpg' };
    const input = imageAssetToUploadInput(asset, 0);
    expect(input.size).toBe(0);
    expect(input.mimeType).toBe('image/jpeg');
  });
});

describe('deriveFileName', () => {
  it('derives name from uri basename when fileName absent', () => {
    const asset: PickedImageAsset = { uri: 'file:///DCIM/Camera/abc.jpg' };
    expect(deriveFileName(asset, 0)).toBe('abc.jpg');
  });

  it('falls back to photo_<index> + mime ext when no fileName and uri has no extension', () => {
    expect(deriveFileName({ uri: 'file:///cache/noext' }, 0)).toBe('photo_0.jpg');
    expect(deriveFileName({ uri: 'file:///cache/noext', mimeType: 'image/png' }, 2)).toBe(
      'photo_2.png',
    );
  });

  it('strips path/query from a dirty fileName', () => {
    const asset: PickedImageAsset = { uri: 'file:///cache/x', fileName: '../x/IMG.JPG?v=1' };
    const name = deriveFileName(asset, 0);
    expect(name).toBe('IMG.JPG');
    expect(name).not.toContain('/');
    expect(name).not.toContain('?');
  });
});

describe('extensionForMime', () => {
  it('maps known mimes and defaults unknown/undefined to .jpg', () => {
    expect(extensionForMime('image/png')).toBe('.png');
    expect(extensionForMime('image/heic')).toBe('.heic');
    expect(extensionForMime('image/webp')).toBe('.webp');
    expect(extensionForMime('IMAGE/JPEG')).toBe('.jpg');
    expect(extensionForMime(undefined)).toBe('.jpg');
    expect(extensionForMime('application/pdf')).toBe('.jpg');
  });
});

describe('imageAssetsToUploadInputs', () => {
  it('maps a list preserving index for fallbacks', () => {
    const assets: PickedImageAsset[] = [
      { uri: 'file:///a/noext', mimeType: 'image/png' },
      { uri: 'file:///b/pic.jpg', fileName: 'pic.jpg', fileSize: 9 },
    ];
    const inputs = imageAssetsToUploadInputs(assets);
    expect(inputs[0].name).toBe('photo_0.png');
    expect(inputs[1].name).toBe('pic.jpg');
    expect(inputs[1].size).toBe(9);
  });
});
