import { describe, expect, it, vi, beforeEach } from 'vitest';

const runChunkedUpload = vi.fn(async (..._a: unknown[]) => ({ id: 2 }));
const uploadFileWithProgress = vi.fn(async (..._a: unknown[]) => ({ id: 1 }));
vi.mock('@forge/sdk', async (orig) => ({
  ...(await orig<typeof import('@forge/sdk')>()),
  runChunkedUpload: (...a: unknown[]) => runChunkedUpload(...a),
  getApiClient: () => ({ uploadFileWithProgress }),
}));

import { CHUNKED_UPLOAD_THRESHOLD_BYTES } from '@forge/sdk';
import { uploadBrowserFile } from './uploadFile.ts';

describe('uploadBrowserFile', () => {
  beforeEach(() => {
    runChunkedUpload.mockClear();
    uploadFileWithProgress.mockClear();
  });

  it('sends a small file in one request', async () => {
    await uploadBrowserFile(new File(['hi'], 'a.txt'), { folderId: 3 });
    expect(uploadFileWithProgress).toHaveBeenCalledTimes(1);
    const form = uploadFileWithProgress.mock.calls[0]![1] as FormData;
    expect(form.get('folder_id')).toBe('3');
    expect(runChunkedUpload).not.toHaveBeenCalled();
  });

  it('sends a big file in chunks (server body cap)', async () => {
    const big = new File([new Uint8Array(CHUNKED_UPLOAD_THRESHOLD_BYTES)], 'big.bin', { type: 'application/octet-stream' });
    await uploadBrowserFile(big);
    expect(runChunkedUpload).toHaveBeenCalledTimes(1);
    expect(uploadFileWithProgress).not.toHaveBeenCalled();
  });
});
