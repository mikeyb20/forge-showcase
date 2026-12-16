import { useEffect, useState } from 'react';
import { filesApi } from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';

export interface UseFileMeta {
  file: FileRecord | null;
  loading: boolean;
  error: string | null;
}

export function useFileMeta(fileId: number): UseFileMeta {
  const [file, setFile] = useState<FileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    filesApi
      .getMeta(fileId)
      .then(setFile)
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : 'Failed to load file';
        setError(message);
      })
      .finally(() => setLoading(false));
  }, [fileId]);

  return { file, loading, error };
}
