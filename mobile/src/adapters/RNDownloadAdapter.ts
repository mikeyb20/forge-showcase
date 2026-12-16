import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import type { DownloadAdapter, DownloadOptions, DownloadResult } from '@forge/sdk';
import { pickFileName } from '../state/downloadFilename.ts';
import { forgetSaveDirectory, getSaveDirectory, saveToDirectory } from './downloadLocation.ts';

function buildResult(
  status: number,
  blob: unknown,
  filename: string,
  contentType?: string,
): DownloadResult {
  const r: DownloadResult = { status, blob, filename };
  if (contentType !== undefined) r.contentType = contentType;
  return r;
}

async function safeDelete(uri: string): Promise<void> {
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    /* best-effort cleanup */
  }
}

// Saves the temp file into the user's chosen SAF directory, retrying once with
// a fresh folder pick if the stored grant has gone stale. Returns the saved
// content URI, or null if the user cancels the folder picker.
async function saveViaSaf(
  fileName: string,
  mimeType: string,
  tempUri: string,
): Promise<string | null> {
  const dir = await getSaveDirectory();
  if (!dir) return null;
  try {
    return await saveToDirectory(dir, fileName, mimeType, tempUri);
  } catch {
    await forgetSaveDirectory();
    const fresh = await getSaveDirectory();
    if (!fresh) return null;
    return await saveToDirectory(fresh, fileName, mimeType, tempUri);
  }
}

export class RNDownloadAdapter implements DownloadAdapter {
  async download(opts: DownloadOptions): Promise<DownloadResult> {
    // Download to a temp file in the OS-evictable cache dir.
    const tempUri = (FileSystem.cacheDirectory ?? '') + `forge_dl_${Date.now()}`;
    const res = await FileSystem.downloadAsync(opts.url, tempUri, { headers: opts.headers });
    const contentType = res.headers['Content-Type'] ?? res.headers['content-type'];
    const fileName = pickFileName(opts.fileName, res.headers, opts.url);

    if (res.status < 200 || res.status >= 300) {
      await safeDelete(tempUri);
      return buildResult(res.status, null, fileName, contentType);
    }

    // Share sheet: explicit 'share', or iOS (no user-visible Downloads folder).
    if (opts.disposition === 'share' || Platform.OS === 'ios') {
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(res.uri);
      }
      // Leave the temp in cache for the share target; the OS evicts it.
      return buildResult(res.status, res.uri, fileName, contentType);
    }

    // Android save-to-filesystem via Storage Access Framework.
    try {
      const mimeType = contentType ?? 'application/octet-stream';
      const savedUri = await saveViaSaf(fileName, mimeType, res.uri);
      // savedUri is null when the user cancels the folder picker (benign).
      return buildResult(res.status, savedUri, fileName, contentType);
    } finally {
      await safeDelete(tempUri);
    }
  }
}
