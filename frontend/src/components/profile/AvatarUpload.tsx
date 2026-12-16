import { useCallback, useRef, useState } from 'react';
import { Camera, Loader2 } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.ts';
import { usersApi } from '@forge/sdk';
import { getDisplayName } from '../../utils/user.ts';

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/gif'];
const MAX_SIZE = 5 * 1024 * 1024; // 5MB

/**
 * The avatar picker. `compact` (Settings > Account, fix item 56) is a smaller circle with no
 * caption, for the top of the profile card, which says "Click the picture to change it" itself.
 */
export function AvatarUpload({ compact = false }: { compact?: boolean }) {
  const { user, updateUser } = useAuth();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const displayName = getDisplayName(user);
  const initial = displayName[0].toUpperCase();

  const handleClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Reset input so re-selecting same file works
    e.target.value = '';

    // Client-side validation
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setError('Please select a JPEG, PNG, or GIF image.');
      return;
    }
    if (file.size > MAX_SIZE) {
      setError('Image must be under 5MB.');
      return;
    }

    setError(null);
    setUploading(true);

    try {
      const result = await usersApi.uploadAvatar(file);
      updateUser({ avatarPath: result.avatar_path });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }, [updateUser]);

  return (
    <div className={compact ? 'flex flex-col gap-1 shrink-0' : 'flex flex-col items-center gap-3'}>
      <button
        type="button"
        onClick={handleClick}
        disabled={uploading}
        className={`relative group ${compact ? 'w-14 h-14' : 'w-20 h-20'} rounded-full overflow-hidden
                   focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2
                   focus:ring-offset-surface-secondary disabled:cursor-not-allowed`}
        aria-label="Upload avatar"
      >
        {user?.avatarPath ? (
          <img
            src={user.avatarPath}
            alt="Avatar"
            className="w-full h-full object-cover"
          />
        ) : (
          <div className={`w-full h-full bg-accent text-on-accent flex items-center justify-center
                          ${compact ? 'text-xl' : 'text-2xl'} font-semibold`}>
            {initial}
          </div>
        )}

        {/* Hover overlay */}
        <div className="absolute inset-0 bg-black/50 flex items-center justify-center
                        opacity-0 group-hover:opacity-100 transition-opacity">
          {uploading ? (
            <Loader2 className="w-6 h-6 text-white animate-spin" />
          ) : (
            <Camera className="w-6 h-6 text-white" />
          )}
        </div>
      </button>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif"
        className="hidden"
        onChange={handleFileChange}
      />

      {!compact && <p className="text-xs text-text-muted">Click to upload avatar</p>}

      {error && (
        <p className="text-xs text-error">{error}</p>
      )}
    </div>
  );
}
