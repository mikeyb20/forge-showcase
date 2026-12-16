import { useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, LogOut, User, Settings } from 'lucide-react';
import { BRAND } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { BrandHat } from '../brand/BrandHat.tsx';
import { pageTitle } from './pageTitles.ts';
import { useDropdown } from '../../hooks/useDropdown.ts';
import { AssistantPanel } from '../common/AssistantPanel.tsx';
import { NotificationBell } from '../common/NotificationBell.tsx';
import { SearchBar } from '../common/SearchBar.tsx';
import { ThemeToggle } from '../common/ThemeToggle.tsx';
import { getDisplayName } from '../../utils/user.ts';

interface NavBarProps {
  onHamburgerClick: () => void;
}

export function NavBar({ onHamburgerClick }: NavBarProps) {
  const { user, logout } = useAuth();
  const { isOpen, toggle, close, ref } = useDropdown();
  const title = pageTitle(useLocation().pathname);

  const initial = getDisplayName(user)[0].toUpperCase();

  const handleLogout = useCallback(() => {
    close();
    logout();
  }, [close, logout]);

  return (
    // Flavour (AC-70): the theme's header tint fades into the surface, with a 2 px rule under it.
    <header className="fixed top-0 left-0 right-0 z-30 h-navbar-height bg-surface-secondary
                        bg-linear-to-r from-header-fade to-surface-secondary to-60%
                        border-b-2 border-header-rule flex items-center px-4 gap-4">
      {/* Left: hamburger (mobile) + hat + "Forge / {page}" (AC-68) */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          onClick={onHamburgerClick}
          className="md:hidden hover:bg-surface-tertiary text-text-secondary p-2 rounded-md transition-colors"
          aria-label="Toggle sidebar"
        >
          <Menu className="w-5 h-5" />
        </button>

        <Link to="/" className="flex items-center gap-2 group shrink-0" aria-label={`${BRAND.product}, home`}>
          <BrandHat className="w-10 h-10" />
          {/* Below sm the hat stands for "Forge" so the page name fits (AC-146). */}
          <span className="hidden sm:inline text-lg font-semibold text-text-primary group-hover:text-accent transition-colors">
            {BRAND.product}
          </span>
        </Link>
        <span aria-hidden="true" className="hidden sm:inline text-lg font-semibold text-header-rule">/</span>
        <span data-testid="page-title" className="text-lg text-text-primary truncate min-w-0">{title}</span>
      </div>

      {/* Search in the middle (fix item 55): it takes the free width, up to 560 px, centred. */}
      <div className="hidden md:flex flex-1 min-w-0 justify-center px-4">
        <SearchBar className="w-full max-w-[560px]" />
      </div>

      {/* Right: assistant, notifications and the user menu, pinned to the far edge on every width. */}
      <div data-testid="navbar-actions" className="ml-auto md:ml-0 flex items-center gap-4 shrink-0">
        <AssistantPanel />
        <NotificationBell />
        <div className="relative" ref={ref}>
          <button
            onClick={toggle}
            className="w-8 h-8 rounded-full bg-accent text-on-accent flex items-center justify-center
                       text-sm font-medium hover:bg-accent-hover transition-colors overflow-hidden"
            aria-label="User menu"
            aria-expanded={isOpen}
          >
            {user?.avatarPath ? (
              <img src={user.avatarPath} alt="Avatar" className="w-8 h-8 rounded-full object-cover" />
            ) : (
              initial
            )}
          </button>

          {isOpen && (
            <div
              className="absolute right-0 mt-1 w-56 bg-surface-elevated border border-border-default
                            rounded-lg shadow-lg py-1 z-50"
              role="menu"
            >
              {/* User info */}
              <div className="px-3 py-2 border-b border-border-default">
                <p className="text-sm font-medium text-text-primary truncate">
                  {getDisplayName(user)}
                </p>
                <p className="text-xs text-text-muted truncate">
                  @{user?.username}
                </p>
              </div>

              {/* Nav links */}
              <Link
                to="/profile"
                onClick={close}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-text-primary
                           hover:bg-surface-tertiary transition-colors"
                role="menuitem"
              >
                <User className="w-4 h-4" />
                Profile
              </Link>
              <Link
                to="/settings"
                onClick={close}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-text-primary
                           hover:bg-surface-tertiary transition-colors"
                role="menuitem"
              >
                <Settings className="w-4 h-4" />
                Settings
              </Link>

              {/* Theme toggle */}
              <div className="px-3 py-2 border-t border-border-default">
                <p className="text-xs text-text-muted mb-1.5">Theme</p>
                <ThemeToggle compact />
              </div>

              {/* Logout */}
              <div className="border-t border-border-default">
                <button
                  onClick={handleLogout}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-error
                             hover:bg-error/10 transition-colors"
                  role="menuitem"
                >
                  <LogOut className="w-4 h-4" />
                  Log out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
