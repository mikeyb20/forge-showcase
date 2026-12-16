import { getApiClient } from '../configure.ts';
import type { Tag, TagListParams, TagListResponse } from '../types/tag.ts';

interface RawTagList {
  tags: Tag[];
  has_more: boolean;
  next_cursor?: string;
}

export const tagsApi = {
  /** The caller's tags, A to Z ignoring case, with use counts. */
  async list(params: TagListParams = {}): Promise<TagListResponse> {
    const q = new URLSearchParams();
    if (params.limit) q.set('limit', String(params.limit));
    if (params.cursor) q.set('cursor', params.cursor);
    const qs = q.toString();
    const data = await getApiClient().get<RawTagList>(`/api/v1/tags${qs ? `?${qs}` : ''}`);
    return {
      tags: data.tags.map((t) => ({ id: t.id, name: t.name, count: t.count })),
      hasMore: data.has_more,
      nextCursor: data.next_cursor ?? null,
    };
  },

  /**
   * Every tag name, A to Z, for pickers and filters. Pages 100 at a time and stops after
   * 10 pages (1,000 tags), far past what one person keeps.
   */
  async names(): Promise<string[]> {
    const out: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await tagsApi.list({ limit: 100, ...(cursor ? { cursor } : {}) });
      out.push(...res.tags.map((t) => t.name));
      if (!res.hasMore || !res.nextCursor) break;
      cursor = res.nextCursor;
    }
    return out;
  },
};
