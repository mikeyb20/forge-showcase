import { useCallback, useEffect, useRef, useState } from 'react';
import * as DocumentPicker from 'expo-document-picker';
import {
  getApiClient,
  runChunkedUpload,
  uuidv4,
  type FileRecord,
} from '@forge/sdk';
import { useWebSocket } from '@forge/sdk-react';
import {
  isChunked,
  type UploadStatus,
  type UploadInput,
} from '../state/uploadProgress.ts';
import { RNFileChunkSource } from '../upload/RNFileChunkSource.ts';

export interface UploadItem extends UploadInput {
  id: string;
  status: UploadStatus;
  loaded: number;
  total: number;
  error?: string;
  folderId: number | null;
}

export interface UploadQueueApi {
  items: UploadItem[];
  enqueue: (inputs: UploadInput[], folderId: number | null) => Promise<void>;
  pickAndEnqueue: (folderId: number | null) => Promise<void>;
  cancel: (id: string) => void;
  retry: (id: string) => void;
  clear: () => void;
  hasActive: boolean;
}

interface Opts {
  onUploaded: () => void;
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return 'Upload failed';
}

export function useFileUploadQueue(opts: Opts): UploadQueueApi {
  const { isConnected } = useWebSocket();
  const isConnectedRef = useRef(isConnected);
  useEffect(() => {
    isConnectedRef.current = isConnected;
  }, [isConnected]);

  const [items, setItems] = useState<UploadItem[]>([]);
  const controllers = useRef<Map<string, AbortController>>(new Map());
  const onUploadedRef = useRef(opts.onUploaded);
  useEffect(() => {
    onUploadedRef.current = opts.onUploaded;
  }, [opts.onUploaded]);

  const update = useCallback((id: string, patch: Partial<UploadItem>): void => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }, []);

  const runMultipart = useCallback(
    async (item: UploadItem, folderId: number | null, ctrl: AbortController): Promise<void> => {
      const formData = new FormData();
      formData.append('file', {
        uri: item.uri,
        name: item.name,
        type: item.mimeType ?? 'application/octet-stream',
      } as unknown as Blob);
      if (folderId !== null && folderId > 0) {
        formData.append('folder_id', String(folderId));
      }
      await getApiClient().uploadFileWithProgress<FileRecord>(
        '/api/v1/files/upload',
        formData,
        (loaded, total) => update(item.id, { loaded, total }),
        ctrl.signal,
      );
    },
    [update],
  );

  const runChunked = useCallback(
    async (item: UploadItem, folderId: number | null, ctrl: AbortController): Promise<void> => {
      const source = new RNFileChunkSource(item.uri, item.size);
      const folderArg = folderId !== null && folderId > 0 ? folderId : undefined;
      await runChunkedUpload({
        source,
        filename: item.name,
        ...(item.mimeType !== undefined ? { mimeType: item.mimeType } : {}),
        ...(folderArg !== undefined ? { folderId: folderArg } : {}),
        client: getApiClient(),
        signal: ctrl.signal,
        onProgress: (loaded, total) => update(item.id, { loaded, total }),
        waitForReconnect: () =>
          new Promise<void>((resolve) => {
            if (isConnectedRef.current) {
              resolve();
              return;
            }
            const t = setInterval(() => {
              if (isConnectedRef.current) {
                clearInterval(t);
                resolve();
              }
            }, 500);
            ctrl.signal.addEventListener(
              'abort',
              () => {
                clearInterval(t);
                resolve();
              },
              { once: true },
            );
          }),
      });
    },
    [update],
  );

  const runOne = useCallback(
    async (item: UploadItem): Promise<void> => {
      if (item.size <= 0) {
        update(item.id, { status: 'error', error: 'Empty file' });
        return;
      }
      const ctrl = new AbortController();
      controllers.current.set(item.id, ctrl);
      update(item.id, { status: 'uploading' });
      try {
        if (isChunked(item.size)) {
          await runChunked(item, item.folderId, ctrl);
        } else {
          await runMultipart(item, item.folderId, ctrl);
        }
        update(item.id, { status: 'success', loaded: item.size, total: item.size });
        onUploadedRef.current();
      } catch (e) {
        if (ctrl.signal.aborted) {
          update(item.id, { status: 'canceled' });
        } else {
          update(item.id, { status: 'error', error: messageOf(e) });
        }
      } finally {
        controllers.current.delete(item.id);
      }
    },
    [update, runChunked, runMultipart],
  );

  const enqueue = useCallback(
    async (inputs: UploadInput[], folderId: number | null): Promise<void> => {
      const newItems: UploadItem[] = inputs.map((inp) => ({
        ...inp,
        id: uuidv4(),
        status: 'pending' as UploadStatus,
        loaded: 0,
        total: inp.size,
        folderId,
      }));
      setItems((prev) => [...prev, ...newItems]);
      for (const it of newItems) {
        await runOne(it);
      }
    },
    [runOne],
  );

  const pickAndEnqueue = useCallback(
    async (folderId: number | null): Promise<void> => {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const inputs: UploadInput[] = result.assets.map((a) => ({
        name: a.name,
        size: a.size ?? 0,
        uri: a.uri,
        mimeType: a.mimeType,
      }));
      await enqueue(inputs, folderId);
    },
    [enqueue],
  );

  const cancel = useCallback((id: string): void => {
    controllers.current.get(id)?.abort();
  }, []);

  const retry = useCallback(
    (id: string): void => {
      const item = items.find((i) => i.id === id);
      if (!item || item.status !== 'error') return;
      update(id, { status: 'pending', error: undefined, loaded: 0 });
      void runOne(item);
    },
    [items, update, runOne],
  );

  const clear = useCallback((): void => {
    setItems((prev) => prev.filter((i) => i.status === 'uploading' || i.status === 'pending'));
  }, []);

  const hasActive = items.some((i) => i.status === 'uploading' || i.status === 'pending');

  return { items, enqueue, pickAndEnqueue, cancel, retry, clear, hasActive };
}
