import * as FileSystem from 'expo-file-system/legacy';
import type { ChunkSource } from '@forge/sdk';
import { base64ToUint8Array } from './base64.ts';

export class RNFileChunkSource implements ChunkSource {
  readonly size: number;
  private readonly uri: string;

  constructor(uri: string, size: number) {
    this.uri = uri;
    this.size = size;
  }

  async readChunk(offset: number, length: number): Promise<Uint8Array> {
    const b64 = await FileSystem.readAsStringAsync(this.uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: offset,
      length,
    });
    return base64ToUint8Array(b64);
  }
}
