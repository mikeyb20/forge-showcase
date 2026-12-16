import { resolveNotificationDeeplink, type DeeplinkTarget } from './deeplink.ts';
import { parseLibraryRoute, type LibraryNav } from './libraryRoute.ts';

export type AssistantTab =
  | 'Home'
  | 'Files'
  | 'Chat'
  | 'Music'
  | 'Notes'
  | 'Photos'
  | 'Calendar'
  | 'Projects'
  | 'More';

/** Where an assistant reply's web-style route lands in the phone app. */
export type AssistantNav =
  | { kind: 'target'; target: DeeplinkTarget }
  | { kind: 'tab'; tab: AssistantTab }
  | { kind: 'search' }
  | { kind: 'more'; screen: 'Calculator' | 'ProfileEdit' | 'NotificationPrefs' }
  /** The in-app Library (M-45): home search, a book, or an article. */
  | { kind: 'library'; nav: LibraryNav };

const TABS: Record<string, AssistantTab> = {
  '': 'Home',
  files: 'Files',
  chat: 'Chat',
  music: 'Music',
  notes: 'Notes',
  photos: 'Photos',
  calendar: 'Calendar',
  projects: 'Projects',
};

/**
 * Map a route from the assistant (`/calendar/4`, `/notes`, `/library/`...) to app navigation.
 * Returns null for pages the phone app doesn't have (activity, public profiles),
 * so the caller can hide the button.
 */
export function resolveAssistantRoute(path: string | null | undefined): AssistantNav | null {
  if (!path || !path.startsWith('/') || path.startsWith('//')) return null;
  if (path.includes('..') || path.includes('\0')) return null;
  // `/calculator?mode=graph&expr=…` and `/library?q=…` name a page plus its query.
  const bare = path.split(/[?#]/, 1)[0] ?? '';
  const segments = bare.slice(1).split('/').filter((s) => s.length > 0);
  const [head = '', id] = segments;

  if (head === 'library') {
    const nav = parseLibraryRoute(path);
    return nav ? { kind: 'library', nav } : null;
  }

  if (id !== undefined) {
    // The web calendar route is /calendar/:eventId; deeplinks call it /events/:id.
    const target = resolveNotificationDeeplink(head === 'calendar' ? `/events/${id}` : path);
    if (target) return { kind: 'target', target };
    if (head === 'files' || head === 'music' || head === 'calendar') return { kind: 'tab', tab: TABS[head]! };
    return null;
  }

  const tab = TABS[head];
  if (tab) return { kind: 'tab', tab };
  switch (head) {
    case 'search':
      return { kind: 'search' };
    case 'calculator':
      return { kind: 'more', screen: 'Calculator' };
    case 'profile':
      return { kind: 'more', screen: 'ProfileEdit' };
    case 'settings':
      return { kind: 'more', screen: 'NotificationPrefs' };
    default:
      return null;
  }
}
