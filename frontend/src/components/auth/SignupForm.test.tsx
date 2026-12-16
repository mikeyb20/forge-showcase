import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import { AuthContext } from '@forge/sdk-react';
import type { AuthContextValue } from '@forge/sdk-react';
import { errorFromStatus } from '@forge/sdk';
import { SignupForm } from './SignupForm.tsx';

function renderWithSignupError(status: number, message: string) {
  const value: AuthContextValue = {
    user: null,
    isLoading: false,
    isAuthenticated: false,
    connectionError: false,
    retrySession: () => {},
    login: async () => 'signedIn',
    twoStepPending: false,
    completeTwoStep: async () => {},
    cancelTwoStep: () => {},
    signup: vi.fn(async () => {
      throw errorFromStatus(status, message);
    }),
    logout: async () => {},
    updateUser: () => {},
  };
  const utils = render(
    <MemoryRouter>
      <AuthContext value={value}>
        <SignupForm />
      </AuthContext>
    </MemoryRouter>,
  );
  fireEvent.submit(utils.container.querySelector('form')!);
  return utils;
}

describe('SignupForm server errors', () => {
  test('409 "Username already taken" marks the username field', async () => {
    renderWithSignupError(409, 'Username already taken');
    await waitFor(() => expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText('Username already taken')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('409 "Email already registered" marks the email field', async () => {
    renderWithSignupError(409, 'Email already registered');
    await waitFor(() => expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText('Email already registered')).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).not.toHaveAttribute('aria-invalid');
  });

  test('400 invite error still marks the invite code field', async () => {
    renderWithSignupError(400, 'Invalid or expired invite code');
    await waitFor(() => expect(screen.getByLabelText('Invite code')).toHaveAttribute('aria-invalid', 'true'));
  });

  test('500 database failure shows a general error, not a field error', async () => {
    renderWithSignupError(500, 'Database error');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Database error');
    for (const label of ['Username', 'Email', 'Password', 'Invite code']) {
      expect(screen.getByLabelText(label)).not.toHaveAttribute('aria-invalid');
    }
  });
});
