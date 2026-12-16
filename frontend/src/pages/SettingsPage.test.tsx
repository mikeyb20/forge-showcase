import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { MOVED_TO_SETTINGS, resolveSettingsTab, settingsPath, visibleSettingsTabs } from '../components/settings/settingsTabs.ts';
import { MovedToSettings } from '../components/settings/MovedToSettings.tsx';

const auth = vi.hoisted(() => ({ role: 'member', isLoading: false }));
vi.mock('../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: auth.role }, isLoading: auth.isLoading }),
}));
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
// Each tab's body has its own tests; here they only need to say which one is showing.
vi.mock('../components/settings/AccountTab.tsx', () => ({ AccountTab: () => <p>account body</p> }));
vi.mock('../components/settings/AppearanceTab.tsx', () => ({ AppearanceTab: () => <p>appearance body</p> }));
vi.mock('../components/settings/MenuTab.tsx', () => ({ MenuTab: () => <p>menu body</p> }));
vi.mock('../components/settings/PlaybackTab.tsx', () => ({ PlaybackTab: () => <p>playback body</p> }));
vi.mock('../components/settings/AssistantTab.tsx', () => ({ AssistantTab: () => <p>assistant body</p> }));
vi.mock('../components/settings/NotificationsTab.tsx', () => ({ NotificationsTab: () => <p>notifications body</p> }));
vi.mock('../components/settings/AdminTab.tsx', () => ({
  AdminTab: ({ tab }: { tab: string }) => <p>admin {tab} body</p>,
}));
vi.mock('../components/brand/AboutPanel.tsx', () => ({ AboutPanel: () => <p>about body</p> }));

import { SettingsPage } from './SettingsPage.tsx';

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname + loc.search}</p>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<p>home page</p>} />
        <Route path="/settings" element={<SettingsPage />} />
        {MOVED_TO_SETTINGS.map(([p, tab]) => (
          <Route key={p} path={p} element={<MovedToSettings tab={tab} />} />
        ))}
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

const where = () => screen.getByTestId('where').textContent;
const tabNames = () => within(screen.getByTestId('settings-tablist')).getAllByRole('tab').map((t) => t.textContent);

beforeEach(() => {
  auth.role = 'member';
  auth.isLoading = false;
});

describe('fix item 56: Settings tabs', () => {
  test('members see Account, Appearance, Menu, Playback, Assistant, Notifications, About and no Admin', () => {
    renderAt('/settings');
    expect(tabNames()).toEqual(['Account', 'Appearance', 'Menu', 'Playback', 'Assistant', 'Notifications', 'About']);
    expect(screen.queryByText('Admin')).toBeNull();
    expect(screen.getByText('account body')).toBeTruthy();
  });

  test('admins also get the Admin group: Users, Invites, Server config, Assistant usage, LLM settings', () => {
    auth.role = 'admin';
    renderAt('/settings');
    expect(tabNames()).toEqual([
      'Account', 'Appearance', 'Menu', 'Playback', 'Assistant', 'Notifications',
      'Users', 'Invites', 'Server config', 'Assistant usage', 'LLM settings', 'About',
    ]);
    expect(screen.getByText('Admin')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Admin: Users' })).toBeTruthy();
  });

  test('picking a tab shows it and puts it in the address', () => {
    renderAt('/settings');
    fireEvent.click(screen.getByRole('tab', { name: 'Notifications' }));
    expect(screen.getByText('notifications body')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Notifications' }).getAttribute('aria-selected')).toBe('true');
    expect(where()).toBe('/settings?tab=notifications');
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    expect(where()).toBe('/settings');
  });

  test('?tab= opens that tab (the sidebar links to ?tab=about and ?tab=menu)', () => {
    renderAt('/settings?tab=about');
    expect(screen.getByText('about body')).toBeTruthy();
  });

  test('fix item 59: ?tab=menu opens Settings > Menu', () => {
    renderAt('/settings?tab=menu');
    expect(screen.getByText('menu body')).toBeTruthy();
  });

  test('a member asking for an admin tab gets Account', () => {
    renderAt('/settings?tab=llm');
    expect(screen.getByText('account body')).toBeTruthy();
    expect(screen.queryByText(/admin llm body/)).toBeNull();
  });

  test('desktop list, phone scrolling row', () => {
    renderAt('/settings');
    const list = screen.getByTestId('settings-tablist');
    expect(list.className).toContain('flex-row');
    expect(list.className).toContain('overflow-x-auto');
    expect(list.className).toContain('md:flex-col');
  });
});

describe('fix item 57: old pages land on their Settings tab', () => {
  test.each([
    ['/admin/users', '/settings?tab=users', 'admin users body'],
    ['/admin/invites', '/settings?tab=invites', 'admin invites body'],
    ['/admin/config', '/settings?tab=config', 'admin config body'],
    ['/assistant/usage', '/settings?tab=usage', 'admin usage body'],
    ['/assistant/settings', '/settings?tab=llm', 'admin llm body'],
  ])('admin: %s -> %s', (from, to, body) => {
    auth.role = 'admin';
    renderAt(from);
    expect(where()).toBe(to);
    expect(screen.getByText(body)).toBeTruthy();
  });

  test.each(MOVED_TO_SETTINGS.map(([p]) => p))('member: %s goes home', (from) => {
    renderAt(from);
    expect(where()).toBe('/');
    expect(screen.getByText('home page')).toBeTruthy();
  });
});

describe('settingsTabs helpers', () => {
  test('settingsPath', () => {
    expect(settingsPath('account')).toBe('/settings');
    expect(settingsPath('llm')).toBe('/settings?tab=llm');
  });

  test('resolveSettingsTab falls back to Account', () => {
    expect(resolveSettingsTab(null, true)).toBe('account');
    expect(resolveSettingsTab('nope', true)).toBe('account');
    expect(resolveSettingsTab('users', false)).toBe('account');
    expect(resolveSettingsTab('users', true)).toBe('users');
  });

  test('admin tabs are contiguous, so one "Admin" heading covers them', () => {
    const flags = visibleSettingsTabs(true).map((t) => !!t.admin);
    const first = flags.indexOf(true);
    const last = flags.lastIndexOf(true);
    expect(flags.slice(first, last + 1).every(Boolean)).toBe(true);
  });
});
