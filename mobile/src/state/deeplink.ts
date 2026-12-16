export type DeeplinkTarget =
  | { stack: 'Chat'; screen: 'MessageThread'; params: { channelId: number } }
  | { stack: 'Files'; screen: 'FileDetail'; params: { fileId: number } }
  | { stack: 'Notes'; screen: 'NoteDetail'; params: { noteId: number } }
  | { stack: 'Notes'; screen: 'NoteList'; params: { kind: 'report'; openLatest: true } }
  | { stack: 'Calendar'; screen: 'EventDetail'; params: { eventId: number } }
  | { stack: 'Projects'; screen: 'ProjectDetail'; params: { projectId: number } }
  | { stack: 'More'; screen: 'Notifications' | 'Calculator' };

function parsePositiveInt(s: string | undefined): number | null {
  if (s === undefined) return null;
  if (!/^[0-9]+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

// URL heads whose second segment is a positive-int id, mapped to their nav target.
const ID_TARGETS: Record<string, (id: number) => DeeplinkTarget> = {
  chat: (channelId) => ({ stack: 'Chat', screen: 'MessageThread', params: { channelId } }),
  files: (fileId) => ({ stack: 'Files', screen: 'FileDetail', params: { fileId } }),
  notes: (noteId) => ({ stack: 'Notes', screen: 'NoteDetail', params: { noteId } }),
  events: (eventId) => ({ stack: 'Calendar', screen: 'EventDetail', params: { eventId } }),
  projects: (projectId) => ({ stack: 'Projects', screen: 'ProjectDetail', params: { projectId } }),
};

export function resolveNotificationDeeplink(
  targetUrl: string | null | undefined,
): DeeplinkTarget | null {
  if (!targetUrl) return null;
  if (targetUrl.includes('..') || targetUrl.includes('\0')) return null;

  const [path, query = ''] = targetUrl.split('?', 2);
  // The "brief ready" notification targets /notes?kind=report (D-33): open the
  // newest report in the reader (AC-55).
  if (/^\/?notes\/?$/.test(path) && new URLSearchParams(query).get('kind') === 'report') {
    return { stack: 'Notes', screen: 'NoteList', params: { kind: 'report', openLatest: true } };
  }
  const stripped = path.startsWith('/') ? path.slice(1) : path;
  const segments = stripped.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return null;

  const [head, second] = segments;
  if (head === 'notifications') {
    return { stack: 'More', screen: 'Notifications' };
  }
  const buildTarget = ID_TARGETS[head];
  if (!buildTarget) return null;
  const id = parsePositiveInt(second);
  if (id === null) return null;
  return buildTarget(id);
}
