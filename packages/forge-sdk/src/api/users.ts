import type { User } from '../types/auth.ts';
import type { Project } from '../types/project.ts';
import type { UpdateProfileRequest, ChangePasswordRequest, PublicUser } from '../types/user.ts';
import { getApiClient } from '../configure.ts';
import type { UploadFileInput } from './client.ts';
import { mapRawUser } from './mappers.ts';
import type { RawUser } from './mappers.ts';

interface RawPublicUser {
  id: number;
  username: string;
  display_name: string | null;
  bio: string | null;
  avatar_path: string | null;
  created_at: string;
  featured_project_count?: number;
}

function mapPublicUser(raw: RawPublicUser): PublicUser {
  return {
    id: raw.id,
    username: raw.username,
    displayName: raw.display_name,
    bio: raw.bio,
    avatarPath: raw.avatar_path,
    createdAt: raw.created_at,
    featuredProjectCount: raw.featured_project_count,
  };
}

export const usersApi = {
  async getMe(): Promise<User> {
    const raw = await getApiClient().get<RawUser>('/api/v1/users/me');
    return mapRawUser(raw);
  },

  async updateMe(data: UpdateProfileRequest): Promise<User> {
    const body: Record<string, unknown> = {};
    if (data.displayName !== undefined) body.display_name = data.displayName;
    if (data.bio !== undefined) body.bio = data.bio;
    if (data.email !== undefined) body.email = data.email;
    if (data.currentPassword) body.current_password = data.currentPassword;
    if (data.themePref !== undefined) body.theme_pref = data.themePref;

    const raw = await getApiClient().put<RawUser>('/api/v1/users/me', body);
    return mapRawUser(raw);
  },

  /**
   * A new password ends every other session. The reply carries a fresh session for
   * this device (refresh token in the body for apps, as a cookie for browsers),
   * which is put in place here so this device stays signed in.
   */
  async changePassword(data: ChangePasswordRequest): Promise<void> {
    const client = getApiClient();
    const raw = await client.put<{ access_token?: string; media_token?: string; refresh_token?: string }>(
      '/api/v1/users/me/password',
      {
        current_password: data.currentPassword,
        new_password: data.newPassword,
      },
    );
    if (raw && typeof raw.access_token === 'string') {
      client.setAccessToken(raw.access_token, undefined, raw.media_token ?? null);
    }
    if (raw && typeof raw.refresh_token === 'string') client.setRefreshToken(raw.refresh_token);
  },

  async uploadAvatar(file: UploadFileInput): Promise<{ avatar_path: string }> {
    return getApiClient().uploadFile('/api/v1/users/me/avatar', file, 'avatar');
  },

  /**
   * Absolute URL for a user's avatar, or `null` if they have none. Avatars are
   * served by the public `/storage/avatars/:filename` route (no token needed).
   * On web `getBaseUrl()` is `''`, so this returns the stored path unchanged.
   */
  avatarUrl(u: { avatarPath: string | null }): string | null {
    return u.avatarPath ? getApiClient().getBaseUrl() + u.avatarPath : null;
  },

  async getPublicProfile(id: number): Promise<PublicUser> {
    const raw = await getApiClient().get<RawPublicUser>('/api/v1/users/' + id);
    return mapPublicUser(raw);
  },

  async getPublicProfileByUsername(username: string): Promise<PublicUser> {
    const raw = await getApiClient().get<RawPublicUser>('/api/v1/public/users/' + username);
    return mapPublicUser(raw);
  },

  async getPublicProfileProjects(username: string): Promise<Project[]> {
    return getApiClient().get('/api/v1/public/users/' + username + '/projects');
  },

  async listUsers(
    cursor?: { cursor_created_at: string; cursor_id: number },
    search?: string,
  ): Promise<{
    items: User[];
    has_more: boolean;
    next_cursor?: { created_at: string; id: number } | undefined;
  }> {
    const params = new URLSearchParams();
    if (cursor?.cursor_created_at) params.set('cursor_created_at', cursor.cursor_created_at);
    if (cursor?.cursor_id) params.set('cursor_id', String(cursor.cursor_id));
    if (search) params.set('search', search);
    const qs = params.toString();
    const raw = await getApiClient().get<{
      items: RawUser[];
      has_more: boolean;
      next_cursor?: { created_at: string; id: number };
    }>('/api/v1/admin/users' + (qs ? '?' + qs : ''));
    return {
      items: raw.items.map(mapRawUser),
      has_more: raw.has_more,
      next_cursor: raw.next_cursor,
    };
  },

  async updateUser(
    id: number,
    data: { role?: string; displayName?: string | null; bio?: string | null },
  ): Promise<User> {
    const body: Record<string, unknown> = {};
    if (data.role !== undefined) body.role = data.role;
    if (data.displayName !== undefined) body.display_name = data.displayName;
    if (data.bio !== undefined) body.bio = data.bio;
    const raw = await getApiClient().put<RawUser>('/api/v1/admin/users/' + id, body);
    return mapRawUser(raw);
  },

  async deleteUser(id: number): Promise<void> {
    await getApiClient().del<void>('/api/v1/admin/users/' + id);
  },
};
