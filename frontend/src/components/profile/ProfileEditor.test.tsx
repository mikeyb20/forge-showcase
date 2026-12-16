import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AuthContext } from '@forge/sdk-react';
import type { AuthContextValue } from '@forge/sdk-react';
import type { User } from '@forge/sdk';

const { updateMe } = vi.hoisted(() => ({ updateMe: vi.fn() }));
vi.mock('@forge/sdk', async (orig) => {
  const real = await orig<typeof import('@forge/sdk')>();
  return { ...real, usersApi: { ...real.usersApi, updateMe } };
});

import { ProfileEditor } from './ProfileEditor.tsx';

const user = {
  id: 1,
  username: 'mia',
  email: 'mia@example.com',
  displayName: 'Mia',
  bio: null,
  role: 'member',
} as unknown as User;

function renderEditor() {
  const value: AuthContextValue = {
    user,
    isLoading: false,
    isAuthenticated: true,
    connectionError: false,
    retrySession: () => {},
    login: async () => 'signedIn',
    twoStepPending: false,
    completeTwoStep: async () => {},
    cancelTwoStep: () => {},
    signup: async () => {},
    logout: async () => {},
    updateUser: () => {},
  };
  return render(
    <AuthContext value={value}>
      <ProfileEditor />
    </AuthContext>,
  );
}

afterEach(() => updateMe.mockReset());

describe('ProfileEditor email change (audit A-17)', () => {
  test('asks for the current password only when the email changes, and sends it', async () => {
    updateMe.mockResolvedValue(user);
    renderEditor();
    expect(screen.queryByLabelText(/Current password/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.com' } });
    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: 'my-old-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(updateMe).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'new@example.com', currentPassword: 'my-old-password' }),
      ),
    );
  });

  test('saving without an email change sends no password', async () => {
    updateMe.mockResolvedValue(user);
    renderEditor();
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Mia B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMe).toHaveBeenCalled());
    expect(updateMe.mock.calls[0][0].currentPassword).toBeUndefined();
  });
});
