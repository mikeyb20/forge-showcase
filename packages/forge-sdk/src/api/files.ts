import type {
  FileRecord,
  FileListCursor,
  FileListResponse,
  FileSort,
  Folder,
  FolderContentsResponse,
  FolderGuestShareableResponse,
  FolderPermission,
  FolderSharesResponse,
  RevokeShareLinksResponse,
  RootFoldersResponse,
  UploadInitRequest,
  UploadInitResponse,
  UploadStatusResponse,
  UserSearchResult,
  VersionHistoryResponse,
} from '../types/file.ts';
import { getApiClient } from '../configure.ts';

interface CursorParams {
  cursor_created_at?: string;
  /** Name / size sort: the next_cursor's value. */
  cursor_value?: string;
  cursor_id?: number;
}

/** A response's next_cursor as the query params of the next page. */
export function fileCursorParams(cursor: FileListCursor): CursorParams {
  return cursor.value !== undefined
    ? { cursor_value: cursor.value, cursor_id: cursor.id }
    : { cursor_created_at: cursor.created_at, cursor_id: cursor.id };
}

function buildQuery(cursor?: CursorParams, limit?: number, folderId?: number, sort?: FileSort): string {
  const params = new URLSearchParams();
  if (cursor?.cursor_created_at) params.set('cursor_created_at', cursor.cursor_created_at);
  if (cursor?.cursor_value !== undefined) params.set('cursor_value', cursor.cursor_value);
  if (cursor?.cursor_id) params.set('cursor_id', String(cursor.cursor_id));
  if (limit) params.set('limit', String(limit));
  if (folderId !== undefined) params.set('folder_id', String(folderId));
  if (sort && sort !== 'date') params.set('sort', sort);
  const qs = params.toString();
  return qs ? '?' + qs : '';
}

