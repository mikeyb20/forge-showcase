import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { imagesApi } from '@forge/sdk';
import type { ImageListItem } from '@forge/sdk';

export interface PhotoListApi {
  items: ImageListItem[];
  loading: boolean;
  refreshing: boolean;
  hasMore: boolean;
  loadMore: () => void;
  refresh: () => void;
}

export function usePhotoList(): PhotoListApi {
  const [items, setItems] = useState<ImageListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);

  const fetchPage = useCallback(async (append: boolean, currentCursor: string | null) => {
    if (!append) setLoading(true);
    try {
      const data = await imagesApi.listImages(
        append && currentCursor ? { cursor: currentCursor, limit: 60 } : { limit: 60 },
      );
      setItems((prev) => (append ? [...prev, ...data.images] : data.images));
      setHasMore(data.hasMore);
      setCursor(data.nextCursor);
    } catch (e) {
      // Best-effort log; the screen degrades to an empty grid and lets the user
      // retry via pull-to-refresh. No SDK logger exists in mobile yet.
      console.warn('Failed to fetch photos', e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchPage(false, null);
  }, [fetchPage]);

  useFocusEffect(
    useCallback(() => {
      fetchPage(false, null);
    }, [fetchPage]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    fetchPage(false, null);
  }, [fetchPage]);

  const loadMore = useCallback(() => {
    if (hasMore && !loading && cursor) {
      fetchPage(true, cursor);
    }
  }, [hasMore, loading, cursor, fetchPage]);

  return { items, loading, refreshing, hasMore, loadMore, refresh };
}
