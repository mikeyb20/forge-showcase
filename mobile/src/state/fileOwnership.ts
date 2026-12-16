export function isFileOwner(
  file: { owner_id: number },
  currentUserId: number | null | undefined,
): boolean {
  if (currentUserId === null || currentUserId === undefined) return false;
  return file.owner_id === currentUserId;
}
