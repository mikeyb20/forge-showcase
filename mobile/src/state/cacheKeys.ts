export function avatarCacheKey(userId: number): string {
  return `avatar_${userId}`;
}
