import {
  Home,
  Activity,
  FolderOpen,
  Music,
  MessageSquare,
  Briefcase,
  Calculator,
  FileText,
  Image as ImageIcon,
  CalendarDays,
  Library,
  Sparkles,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  label: string;
  path: string;
  icon: LucideIcon;
}

/**
 * Every page the left menu can show, by path (the SDK's NAV_PATHS). Which folder each one sits in
 * is the user's menu (fix item 59, navMenuStore).
 */
export const NAV_ITEMS: Readonly<Record<string, NavItem>> = {
  '/': { label: 'Dashboard', path: '/', icon: Home },
  '/notes': { label: 'Notes', path: '/notes', icon: FileText },
  '/calendar': { label: 'Calendar', path: '/calendar', icon: CalendarDays },
  // Saved Assistant chats (fix list 22); the header button still opens the quick panel.
  '/assistant': { label: 'Assistant', path: '/assistant', icon: Sparkles },
  '/files': { label: 'Files', path: '/files', icon: FolderOpen },
  '/photos': { label: 'Photos', path: '/photos', icon: ImageIcon },
  '/music': { label: 'Music', path: '/music', icon: Music },
  // Offline library, a normal page since F-40 (AC-255).
  '/library': { label: 'Library', path: '/library', icon: Library },
  '/projects': { label: 'Projects', path: '/projects', icon: Briefcase },
  '/calculator': { label: 'Calculator', path: '/calculator', icon: Calculator },
  '/chat': { label: 'Chat', path: '/chat', icon: MessageSquare },
  '/activity': { label: 'Activity', path: '/activity', icon: Activity },
};
