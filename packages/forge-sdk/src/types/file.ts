export interface FileRecord {
  id: number;
  owner_id: number;
  folder_id: number | null;
  filename: string;
  mime_type: string | null;
  size_bytes: number;
  parent_version_id: number | null;
  created_at: string;
  /**
   * An admin marked this file as fine to share with non-admins (lane L4). Someone else's
   * audio or video reaches a non-admin only when it is set. Absent from older servers.
   */
  guest_shareable?: boolean;
}

/** PUT /folders/:id/guest-shareable: how many audio/video files in the folder tree changed. */
export interface FolderGuestShareableResponse {
  folder_id: number;
  guest_shareable: boolean;
  updated: number;
}

/** DELETE /files/:id/share: every live share link of the file ended. */
export interface RevokeShareLinksResponse {
  file_id: number;
  revoked: number;
}

/** Order of a file list (fix item 63): newest first (default), A-Z, or largest first. */
export type FileSort = 'date' | 'name' | 'size';

/** Where the next page starts. Name and size sort also send value (their sort key). */
export interface FileListCursor {
  created_at: string;
  value?: string;
  id: number;
}

export interface FileListResponse {
  files: FileRecord[];
  has_more: boolean;
  next_cursor?: FileListCursor;
}

export interface Folder {
  id: number;
  owner_id: number;
  name: string;
  parent_folder_id: number | null;
  created_at: string;
  /** Direct subfolders + files (fix item 63). Sent by folder lists, not by create/update. */
  item_count?: number;
  /** Bytes of every file anywhere below the folder (fix item 63). */
  size_bytes?: number;
}

export interface Breadcrumb {
  id: number;
  name: string;
}

/** What a user may do in a folder: view < edit < admin (owner or admin share). */
export type FolderPermissionLevel = 'view' | 'edit' | 'admin';

export interface FolderContentsResponse {
  folder: Folder;
  /** The caller's own permission on this folder (T9). Older servers leave it out. */
  my_permission?: FolderPermissionLevel;
  breadcrumbs: Breadcrumb[];
  subfolders: Folder[];
  files: FileRecord[];
  has_more: boolean;
  next_cursor?: FileListCursor;
}

export interface SharedFolder extends Folder {
  permission_level: string;
  owner_username: string;
}

export interface RootFoldersResponse {
  folders: Folder[];
  shared: SharedFolder[];
}

export interface FolderPermission {
  id: number;
  folder_id: number;
  user_id: number;
  username: string;
  permission_level: string;
}

export interface FolderSharesResponse {
  owner_id: number;
  owner_username: string;
  shares: FolderPermission[];
}

export interface FileVersion extends FileRecord {
  is_current: boolean;
}

export interface VersionHistoryResponse {
  versions: FileVersion[];
}

export interface UserSearchResult {
  id: number;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
}

export interface UploadInitRequest {
  filename: string;
  total_size: number;
  mime_type?: string;
  folder_id?: number;
}

export interface UploadInitResponse {
  upload_id: string;
  chunk_size: number;
  total_chunks: number;
}

export interface UploadStatusResponse {
  upload_id: string;
  filename: string;
  status: 'active' | 'assembling' | 'completed' | 'expired';
  total_size: number;
  chunk_size: number;
  total_chunks: number;
  received_chunks: number[];
  created_at: string;
  expires_at: string;
}
