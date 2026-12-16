import type { UploadInput } from './uploadProgress.ts';

// Minimal shape we consume from an expo-image-picker asset (decoupled for testability).
export interface PickedImageAsset {
  uri: string;
  fileName?: string | null;
  fileSize?: number;
  mimeType?: string;
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

export function extensionForMime(mime: string | undefined): string {
  if (!mime) return '.jpg';
  return MIME_EXT[mime.toLowerCase()] ?? '.jpg';
}

// Basename only (strips any path + query) — defends against path separators in a name.
export function deriveFileName(asset: PickedImageAsset, index: number): string {
  if (asset.fileName && asset.fileName.trim() !== '') {
    return asset.fileName.split('?')[0].split('/').pop() ?? asset.fileName;
  }
  const base = (asset.uri.split('?')[0].split('/').pop() ?? '').trim();
  if (base.includes('.')) return base;
  return `photo_${index}${extensionForMime(asset.mimeType)}`;
}

export function imageAssetToUploadInput(asset: PickedImageAsset, index: number): UploadInput {
  return {
    name: deriveFileName(asset, index),
    size: asset.fileSize ?? 0,
    uri: asset.uri,
    mimeType: asset.mimeType ?? 'image/jpeg',
  };
}

export function imageAssetsToUploadInputs(assets: PickedImageAsset[]): UploadInput[] {
  return assets.map((a, i) => imageAssetToUploadInput(a, i));
}
