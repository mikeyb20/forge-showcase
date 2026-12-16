import { useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useChatUnread } from '../../hooks/useChatUnread.ts';
import { BRAND } from '@forge/sdk';
import {
  Settings,
  ChevronsLeft,
  ChevronsRight,
  ChevronDown,
  Pencil,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.ts';
import { useLocalStorage } from '../../hooks/useLocalStorage.ts';
import { settingsPath } from '../settings/settingsTabs.ts';
import { NAV_ITEMS } from './navItems.ts';
import { useNavMenu } from './navMenuStore.ts';

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

const bottomItems = [
  { label: 'Settings', path: '/settings', icon: Settings },
];

function NavLink({
  item,
  active,
  collapsed,
  onClick,
  badge,
}: {
  item: { label: string; path: string; icon: LucideIcon };
  active: boolean;
  collapsed: boolean;
  onClick?: () => void;
  badge?: number;
}) {
  const Icon = item.icon;
  return (
    <Link
      to={item.path}
      onClick={onClick}
      className={`flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors
        ${collapsed ? 'justify-center' : ''}
        ${active
          ? 'bg-accent-muted text-accent'
          : 'text-text-secondary hover:bg-surface-tertiary hover:text-text-primary'
        }`}
      aria-label={collapsed ? item.label : undefined}
      aria-current={active ? 'page' : undefined}
    >
      <span className="relative flex-shrink-0">
        <Icon className="w-5 h-5" />
        {collapsed && badge != null && badge > 0 && (
          <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-accent" />
        )}
      </span>
      {!collapsed && <span className="flex-1">{item.label}</span>}
      {!collapsed && badge != null && badge > 0 && (
        <span className="ml-auto min-w-5 h-5 flex items-center justify-center rounded-full
                         bg-accent text-on-accent text-xs font-semibold px-1.5">
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </Link>
  );
}

export function Sidebar({ collapsed, onToggleCollapse, mobileOpen, onMobileClose }: SidebarProps) {
  const location = useLocation();
  const { totalUnread } = useChatUnread();
  const { user } = useAuth();
  const { menu } = useNavMenu(user?.id);
  // Folded folders are per device, like the collapsed sidebar.
  const [foldedIds, setFoldedIds] = useLocalStorage<string[]>('nav_folders_folded', []);
  const toggleFolder = useCallback(
    (id: string) => setFoldedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])),
    [setFoldedIds],
  );

  const isActive = useCallback((path: string) => {
    if (path === '/') return location.pathname === '/';
    return location.pathname.startsWith(path);
  }, [location.pathname]);

  const sidebarContent = (
    <div className="flex flex-col h-full">
      {/* The user's menu folders (fix item 59), each collapsible; Settings > Menu edits them. */}
      <nav className="flex-1 flex flex-col gap-1 px-2 py-4 overflow-y-auto" aria-label="Main">
        {/* An empty folder (just made in Settings > Menu) has nothing to show here yet. */}
        {menu.folders.filter((f) => f.items.some((p) => NAV_ITEMS[p])).map((folder, i) => {
          const folded = !collapsed && foldedIds.includes(folder.id);
          const headingId = `nav-folder-${folder.id}`;
          return (
            <div key={folder.id} className={i > 0 ? (collapsed ? 'border-t border-border-default pt-1 mt-1' : 'mt-2') : ''}>
              {!collapsed && (
                <button
                  type="button"
                  id={headingId}
                  onClick={() => toggleFolder(folder.id)}
                  aria-expanded={!folded}
                  className="w-full flex items-center gap-1 px-3 pb-1 text-xs font-semibold uppercase tracking-wide
                             text-text-muted hover:text-text-secondary transition-colors"
                >
                  <ChevronDown
                    className={`w-3 h-3 transition-transform ${folded ? '-rotate-90' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{folder.name}</span>
                </button>
              )}
              <ul className="flex flex-col gap-1" aria-labelledby={collapsed ? undefined : headingId}>
                {folder.items
                  .map((path) => NAV_ITEMS[path])
                  .filter((item) => item !== undefined)
                  // A folded folder still shows the page you're on.
                  .filter((item) => !folded || isActive(item.path))
                  .map((item) => (
                    <li key={item.path}>
                      <NavLink
                        item={item}
                        active={isActive(item.path)}
                        collapsed={collapsed}
                        onClick={mobileOpen ? onMobileClose : undefined}
                        badge={item.path === '/chat' ? totalUnread : undefined}
                      />
                    </li>
                  ))}
              </ul>
            </div>
          );
        })}
        {!collapsed && (
          <Link
            to={settingsPath('menu')}
            onClick={mobileOpen ? onMobileClose : undefined}
            className="mt-2 flex items-center gap-1.5 px-3 py-1 text-xs text-text-muted hover:text-text-secondary
                       transition-colors"
          >
            <Pencil className="w-3 h-3" aria-hidden="true" />
            Edit menu
          </Link>
        )}
      </nav>

      {/* Admin pages live in Settings > Admin since fix item 57, so the menu has no admin block. */}
      <div className="border-t border-border-default px-2 py-4 flex flex-col gap-1">
        {bottomItems.map((item) => (
          <NavLink
            key={item.path}
            item={item}
            active={isActive(item.path)}
            collapsed={collapsed}
            onClick={mobileOpen ? onMobileClose : undefined}
          />
        ))}

        {/* Collapse toggle — desktop only */}
        <button
          onClick={onToggleCollapse}
          className={`hidden md:flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium
                     text-text-secondary hover:bg-surface-tertiary hover:text-text-primary transition-colors
                     ${collapsed ? 'justify-center' : ''}`}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? (
            <ChevronsRight className="w-5 h-5 flex-shrink-0" />
          ) : (
            <>
              <ChevronsLeft className="w-5 h-5 flex-shrink-0" />
              <span>Collapse</span>
            </>
          )}
        </button>

        {!collapsed && (
          <Link
            to="/settings?tab=about"
            onClick={mobileOpen ? onMobileClose : undefined}
            className="px-3 pt-2 text-xs text-text-muted hover:text-text-secondary transition-colors"
          >
            {BRAND.product}
          </Link>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        className={`hidden md:block flex-shrink-0 bg-surface-secondary border-r border-border-default
                    transition-[width] duration-200 overflow-hidden
                    ${collapsed ? 'w-sidebar-collapsed' : 'w-sidebar-expanded'}`}
      >
        {sidebarContent}
      </aside>

      {/* Mobile overlay */}
      {mobileOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/50 md:hidden"
            onClick={onMobileClose}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 left-0 z-40 w-sidebar-expanded bg-surface-secondary
                            border-r border-border-default md:hidden pt-navbar-height
                            animate-slide-in-left">
            {sidebarContent}
          </aside>
        </>
      )}
    </>
  );
}
