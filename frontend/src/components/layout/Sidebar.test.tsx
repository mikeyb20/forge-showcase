import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../hooks/useChatUnread.ts', () => ({
  useChatUnread: () => ({ totalUnread: 0 }),
}));
const prefs = vi.hoisted(() => ({ navMenu: vi.fn(), saveNavMenu: vi.fn() }));
vi.mock('@forge/sdk', async (orig) => {
  const real = await orig<typeof import('@forge/sdk')>();
  return { ...real, uiPrefsApi: { ...real.uiPrefsApi, ...prefs } };
});
vi.mock('../../hooks/useAuth.ts', () => ({ useAuth: () => ({ user: { id: 1, role: 'member' } }) }));

import { defaultNavMenu } from '@forge/sdk';
import { Sidebar } from './Sidebar.tsx';
import { resetNavMenuStore } from './navMenuStore.ts';

beforeEach(() => {
  resetNavMenuStore();
  localStorage.clear();
  prefs.navMenu.mockReset().mockResolvedValue({ menu: defaultNavMenu(), saved: false });
});

function renderSidebar(collapsed = false, at = '/') {
  return render(
    <MemoryRouter initialEntries={[at]}>
      <Sidebar collapsed={collapsed} onToggleCollapse={() => {}} mobileOpen={false} onMobileClose={() => {}} />
    </MemoryRouter>,
  );
}

describe('AC-255 Sidebar library link', () => {
  test('is a normal page link in the same tab', () => {
    renderSidebar();
    const link = screen.getByRole('link', { name: 'Library' });
    expect(link).toHaveAttribute('href', '/library');
    expect(link).not.toHaveAttribute('target');
  });

  test('is marked as the current page on any library address', () => {
    renderSidebar(false, '/library/read/wikipedia_en_all/A/Water');
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
  });

  test('keeps an accessible name when the sidebar is collapsed', () => {
    renderSidebar(true);
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('href', '/library');
  });
});

describe('Sidebar Assistant link (fix list 22)', () => {
  test('opens the saved chats page', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: 'Assistant' })).toHaveAttribute('href', '/assistant');
  });

  test('is the current page on a saved chat', () => {
    renderSidebar(false, '/assistant/c/12');
    expect(screen.getByRole('link', { name: 'Assistant' })).toHaveAttribute('aria-current', 'page');
  });

  test('keeps an accessible name when the sidebar is collapsed', () => {
    renderSidebar(true);
    expect(screen.getByRole('link', { name: 'Assistant' })).toHaveAttribute('href', '/assistant');
  });
});

describe('Sidebar brand footer', () => {
  test('links "Forge" to the About tab, with no maker line (AC-63)', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: 'Forge' })).toHaveAttribute(
      'href',
      '/settings?tab=about',
    );
  });

  test('is hidden when the sidebar is collapsed', () => {
    renderSidebar(true);
    expect(screen.queryByRole('link', { name: 'Forge' })).toBeNull();
  });
});

describe('fix item 57: admin pages left the menu', () => {
  test('no Admin block: Invites, Users and Config are reached from Settings', () => {
    renderSidebar();
    expect(screen.queryByText('Admin')).toBeNull();
    for (const name of ['Invites', 'Users', 'Config']) {
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
  });
});

describe('fix item 59: menu folders', () => {
  test('default folders Today, Media, Tools, each with its pages in order', async () => {
    renderSidebar();
    await waitFor(() => expect(prefs.navMenu).toHaveBeenCalled());
    const groups = screen.getAllByRole('list').filter((l) => l.getAttribute('aria-labelledby'));
    const names = groups.map((g) => within(g).getAllByRole('link').map((a) => a.textContent));
    expect(screen.getByRole('button', { name: 'Today' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Media' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tools' })).toBeTruthy();
    expect(names).toEqual([
      ['Dashboard', 'Notes', 'Calendar', 'Assistant'],
      ['Files', 'Photos', 'Music', 'Library'],
      ['Projects', 'Calculator', 'Chat', 'Activity'],
    ]);
  });

  test("the user's saved menu replaces the default", async () => {
    prefs.navMenu.mockResolvedValue({
      menu: { folders: [{ id: 'mine', name: 'Mine', items: ['/music', '/', '/notes', '/calendar', '/assistant', '/files', '/photos', '/library', '/projects', '/calculator', '/chat', '/activity'] }] },
      saved: true,
    });
    renderSidebar();
    expect(await screen.findByRole('button', { name: 'Mine' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
    const first = within(screen.getByRole('list', { name: 'Mine' })).getAllByRole('link')[0];
    expect(first.textContent).toBe('Music');
  });

  test('a folder folds and unfolds, and remembers it on this device', async () => {
    renderSidebar(false, '/notes');
    const media = screen.getByRole('button', { name: 'Media' });
    expect(media.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(media);
    expect(media.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Photos' })).toBeNull();
    expect(JSON.parse(localStorage.getItem('nav_folders_folded')!)).toEqual(['media']);
    fireEvent.click(media);
    expect(screen.getByRole('link', { name: 'Photos' })).toBeTruthy();
  });

  test('a folded folder still shows the page you are on', () => {
    localStorage.setItem('nav_folders_folded', JSON.stringify(['media']));
    renderSidebar(false, '/photos');
    expect(screen.getByRole('link', { name: 'Photos' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('link', { name: 'Music' })).toBeNull();
  });

  test('"Edit menu" opens Settings > Menu', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: 'Edit menu' })).toHaveAttribute('href', '/settings?tab=menu');
  });

  test('collapsed: every page as an icon, no folder names', () => {
    renderSidebar(true);
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
    expect(screen.getAllByRole('link').filter((a) => a.getAttribute('href') !== '/settings')).toHaveLength(12);
  });

  test('an empty folder is not shown in the menu', async () => {
    prefs.navMenu.mockResolvedValue({
      menu: { folders: [...defaultNavMenu().folders, { id: 'later', name: 'Later', items: [] }] },
      saved: true,
    });
    renderSidebar();
    await waitFor(() => expect(prefs.navMenu).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Tools' });
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull();
  });

  test('a failed load keeps the default menu', async () => {
    prefs.navMenu.mockRejectedValue(new Error('down'));
    renderSidebar();
    await waitFor(() => expect(prefs.navMenu).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Today' })).toBeTruthy();
  });
});
