import type { UploadInput } from './uploadProgress.ts';

// Minimal shape consumed from an expo-share-intent file (decoupled for testability).
// The live ShareIntentFile carries non-null fileName/mimeType, but a shared name is
// attacker-influenced, so we accept the looser shape and harden before use.
export interface ShareFile {
  path: string;
  fileName?: string | null;
  mimeType?: string | null;
  size?: number | null;
}

// Basename only (strips any path + query) — defends against path separators in a
// shared name. Mirrors photoAsset.deriveFileName's split('?')/split('/') defense.
function basename(raw: string): string {
  return (raw.split('?')[0].split('/').pop() ?? '').trim();
}

export function shareFileToUploadInput(f: ShareFile, index: number): UploadInput {
  const fromName = f.fileName ? basename(f.fileName) : '';
  const name = fromName || basename(f.path) || `shared_${index}`;
  return {
    name,
    size: f.size ?? 0,
    uri: f.path,
    mimeType: f.mimeType ?? 'application/octet-stream',
  };
}

export function shareFilesToUploadInputs(files: ShareFile[]): UploadInput[] {
  return files.map((f, i) => shareFileToUploadInput(f, i));
}

export function allImages(inputs: UploadInput[]): boolean {
  return inputs.length > 0 && inputs.every((i) => (i.mimeType ?? '').startsWith('image/'));
}
