import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Folder } from '@forge/sdk';
import { resetCoverShades } from '@forge/sdk-react';

vi.mock('../../hooks/usePlayer.ts', () => ({
  usePlayer: () => ({ playFiles: vi.fn(), insertNext: vi.fn(), appendToQueue: vi.fn() }),
}));

const auth = vi.hoisted(() => ({ role: 'member' as string }));
vi.mock('../../hooks/useAuth.ts', () => ({ useAuth: () => ({ user: { id: 1, role: auth.role } }) }));

const api = vi.hoisted(() => ({
  listRootFolders: vi.fn(), list: vi.fn(), getFolder: vi.fn(), getStats: vi.fn(), shades: vi.fn(),
  setGuestShareable: vi.fn(), setFolderGuestShareable: vi.fn(),
}));
vi.mock('@forge/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@forge/sdk')>();
  return {
    ...actual,
    filesApi: {
      ...actual.filesApi, listRootFolders: api.listRootFolders, list: api.list, getFolder: api.getFolder,
      setGuestShareable: api.setGuestShareable, setFolderGuestShareable: api.setFolderGuestShareable,
    },
    dashboardApi: { getStats: api.getStats },
    coversApi: { shades: api.shades, setShade: vi.fn() },
    imagesApi: { ...actual.imagesApi, thumbnailUrl: () => '' },
  };
});

const { FileBrowser } = await import('./FileBrowser.tsx');
const { folderSummary, sortFolders } = await import('./folderView.ts');

function folder(id: number, name: string, over: Partial<Folder> = {}): Folder {
  return { id, owner_id: 1, name, parent_folder_id: null, created_at: `2026-12-0${id}T00:00:00Z`, ...over };
}

function renderRoot() {
  return render(
    <MemoryRouter>
      <FileBrowser folderId={undefined} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.values(api).forEach((f) => f.mockReset());
  auth.role = 'member';
  localStorage.clear();
  resetCoverShades();
  api.shades.mockResolvedValue({});
  api.getStats.mockResolvedValue({ disk_used_bytes: 75, disk_total_bytes: 100 });
  api.list.mockResolvedValue({ files: [], has_more: false });
  api.listRootFolders.mockResolvedValue({
    folders: [folder(1, 'Music', { item_count: 12, size_bytes: 340 * 1024 * 1024 }), folder(2, 'Backups', { item_count: 0, size_bytes: 0 })],
    shared: [],
  });
});

describe('fix 63: Files layout', () => {
  test('folder tiles say "12 items · 340 MB" and use cover tiles; no outer box', async () => {
    const { container } = renderRoot();
    expect(await screen.findByText('12 items · 340.0 MB')).toBeInTheDocument();
    expect(screen.getByText('0 items')).toBeInTheDocument();
    expect(screen.getAllByTestId('folder-tile')).toHaveLength(2);
    expect(screen.getAllByTestId('cover-tile').length).toBeGreaterThanOrEqual(2);
    // The shade fetch runs in a passive effect, which can land after the tiles render.
    await waitFor(() => expect(api.shades).toHaveBeenCalledWith('folder', ['1', '2']));
    // The old page-wide card ("bg-surface-primary border ... rounded-lg overflow-visible") is gone.
    expect(container.querySelector('.overflow-visible')).toBeNull();
  });

  test('the disk bar shows free space from the server stats (admins)', async () => {
    auth.role = 'admin';
    renderRoot();
    const meter = await screen.findByRole('meter', { name: 'Disk space used' });
    expect(meter).toHaveAttribute('aria-valuenow', '75');
    expect(screen.getByText(/free of/)).toBeInTheDocument();
  });

  test('no stats: no disk bar, the page still works', async () => {
    auth.role = 'admin';
    api.getStats.mockRejectedValue(new Error('down'));
    renderRoot();
    await screen.findByText('Music');
    expect(screen.queryByTestId('disk-bar')).toBeNull();
  });

  test('sort menu: name by default, a change refetches files in that order and is remembered', async () => {
    renderRoot();
    await screen.findByText('Music');
    expect(api.list).toHaveBeenLastCalledWith(undefined, undefined, 0, 'name');
    const tiles = () => screen.getAllByTestId('folder-tile').map((t) => t.textContent);
    expect(tiles()[0]).toContain('Backups');
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'size' } });
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(undefined, undefined, 0, 'size'));
    await waitFor(() => expect(tiles()[0]).toContain('Music'));
    expect(localStorage.getItem('forge_files_sort')).toBe('size');
  });

  test('a failed load shows an error state with Try again, never an endless spinner', async () => {
    api.listRootFolders.mockRejectedValue(new Error('Server unreachable'));
    renderRoot();
    expect(await screen.findByText("Couldn't load your files")).toBeInTheDocument();
    expect(screen.getByText('Server unreachable')).toBeInTheDocument();
    api.listRootFolders.mockResolvedValue({ folders: [folder(1, 'Music')], shared: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Music')).toBeInTheDocument();
  });

  test('folder actions live in the ⋯ menu', async () => {
    renderRoot();
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Music' }));
    expect(screen.getByRole('menuitem', { name: /Rename/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Delete/ })).toBeInTheDocument();
  });

  test('sortFolders and folderSummary', () => {
    const a = folder(1, 'beta', { size_bytes: 5 });
    const b = folder(2, 'Alpha', { size_bytes: 50 });
    const c = folder(3, 'gamma');
    expect(sortFolders([a, b, c], 'name').map((f) => f.name)).toEqual(['Alpha', 'beta', 'gamma']);
    expect(sortFolders([a, b, c], 'date').map((f) => f.name)).toEqual(['gamma', 'Alpha', 'beta']);
    expect(sortFolders([a, b, c], 'size').map((f) => f.name)).toEqual(['Alpha', 'beta', 'gamma']);
    expect(folderSummary({ item_count: 1, size_bytes: 0 })).toBe('1 item');
    expect(folderSummary({})).toBe('');
  });
});

