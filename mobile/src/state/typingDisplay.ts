import type { TypingUser } from '@forge/sdk';

export function formatTypingUsers(users: TypingUser[]): string | null {
  if (users.length === 0) return null;
  if (users.length === 1) return `${users[0].username} is typing…`;
  if (users.length === 2) return `${users[0].username} and ${users[1].username} are typing…`;
  return `${users[0].username} and ${users.length - 1} others are typing…`;
}
