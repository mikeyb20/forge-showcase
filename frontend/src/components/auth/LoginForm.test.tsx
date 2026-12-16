import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import { AuthContext } from '@forge/sdk-react';
import type { AuthContextValue } from '@forge/sdk-react';
import { errorFromStatus } from '@forge/sdk';
import { LoginForm } from './LoginForm.tsx';

function makeValue(overrides: Partial<AuthContextValue>): AuthContextValue {
  return {
    user: null,
    isLoading: false,
    isAuthenticated: false,
    connectionError: false,
    retrySession: () => {},
    login: async () => 'signedIn',
    twoStepPending: false,
    completeTwoStep: async () => {},
    cancelTwoStep: () => {},
    signup: async () => {},
    logout: async () => {},
    updateUser: () => {},
    ...overrides,
  };
}

function renderForm(value: AuthContextValue) {
  return render(
    <MemoryRouter>
      <AuthContext value={value}>
        <LoginForm />
      </AuthContext>
    </MemoryRouter>,
  );
}

describe('LoginForm two-step (public-Forge L3)', () => {
  test('with a pending two-step sign-in it asks for the code and sends it', async () => {
    const completeTwoStep = vi.fn(async () => {});
    renderForm(makeValue({ twoStepPending: true, completeTwoStep }));
    expect(screen.queryByLabelText('Password')).toBeNull();
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '123456' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Two-step code' }));
    await waitFor(() => expect(completeTwoStep).toHaveBeenCalledWith('123456'));
  });

  test('a wrong code shows a message and clears the field', async () => {
    const completeTwoStep = vi.fn(async () => {
      throw errorFromStatus(401, 'Invalid code');
    });
    renderForm(makeValue({ twoStepPending: true, completeTwoStep }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '000000' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Two-step code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That code did not work');
    expect(screen.getByLabelText('Code')).toHaveValue('');
  });

  test('"Back to password" cancels the pending sign-in', () => {
    const cancelTwoStep = vi.fn();
    renderForm(makeValue({ twoStepPending: true, cancelTwoStep }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to password' }));
    expect(cancelTwoStep).toHaveBeenCalled();
  });

  test('a locked account (429) says to try later', async () => {
    const login = vi.fn(async () => {
      throw errorFromStatus(429, 'Too many failed sign-in attempts. Try again later.');
    });
    const { container } = renderForm(makeValue({ login }));
    fireEvent.submit(container.querySelector('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
  });
});
