import type { UploadInput } from './uploadProgress.ts';

// Transient hand-off for a single shared file from ShareTarget → channel pick →
// ComposeInput. Module-scope so it survives the three navigations without
// threading non-serializable state through route params.
let pending: UploadInput | null = null;

export function setPendingChatShare(input: UploadInput | null): void {
  pending = input;
}

// One-shot: clears on read so a stale share can't re-stage on a later, unrelated
// channel open.
export function takePendingChatShare(): UploadInput | null {
  const p = pending;
  pending = null;
  return p;
}
