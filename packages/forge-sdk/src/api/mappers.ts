import type { User } from '../types/auth.ts';
import type { ThemePref } from '../types/user.ts';

export interface RawUser {
  id: number;
  username: string;
  email: string;
  display_name: string | null;
  bio: string | null;
  avatar_path: string | null;
  role: string;
  theme_pref: string;
  storage_used_bytes: number;
  storage_quota_bytes: number;
  created_at: string;
  last_active: string | null;
  invited_by: number | null;
  two_step_enabled?: boolean;
}

export function mapRawUser(raw: RawUser): User {
  return {
    id: raw.id,
    username: raw.username,
    email: raw.email,
    displayName: raw.display_name,
    bio: raw.bio,
    avatarPath: raw.avatar_path,
    role: raw.role as User['role'],
    themePref: raw.theme_pref as ThemePref,
    storageUsedBytes: raw.storage_used_bytes,
    storageQuotaBytes: raw.storage_quota_bytes,
    createdAt: raw.created_at,
    lastActive: raw.last_active,
    invitedBy: raw.invited_by,
    ...(raw.two_step_enabled !== undefined ? { twoStepEnabled: raw.two_step_enabled } : {}),
  };
}
