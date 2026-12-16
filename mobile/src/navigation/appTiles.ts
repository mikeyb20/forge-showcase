import type { Ionicons } from '@expo/vector-icons';

export type AppTileIcon = keyof typeof Ionicons.glyphMap;

/**
 * Where a tile goes. `tab` opens a hidden tab route as the old tab button did (its stack
 * keeps its place); `more` opens a screen in the More stack (MoreMenu is "Settings").
 */
export type AppTileTarget =
  | { kind: 'tab'; tab: 'Notes' | 'Photos' | 'Calendar' | 'Projects' }
  | { kind: 'more'; screen: 'MoreMenu' | 'Notifications' | 'Calculator' | 'Library' | 'Assistant' | 'Todos' }
  /** The Inbox screen in the Notes stack, above the Notes list (D-14: no sixth tab). */
  | { kind: 'inbox' };

export interface AppTile {
  id: string;
  /** One word: tiles are narrow. */
  label: string;
  icon: AppTileIcon;
  target: AppTileTarget;
  /** Which live count, if any, badges the tile. */
  badge?: 'notifications' | 'inbox';
}

/** The live counts tiles can show. */
export interface AppTileCounts {
  notifications: number;
  inbox: number;
}

/** Tiles in the Apps sheet and Home's "Your apps" row, in display order. */
export const APP_TILES: readonly AppTile[] = [
  { id: 'inbox', label: 'Inbox', icon: 'file-tray-outline', target: { kind: 'inbox' }, badge: 'inbox' },
  { id: 'notes', label: 'Notes', icon: 'document-text-outline', target: { kind: 'tab', tab: 'Notes' } },
  { id: 'photos', label: 'Photos', icon: 'images-outline', target: { kind: 'tab', tab: 'Photos' } },
  {
    id: 'calendar',
    label: 'Calendar',
    icon: 'calendar-outline',
    target: { kind: 'tab', tab: 'Calendar' },
  },
  {
    id: 'projects',
    label: 'Projects',
    icon: 'briefcase-outline',
    target: { kind: 'tab', tab: 'Projects' },
  },
  // Fix list 72: the saved-chats Assistant page (fix 79), like the web's /assistant.
  {
    id: 'assistant',
    label: 'Assistant',
    icon: 'chatbubble-ellipses-outline',
    target: { kind: 'more', screen: 'Assistant' },
  },
  {
    id: 'notifications',
    label: 'Notifications',
    icon: 'notifications-outline',
    target: { kind: 'more', screen: 'Notifications' },
    badge: 'notifications',
  },
  {
    id: 'calculator',
    label: 'Calculator',
    icon: 'calculator-outline',
    target: { kind: 'more', screen: 'Calculator' },
  },
  // E12 (D-131): the simple to-do list, like the web's To-dos page.
  { id: 'todos', label: 'To-dos', icon: 'checkbox-outline', target: { kind: 'more', screen: 'Todos' } },
  {
    id: 'settings',
    label: 'Settings',
    icon: 'settings-outline',
    target: { kind: 'more', screen: 'MoreMenu' },
  },
  // Mirrors the More menu's Library row: the in-app Library (M-45, AC-265).
  { id: 'library', label: 'Library', icon: 'library-outline', target: { kind: 'more', screen: 'Library' } },
];

/** Badge count for a tile, given the live counts it can show. */
export function appTileBadgeCount(tile: AppTile, counts: AppTileCounts): number {
  return tile.badge ? counts[tile.badge] : 0;
}
