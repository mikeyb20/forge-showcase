// The Settings tabs (fix item 56): one list for the tab nav, the redirects from the old admin and
// Assistant pages, and the ?tab= links elsewhere in the app. Admin tabs are listed only for admins.

export type SettingsTabId =
  | 'account'
  | 'appearance'
  | 'menu'
  | 'playback'
  | 'assistant'
  | 'notifications'
  | 'users'
  | 'invites'
  | 'config'
  | 'usage'
  | 'llm'
  | 'about';

export interface SettingsTab {
  id: SettingsTabId;
  label: string;
  /** Admin tabs sit under an "Admin" heading and only admins see or open them. */
  admin?: boolean;
}

export const SETTINGS_TABS: readonly SettingsTab[] = [
  { id: 'account', label: 'Account' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'menu', label: 'Menu' },
  { id: 'playback', label: 'Playback' },
  { id: 'assistant', label: 'Assistant' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'users', label: 'Users', admin: true },
  { id: 'invites', label: 'Invites', admin: true },
  { id: 'config', label: 'Server config', admin: true },
  { id: 'usage', label: 'Assistant usage', admin: true },
  { id: 'llm', label: 'LLM settings', admin: true },
  { id: 'about', label: 'About' },
];

export type AdminTabId = Extract<SettingsTabId, 'users' | 'invites' | 'config' | 'usage' | 'llm'>;

export function isAdminTab(tab: SettingsTabId): tab is AdminTabId {
  return SETTINGS_TABS.some((t) => t.id === tab && t.admin);
}

/** The tabs a user may see, in nav order. */
export function visibleSettingsTabs(isAdmin: boolean): SettingsTab[] {
  return SETTINGS_TABS.filter((t) => isAdmin || !t.admin);
}

/**
 * The tab to show for a ?tab= value: unknown values and admin tabs for non-admins fall back to
 * Account, so an old or shared link never shows an admin page to someone who can't use it.
 */
export function resolveSettingsTab(value: string | null, isAdmin: boolean): SettingsTabId {
  const tab = visibleSettingsTabs(isAdmin).find((t) => t.id === value);
  return tab ? tab.id : 'account';
}

/** The address of one Settings tab, e.g. settingsPath('llm') = "/settings?tab=llm". */
export function settingsPath(tab: SettingsTabId): string {
  return tab === 'account' ? '/settings' : `/settings?tab=${tab}`;
}

/**
 * Pages that moved into Settings (fix item 57). Their old addresses stay as redirects so
 * bookmarks, the Assistant's open_page and dashboard links keep working.
 */
export const MOVED_TO_SETTINGS: ReadonlyArray<readonly [oldPath: string, tab: SettingsTabId]> = [
  ['/admin/users', 'users'],
  ['/admin/invites', 'invites'],
  ['/admin/config', 'config'],
  ['/assistant/usage', 'usage'],
  ['/assistant/settings', 'llm'],
];
