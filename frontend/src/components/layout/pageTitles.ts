// The one route-to-title map (D-38). The header shows "Forge / {title}" from here; pages keep a
// visually hidden h1 with the same text instead of a big visible title (AC-69).
// Order matters: the first prefix that matches wins, so longer prefixes come first.

const PAGE_TITLES: ReadonlyArray<readonly [prefix: string, title: string]> = [
  ['/assistant', 'Assistant'],
  ['/activity', 'Activity'],
  ['/files', 'Files'],
  ['/music', 'Music'],
  ['/media', 'Media'],
  ['/chat', 'Chat'],
  ['/projects', 'Projects'],
  ['/calculator', 'Calculator'],
  ['/notes', 'Notes'],
  ['/photos', 'Photos'],
  ['/calendar', 'Calendar'],
  ['/settings', 'Settings'],
  ['/profile', 'Profile'],
  ['/u/', 'Profile'],
  ['/search', 'Search'],
  ['/library', 'Library'],
];

/** The page name for a path, e.g. "/calendar/12" -> "Calendar". "/" is the Dashboard. */
export function pageTitle(pathname: string): string {
  if (pathname === '/' || pathname === '') return 'Dashboard';
  for (const [prefix, title] of PAGE_TITLES) {
    if (prefix.endsWith('/') ? pathname.startsWith(prefix)
      : pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return title;
    }
  }
  return 'Dashboard';
}
