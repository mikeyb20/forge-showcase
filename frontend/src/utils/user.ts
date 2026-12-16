export function getDisplayName(user: { displayName?: string | null; username: string } | null | undefined): string {
  return user?.displayName || user?.username || '?';
}