export const filesApi = {
  async upload(file: File, folderId?: number): Promise<FileRecord> {
    const formData = new FormData();
    formData.append('file', file);
    if (folderId && folderId > 0) {
      formData.append('folder_id', String(folderId));
    }
    return getApiClient().uploadFile<FileRecord>('/api/v1/files/upload', formData);
  },

  async list(cursor?: CursorParams, limit?: number, folderId?: number, sort?: FileSort): Promise<FileListResponse> {
    return getApiClient().get<FileListResponse>(`/api/v1/files${buildQuery(cursor, limit, folderId, sort)}`);
  },

  async getMeta(fileId: number): Promise<FileRecord> {
    return getApiClient().get<FileRecord>(`/api/v1/files/${fileId}`);
  },

  downloadUrl(fileId: number): string {
    return `/api/v1/files/${fileId}/download`;
  },

  /**
   * Absolute, inline-renderable URL for a file, with the access token embedded as a
   * query param (so `<img>`/`expo-image`, which can't set headers, can load it).
   * Reuses the /download route — Content-Disposition is irrelevant to <img>/<video>.
   * Token is read synchronously; for long-lived references prefer a freshly-navigated
   * screen (mirrors mediaApi.coverUrl; an async getViewUrl can be added later if needed).
   */
  viewUrl(fileId: number): string {
    const client = getApiClient();
    const token = client.getUrlToken();
    return `${client.getBaseUrl()}/api/v1/files/${fileId}/download${
      token ? `?token=${encodeURIComponent(token)}` : ''
    }`;
  },

  async remove(fileId: number): Promise<void> {
    return getApiClient().del<void>(`/api/v1/files/${fileId}`);
  },

  async moveFile(fileId: number, folderId: number | null): Promise<FileRecord> {
    return getApiClient().patch<FileRecord>(`/api/v1/files/${fileId}`, { folder_id: folderId });
  },

  // Folder operations
  async createFolder(name: string, parentFolderId?: number): Promise<Folder> {
    const body: Record<string, unknown> = { name };
    if (parentFolderId && parentFolderId > 0) body.parent_folder_id = parentFolderId;
    return getApiClient().post<Folder>('/api/v1/folders', body);
  },

  async listRootFolders(): Promise<RootFoldersResponse> {
    return getApiClient().get<RootFoldersResponse>('/api/v1/folders');
  },

  async getFolder(folderId: number, sort?: FileSort): Promise<FolderContentsResponse> {
    const qs = sort && sort !== 'date' ? `?sort=${sort}` : '';
    return getApiClient().get<FolderContentsResponse>(`/api/v1/folders/${folderId}${qs}`);
  },

  async updateFolder(folderId: number, data: { name?: string; parent_folder_id?: number | null }): Promise<Folder> {
    return getApiClient().put<Folder>(`/api/v1/folders/${folderId}`, data);
  },

  async deleteFolder(folderId: number): Promise<void> {
    return getApiClient().del<void>(`/api/v1/folders/${folderId}`);
  },

  // Folder sharing
  async shareFolder(folderId: number, userId: number, permission: string): Promise<FolderPermission> {
    return getApiClient().post<FolderPermission>(`/api/v1/folders/${folderId}/share`, {
      user_id: userId,
      permission,
    });
  },

  async updateFolderPermission(folderId: number, userId: number, permission: string): Promise<FolderPermission> {
    return getApiClient().put<FolderPermission>(`/api/v1/folders/${folderId}/permissions`, {
      user_id: userId,
      permission,
    });
  },

  async removeFolderShare(folderId: number, userId: number): Promise<void> {
    return getApiClient().del<void>(`/api/v1/folders/${folderId}/share/${userId}`);
  },

  async getFolderShares(folderId: number): Promise<FolderSharesResponse> {
    return getApiClient().get<FolderSharesResponse>(`/api/v1/folders/${folderId}/shares`);
  },

  // Guest sharing of media, admins only (lane L4): audio/video an admin marks here can be
  // played by non-admins it is shared with, and shared by public link.
  async setGuestShareable(fileId: number, shareable: boolean): Promise<FileRecord> {
    return getApiClient().put<FileRecord>(`/api/v1/files/${fileId}/guest-shareable`, {
      guest_shareable: shareable,
    });
  },

  async setFolderGuestShareable(folderId: number, shareable: boolean): Promise<FolderGuestShareableResponse> {
    return getApiClient().put<FolderGuestShareableResponse>(`/api/v1/folders/${folderId}/guest-shareable`, {
      guest_shareable: shareable,
    });
  },

  /** Ends every live public share link of a file (its owner or an admin). */
  async revokeShareLinks(fileId: number): Promise<RevokeShareLinksResponse> {
    return getApiClient().del<RevokeShareLinksResponse>(`/api/v1/files/${fileId}/share`);
  },

  // File versioning
  async getVersionHistory(fileId: number): Promise<VersionHistoryResponse> {
    return getApiClient().get<VersionHistoryResponse>(`/api/v1/files/${fileId}/versions`);
  },

  async restoreVersion(fileId: number): Promise<FileRecord> {
    return getApiClient().post<FileRecord>(`/api/v1/files/${fileId}/restore`);
  },

  // User search
  async searchUsers(query: string): Promise<UserSearchResult[]> {
    return getApiClient().get<UserSearchResult[]>(`/api/v1/users/search?q=${encodeURIComponent(query)}`);
  },

  // Chunked upload — JSON control plane. The chunk POST itself is raw binary and
  // is handled by ApiClient.uploadChunkBinary (called from core/chunkedUpload.ts).
  async initChunkedUpload(req: UploadInitRequest): Promise<UploadInitResponse> {
    return getApiClient().post<UploadInitResponse>('/api/v1/files/upload/init', req);
  },

  async getUploadStatus(uploadId: string): Promise<UploadStatusResponse> {
    return getApiClient().get<UploadStatusResponse>(
      `/api/v1/files/upload/${encodeURIComponent(uploadId)}/status`,
    );
  },

  async completeChunkedUpload(uploadId: string): Promise<FileRecord> {
    return getApiClient().post<FileRecord>(
      `/api/v1/files/upload/${encodeURIComponent(uploadId)}/complete`,
    );
  },
};