describe('L4: sharing music with guests (admins only)', () => {
  const song = {
    id: 9, owner_id: 1, folder_id: null, filename: 'song.mp3', mime_type: 'audio/mpeg',
    size_bytes: 10, parent_version_id: null, created_at: '2026-12-13T00:00:00Z', guest_shareable: false,
  };

  test('members never see the option', async () => {
    api.list.mockResolvedValue({ files: [song], has_more: false });
    renderRoot();
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for song.mp3' }));
    expect(screen.queryByRole('menuitem', { name: /Share with guests/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Music' }));
    expect(screen.queryByRole('menuitem', { name: /its music/ })).toBeNull();
  });

  test('an admin marks a song and a folder', async () => {
    auth.role = 'admin';
    api.list.mockResolvedValue({ files: [song], has_more: false });
    api.setGuestShareable.mockResolvedValue({ ...song, guest_shareable: true });
    api.setFolderGuestShareable.mockResolvedValue({ folder_id: 1, guest_shareable: true, updated: 3 });
    renderRoot();
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for song.mp3' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Share with guests/ }));
    await waitFor(() => expect(api.setGuestShareable).toHaveBeenCalledWith(9, true));
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for song.mp3' }));
    expect(await screen.findByRole('menuitem', { name: /Stop sharing with guests/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Music' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Let guests play its music' }));
    await waitFor(() => expect(api.setFolderGuestShareable).toHaveBeenCalledWith(1, true));
    // T6: says the folder must be shared with them too, never "guests can now play".
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Guests you share this folder with can now play 3 songs and videos in it.',
    );
  });
});

describe('round 3: Files page fixes', () => {
  function renderFolder(id: number) {
    return render(
      <MemoryRouter>
        <FileBrowser folderId={id} />
      </MemoryRouter>,
    );
  }
  function contents(permission: 'view' | 'edit' | 'admin' | undefined) {
    return {
      folder: folder(5, 'Shared'), breadcrumbs: [{ id: 5, name: 'Shared' }], subfolders: [], files: [],
      has_more: false, ...(permission ? { my_permission: permission } : {}),
    };
  }

  test('T5: members never call the admin stats endpoint and see no disk bar', async () => {
    renderRoot();
    await screen.findByText('Music');
    expect(api.getStats).not.toHaveBeenCalled();
    expect(screen.queryByTestId('disk-bar')).toBeNull();
  });

  test('T9: a view-only folder hides Upload and New Folder', async () => {
    api.getFolder.mockResolvedValue(contents('view'));
    renderFolder(5);
    expect(await screen.findByText('You can view this folder but not add to it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New Folder' })).toBeNull();
  });

  test.each(['edit', 'admin', undefined] as const)('T9: %s permission keeps Upload and New Folder', async (perm) => {
    api.getFolder.mockResolvedValue(contents(perm));
    renderFolder(5);
    expect(await screen.findByRole('button', { name: 'Upload' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Folder' })).toBeInTheDocument();
  });
});
