import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { NavMenu } from '@forge/sdk';

const prefs = vi.hoisted(() => ({ navMenu: vi.fn(), saveNavMenu: vi.fn() }));
vi.mock('@forge/sdk', async (orig) => {
  const real = await orig<typeof import('@forge/sdk')>();
  return { ...real, uiPrefsApi: { ...real.uiPrefsApi, ...prefs } };
});
vi.mock('../../hooks/useAuth.ts', () => ({ useAuth: () => ({ user: { id: 1, role: 'member' } }) }));

import { defaultNavMenu, normalizeNavMenu } from '@forge/sdk';
import { MenuTab } from './MenuTab.tsx';
import { resetNavMenuStore } from '../layout/navMenuStore.ts';

const lastSaved = (): NavMenu => prefs.saveNavMenu.mock.calls.at(-1)![0] as NavMenu;
const folder = (id: string) => screen.getByTestId(`menu-folder-${id}`);
const labels = (id: string) =>
  within(folder(id)).queryAllByRole('listitem').map((li) => li.textContent?.trim()).filter((t) => t && !t.startsWith('Empty'));

async function renderTab() {
  render(<MenuTab />);
  await waitFor(() => expect(prefs.navMenu).toHaveBeenCalled());
  await screen.findByTestId('menu-folder-today');
}

beforeEach(() => {
  resetNavMenuStore();
  prefs.navMenu.mockReset().mockResolvedValue({ menu: defaultNavMenu(), saved: false });
  prefs.saveNavMenu.mockReset().mockImplementation(async (m: NavMenu) => normalizeNavMenu(m));
});

describe('fix item 59: Settings > Menu', () => {
  test('shows each folder with its pages', async () => {
    await renderTab();
    expect(labels('today')).toEqual(['Dashboard', 'Notes', 'Calendar', 'Assistant']);
    expect(labels('media')).toEqual(['Files', 'Photos', 'Music', 'Library']);
    expect(labels('tools')).toEqual(['Projects', 'Calculator', 'Chat', 'Activity']);
  });

  test('make a folder, then move a page into it; each change saves', async () => {
    await renderTab();
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: 'Fun' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    await screen.findByTestId('menu-folder-fun');
    expect(lastSaved().folders.at(-1)).toEqual({ id: 'fun', name: 'Fun', items: [] });

    fireEvent.click(within(folder('media')).getByRole('button', { name: 'Move Music' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Fun' }));
    await waitFor(() => expect(labels('fun')).toEqual(['Music']));
    expect(lastSaved().folders.find((f) => f.id === 'media')!.items).not.toContain('/music');
  });

  test('reorder a page within its folder', async () => {
    await renderTab();
    fireEvent.click(within(folder('today')).getByRole('button', { name: 'Move Notes' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => expect(labels('today')).toEqual(['Notes', 'Dashboard', 'Calendar', 'Assistant']));
  });

  test('rename a folder (Enter saves, Escape cancels)', async () => {
    await renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Tools' }));
    const box = screen.getByLabelText('Folder name');
    fireEvent.change(box, { target: { value: 'Workshop' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(within(folder('tools')).getByRole('heading').textContent).toBe('Workshop'));

    fireEvent.click(screen.getByRole('button', { name: 'Rename Workshop' }));
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'Nope' } });
    fireEvent.keyDown(screen.getByLabelText('Folder name'), { key: 'Escape' });
    expect(within(folder('tools')).getByRole('heading').textContent).toBe('Workshop');
  });

  test('delete a folder: its pages move to the folder above; the last one stays', async () => {
    await renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Media' }));
    await waitFor(() => expect(screen.queryByTestId('menu-folder-media')).toBeNull());
    expect(labels('today').slice(-4)).toEqual(['Files', 'Photos', 'Music', 'Library']);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tools' }));
    await waitFor(() => expect(screen.queryByTestId('menu-folder-tools')).toBeNull());
    expect(screen.getByRole('button', { name: 'Delete Today' })).toBeDisabled();
  });

  test('move a folder up', async () => {
    await renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'Move Tools up' }));
    await waitFor(() => expect(lastSaved().folders.map((f) => f.id)).toEqual(['today', 'tools', 'media']));
  });

  test('Reset to default saves Today, Media, Tools', async () => {
    prefs.navMenu.mockResolvedValue({
      menu: normalizeNavMenu({ folders: [{ id: 'all', name: 'All', items: [] }] }),
      saved: true,
    });
    render(<MenuTab />);
    await screen.findByTestId('menu-folder-all');
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await screen.findByTestId('menu-folder-today');
    expect(lastSaved()).toEqual(defaultNavMenu());
  });

  test('a refused save puts the last saved menu back and says so', async () => {
    prefs.saveNavMenu.mockRejectedValue(new Error('Server said no'));
    await renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Media' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server said no');
    expect(screen.getByTestId('menu-folder-media')).toBeTruthy();
  });
});
