import { Fragment, useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell.tsx';
import { AboutPanel } from '../components/brand/AboutPanel.tsx';
import { AccountTab } from '../components/settings/AccountTab.tsx';
import { AppearanceTab } from '../components/settings/AppearanceTab.tsx';
import { MenuTab } from '../components/settings/MenuTab.tsx';
import { PlaybackTab } from '../components/settings/PlaybackTab.tsx';
import { AssistantTab } from '../components/settings/AssistantTab.tsx';
import { NotificationsTab } from '../components/settings/NotificationsTab.tsx';
import { AdminTab } from '../components/settings/AdminTab.tsx';
import {
  isAdminTab,
  resolveSettingsTab,
  visibleSettingsTabs,
  type SettingsTab,
  type SettingsTabId,
} from '../components/settings/settingsTabs.ts';
import { useAuth } from '../hooks/useAuth.ts';

function tabClass(active: boolean, admin: boolean): string {
  return [
    'shrink-0 md:shrink text-left px-3 py-2 rounded-md text-sm font-medium transition-colors whitespace-nowrap',
    admin ? 'md:pl-6' : '',
    active
      ? 'bg-surface-tertiary text-text-primary'
      : 'text-text-secondary hover:text-text-primary hover:bg-surface-secondary',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Settings (fix item 56): every option in one place. Tabs are a list on the left on desktop and
 * one scrolling row on a phone; the tab is in the address (?tab=) so links and the redirects
 * from the old admin and Assistant pages land on the right one (fix item 57). Admin tabs sit
 * under an "Admin" heading and only admins see them; anyone else asking for one gets Account.
 */
export function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const activeTab = resolveSettingsTab(searchParams.get('tab'), isAdmin);
  const tabs = visibleSettingsTabs(isAdmin);
  const wide = isAdminTab(activeTab);

  // On a phone the tab row scrolls sideways: keep the open tab in view (e.g. after a redirect).
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  const select = useCallback(
    (id: SettingsTabId) => {
      setSearchParams(id === 'account' ? {} : { tab: id }, { replace: true });
    },
    [setSearchParams],
  );

  const renderTab = (t: SettingsTab, i: number) => {
    const firstAdmin = t.admin && !tabs[i - 1]?.admin;
    return (
      <Fragment key={t.id}>
        {firstAdmin && (
          <span
            className="shrink-0 self-center md:self-auto px-3 pt-2 md:pt-3 pb-1 text-xs font-semibold uppercase
                       tracking-wide text-text-muted"
            aria-hidden="true"
          >
            Admin
          </span>
        )}
        <button
          type="button"
          role="tab"
          id={`settings-tab-${t.id}`}
          aria-selected={activeTab === t.id}
          aria-controls="settings-panel"
          aria-label={t.admin ? `Admin: ${t.label}` : undefined}
          onClick={() => select(t.id)}
          className={tabClass(activeTab === t.id, !!t.admin)}
        >
          {t.label}
        </button>
      </Fragment>
    );
  };

  return (
    <AppShell>
      <div className="p-4 sm:p-6 max-w-6xl mx-auto">
        <h1 className="sr-only">Settings</h1>

        <div className="flex flex-col md:flex-row gap-6">
          {/* Desktop: a list on the left. Phone: one row that scrolls sideways. */}
          <nav aria-label="Settings sections" className="md:w-48 shrink-0 -mx-4 px-4 md:mx-0 md:px-0">
            <div
              ref={listRef}
              role="tablist"
              className="flex flex-row md:flex-col gap-1 overflow-x-auto md:overflow-visible pb-1 md:pb-0"
              data-testid="settings-tablist"
            >
              {tabs.map(renderTab)}
            </div>
          </nav>

          <div
            id="settings-panel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            // Admin tables use the full width; forms stay at a readable width.
            className={`flex-1 min-w-0 ${wide ? '' : 'max-w-3xl'}`}
          >
            {activeTab === 'account' && <AccountTab />}
            {activeTab === 'appearance' && <AppearanceTab />}
            {activeTab === 'menu' && <MenuTab />}
            {activeTab === 'playback' && <PlaybackTab />}
            {activeTab === 'assistant' && <AssistantTab />}
            {activeTab === 'notifications' && <NotificationsTab />}
            {isAdminTab(activeTab) && <AdminTab tab={activeTab} />}
            {activeTab === 'about' && <AboutPanel />}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
