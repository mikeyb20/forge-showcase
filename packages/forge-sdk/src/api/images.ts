import { getApiClient } from '../configure.ts';
import type { ImageListItem, ImageListResponse, ImageMetadata } from '../types/image.ts';
import type { FileRecord } from '../types/file.ts';

export function isImageFile(file: Pick<FileRecord, 'mime_type'>): boolean {
  return file.mime_type?.startsWith('image/') ?? false;
}

interface RawImageMeta {
  file_id: number;
  width: number | null;
  height: number | null;
  orientation: number;
  taken_at: string | null;
  camera_make: string | null;
  camera_model: string | null;
  thumbnail_url: string;
}

function mapImageMeta(r: RawImageMeta): ImageMetadata {
  return {
    fileId: r.file_id,
    width: r.width,
    height: r.height,
    orientation: r.orientation,
    takenAt: r.taken_at,
    cameraMake: r.camera_make,
    cameraModel: r.camera_model,
    thumbnailUrl: r.thumbnail_url,
  };
}

interface RawImageListItem {
  file_id: number;
  filename: string;
  mime_type: string | null;
  size_bytes: number;
  width: number | null;
  height: number | null;
  orientation: number;
  taken_at: string | null;
  created_at: string;
  camera_make: string | null;
  camera_model: string | null;
  thumbnail_url: string;
}

interface RawImageList {
  images: RawImageListItem[];
  has_more: boolean;
  total?: number;
  next_cursor?: string | null;
}

function mapImageListItem(r: RawImageListItem): ImageListItem {
  return {
    fileId: r.file_id,
    filename: r.filename,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    width: r.width,
    height: r.height,
    orientation: r.orientation,
    takenAt: r.taken_at,
    createdAt: r.created_at,
    cameraMake: r.camera_make,
    cameraModel: r.camera_model,
    thumbnailUrl: r.thumbnail_url,
  };
}

export interface ImageListParams {
  cursor?: string;
  limit?: number;
}

export const imagesApi = {
  // Direct thumbnail URL for <img> tags. Token is embedded as a query param because
  // image elements cannot send Authorization headers (mirrors mediaApi.coverUrl).
  thumbnailUrl(fileId: number): string {
    const client = getApiClient();
    const token = client.getUrlToken();
    const url = `${client.getBaseUrl()}/api/v1/files/${fileId}/thumbnail`;
    return token ? `${url}?token=${token}` : url;
  },

  // Full-resolution original for the lightbox (token-in-query; <img> can't send headers).
  fullImageUrl(fileId: number): string {
    const client = getApiClient();
    const token = client.getUrlToken();
    const url = `${client.getBaseUrl()}/api/v1/files/${fileId}/download`;
    return token ? `${url}?token=${token}` : url;
  },

  async getImageMeta(fileId: number): Promise<ImageMetadata> {
    const raw = await getApiClient().get<RawImageMeta>(`/api/v1/files/${fileId}/image-meta`);
    return mapImageMeta(raw);
  },

  async listImages(params: ImageListParams = {}): Promise<ImageListResponse> {
    const q = new URLSearchParams();
    if (params.limit) q.set('limit', String(params.limit));
    if (params.cursor) q.set('cursor', params.cursor);
    const qs = q.toString();
    const data = await getApiClient().get<RawImageList>(
      `/api/v1/images${qs ? `?${qs}` : ''}`,
    );
    return {
      images: data.images.map(mapImageListItem),
      hasMore: data.has_more,
      nextCursor: data.next_cursor ?? null,
      ...(typeof data.total === 'number' ? { total: data.total } : {}),
    };
  },
};
