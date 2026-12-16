export type ThemePref = 'dark' | 'light' | 'system';

export interface UpdateProfileRequest {
  displayName?: string;
  bio?: string;
  email?: string;
  /** Needed only when `email` changes. */
  currentPassword?: string;
  themePref?: ThemePref;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface PublicUser {
  id: number;
  username: string;
  displayName: string | null;
  bio: string | null;
  avatarPath: string | null;
  createdAt: string;
  featuredProjectCount?: number | undefined;
}
