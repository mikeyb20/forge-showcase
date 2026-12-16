import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '@forge/sdk';

const { listUsers, updateUser, deleteUser } = vi.hoisted(() => ({
  listUsers: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
}));
vi.mock('@forge/sdk', async (orig) => {
  const real = await orig<typeof import('@forge/sdk')>();
  return { ...real, usersApi: { ...real.usersApi, listUsers, updateUser, deleteUser } };
});
vi.mock('../hooks/useAuth.ts', () => ({ useAuth: () => ({ user: { id: 1 } }) }));

import { UsersSection } from '../components/settings/admin/UsersSection.tsx';

function user(id: number, extra: Partial<User> = {}): User {
  return {
    id,
    username: `user${id}`,
    email: `user${id}@example.test`,
    displayName: `User ${id}`,
    bio: null,
    avatarPath: null,
    role: 'member',
    themePref: 'system',
    storageUsedBytes: 512 * 1024 * 1024,
    storageQuotaBytes: 2 * 1024 * 1024 * 1024,
    createdAt: '2026-11-01T12:00:00Z',
    lastActive: '2026-12-07T12:00:00Z',
    invitedBy: null,
    ...extra,
  };
}

beforeEach(() => {
  listUsers.mockReset();
  updateUser.mockReset();
  deleteUser.mockReset();
});

function renderPage() {
  return render(<MemoryRouter><UsersSection /></MemoryRouter>);
}

describe('admin users table (F-29)', () => {
  test('AC-128: the table has the user, email, role, joined, last active, storage and actions columns', async () => {
    listUsers.mockResolvedValue({ items: [user(1, { role: 'admin' }), user(2)], has_more: false });
    renderPage();
    const table = await screen.findByRole('table');
    const headers = within(table).getAllByRole('columnheader').map(h => h.textContent);
    expect(headers).toEqual(['User', 'Email', 'Role', 'Joined', 'Last active', 'Storage', 'Actions']);
    const row = within(table).getAllByRole('row')[2]!;
    expect(within(row).getByText('User 2')).toBeInTheDocument();
    expect(within(row).getByText('@user2')).toBeInTheDocument();
    expect(within(row).getByText('user2@example.test')).toBeInTheDocument();
    expect(within(row).getByRole('img', { name: 'Storage 512.0 MB of 2.0 GB' })).toHaveAttribute('title', '512.0 MB of 2.0 GB');
    expect(row.querySelector('summary')).toHaveAttribute('aria-label', 'Actions for user2');
  });

  test('AC-128: role change and delete still work from the actions menu, delete keeps its confirm', async () => {
    listUsers.mockResolvedValue({ items: [user(1, { role: 'admin' }), user(2)], has_more: false });
    updateUser.mockResolvedValue(user(2, { role: 'admin' }));
    deleteUser.mockResolvedValue(undefined);
    renderPage();
    const table = await screen.findByRole('table');
    const row = within(table).getAllByRole('row')[2]!;
    fireEvent.click(within(row).getByRole('button', { name: 'Make admin' }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith(2, { role: 'admin' }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    expect(deleteUser).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteUser).toHaveBeenCalledWith(2));
    expect(confirm).toHaveBeenCalledTimes(2);
    // Own row: no role change or delete.
    const own = within(table).getAllByRole('row')[1]!;
    expect(within(own).getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  test('AC-129: the search box filters through the API search, and paging keeps the search', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listUsers.mockResolvedValue({ items: [user(1), user(2)], has_more: false });
    renderPage();
    await screen.findByRole('table');
    listUsers.mockResolvedValue({
      items: [user(2)],
      has_more: true,
      next_cursor: { created_at: '2026-11-01T12:00:00Z', id: 2 },
    });
    fireEvent.change(screen.getByLabelText('Search users'), { target: { value: 'ali' } });
    await act(async () => { vi.advanceTimersByTime(350); });
    await waitFor(() => expect(listUsers).toHaveBeenLastCalledWith(undefined, 'ali'));
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() =>
      expect(listUsers).toHaveBeenLastCalledWith({ cursor_created_at: '2026-11-01T12:00:00Z', cursor_id: 2 }, 'ali'),
    );
    vi.useRealTimers();
  });

  test('AC-130: narrow widths get a stacked card per user with the same facts', async () => {
    listUsers.mockResolvedValue({ items: [user(2)], has_more: false });
    renderPage();
    const list = await screen.findByRole('list', { name: 'Users' });
    expect(list.className).toContain('lg:hidden');
    expect(screen.getByRole('table').parentElement!.className).toContain('hidden lg:block');
    const card = within(list).getByRole('listitem');
    for (const fact of ['User 2', '@user2', 'user2@example.test', 'member', 'Joined', 'Last active', 'Storage']) {
      expect(within(card).getAllByText(fact).length).toBeGreaterThan(0);
    }
  });
});
