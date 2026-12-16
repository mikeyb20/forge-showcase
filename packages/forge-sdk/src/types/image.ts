export interface ImageMetadata {
  fileId: number;
  width: number | null;
  height: number | null;
  orientation: number;
  takenAt: string | null; // ISO-8601 or null
  cameraMake: string | null;
  cameraModel: string | null;
  thumbnailUrl: string; // server-provided relative path "/api/v1/files/:id/thumbnail"
}

export interface ImageListItem {
  fileId: number;
  filename: string;
  mimeType: string | null;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  orientation: number;
  takenAt: string | null; // ISO-8601 EXIF capture date, or null
  createdAt: string; // ISO-8601 upload date
  cameraMake: string | null;
  cameraModel: string | null;
  thumbnailUrl: string; // server relative path; for <img> call imagesApi.thumbnailUrl(fileId)
}

export interface ImageListResponse {
  images: ImageListItem[];
  hasMore: boolean;
  nextCursor: string | null;
  /** All of the user's photos; only on the first page (no cursor). Fix item 64. */
  total?: number;
}
