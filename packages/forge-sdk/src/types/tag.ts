/** One of the caller's tags, shared by notes and projects (F-03). */
export interface Tag {
  id: number;
  name: string;
  /** Notes plus projects that use it. */
  count: number;
}

export interface TagListParams {
  /** 1-100, default 50. */
  limit?: number;
  cursor?: string;
}

export interface TagListResponse {
  tags: Tag[];
  hasMore: boolean;
  nextCursor: string | null;
}
