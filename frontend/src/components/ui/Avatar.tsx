import { AVATAR_TEXT_COLOR, avatarColor, avatarInitial, usersApi } from '@forge/sdk';

const SIZES = { xs: 'w-6 h-6 text-[10px]', sm: 'w-8 h-8 text-sm', md: 'w-10 h-10 text-base', lg: 'w-16 h-16 text-2xl' } as const;

export interface AvatarProps {
  /** Display name or username: the initial and the accessible name. */
  name: string;
  /** Server avatar path (e.g. Message.senderAvatarPath, User.avatarPath); photo when set. */
  avatarPath?: string | null | undefined;
  /** Picks the fixed per-user colour for the initial (AC-73). Without it, the accent. */
  userId?: number | undefined;
  size?: keyof typeof SIZES;
  /** Hide from screen readers when the name is already read next to it. */
  decorative?: boolean;
  className?: string;
}

/**
 * Shared web avatar (F-20): the user's photo, else their initial on a colour fixed per user.
 * Matches mobile/src/components/ui/Avatar.tsx. The initial colours are the SDK's fixed
 * avatar set, each 4.5:1 with the dark initial in every theme.
 */
export function Avatar({ name, avatarPath, userId, size = 'sm', decorative = false, className = '' }: AvatarProps) {
  const shape = `${SIZES[size]} rounded-full flex-shrink-0 ${className}`;
  const a11y = decorative ? { 'aria-hidden': true as const } : { role: 'img', 'aria-label': name };
  const url = usersApi.avatarUrl({ avatarPath: avatarPath ?? null });
  if (url) {
    return <img src={url} alt={decorative ? '' : name} aria-hidden={decorative || undefined} className={`${shape} object-cover`} />;
  }
  const initial = avatarInitial(name);
  if (userId === undefined) {
    return (
      <span {...a11y} className={`${shape} bg-accent text-on-accent flex items-center justify-center font-semibold`}>
        {initial}
      </span>
    );
  }
  return (
    <span
      {...a11y}
      className={`${shape} flex items-center justify-center font-semibold`}
      style={{ backgroundColor: avatarColor(userId), color: AVATAR_TEXT_COLOR }}
    >
      {initial}
    </span>
  );
}
