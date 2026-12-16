import { Markdown } from '../ui/Markdown.tsx';
import { Link } from 'react-router-dom';
import type { User } from '@forge/sdk';
import type { PublicUser } from '@forge/sdk';
import { getDisplayName } from '../../utils/user.ts';

interface ProfileDisplayProps {
  user: User | PublicUser;
  isOwnProfile: boolean;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export function ProfileDisplay({ user, isOwnProfile }: ProfileDisplayProps) {
  const displayName = getDisplayName(user);
  const initial = displayName[0].toUpperCase();

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start gap-4">
        {user.avatarPath ? (
          <img
            src={user.avatarPath}
            alt={displayName}
            className="w-16 h-16 rounded-full object-cover shrink-0"
          />
        ) : (
          <div className="w-16 h-16 rounded-full bg-accent text-on-accent flex items-center justify-center
                          text-2xl font-semibold shrink-0">
            {initial}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-semibold text-text-primary truncate">
            {displayName}
          </h2>
          <p className="text-sm text-text-secondary">@{user.username}</p>
          <p className="text-xs text-text-muted mt-1">
            Member since {formatDate(user.createdAt)}
          </p>
        </div>
        {isOwnProfile && (
          <Link
            to="/settings"
            className="shrink-0 bg-surface-tertiary hover:bg-surface-elevated text-text-primary
                       text-sm font-medium px-3 py-1.5 rounded-md border border-border-default
                       transition-colors"
          >
            Edit Profile
          </Link>
        )}
      </div>

      {/* Bio */}
      {user.bio && (
        <div className="bg-surface-secondary rounded-lg border border-border-default p-4">
          <Markdown>{user.bio}</Markdown>
        </div>
      )}
    </div>
  );
}
