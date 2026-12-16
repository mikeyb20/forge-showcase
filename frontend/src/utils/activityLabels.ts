/** Keys must match the action strings the server's ActivityService emits
 *  (e.g. `file.upload`, not `file.uploaded`) — a mismatched key silently
 *  leaks the raw action string into the feed. */
export const ACTIVITY_ACTION_LABELS: Record<string, string> = {
  'file.upload': 'uploaded a file',
  'file.delete': 'deleted a file',
  'folder.created': 'created a folder',
  'message.sent': 'sent a message',
  'channel.created': 'created a channel',
  'project.created': 'created a project',
  'project.deleted': 'deleted a project',
  'playlist.created': 'created a playlist',
  'playlist.deleted': 'deleted a playlist',
  'user.signup': 'joined the platform',
  'user.login': 'logged in',
  'user.profile_update': 'updated their profile',
  'user.password_change': 'changed their password',
  'user.avatar_upload': 'changed their avatar',
};

export function describeActivityAction(action: string): string {
  return ACTIVITY_ACTION_LABELS[action] ?? action;
}
