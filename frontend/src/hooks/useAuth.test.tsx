import { act, renderHook } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import type { ReactNode } from 'react';
import { useAuth } from './useAuth.ts';
import { AuthContext } from '@forge/sdk-react';
import type { AuthContextValue } from '@forge/sdk-react';
import type { User } from '@forge/sdk';

function makeValue(user: User | null, overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    user,
    isLoading: false,
    isAuthenticated: user !== null,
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

function wrapper(value: AuthContextValue) {
  return ({ children }: { children: ReactNode }) => (
    <AuthContext value={value}>{children}</AuthContext>
  );
}

describe('useAuth', () => {
  test('throws outside an AuthProvider', () => {
    expect(() => renderHook(() => useAuth())).toThrow(
      /must be used within an AuthProvider/,
    );
  });

  test('isAuthenticated is false when user is null', () => {
    const { result } = renderHook(() => useAuth(), {
      wrapper: wrapper(makeValue(null)),
    });
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.user).toBeNull();
  });

  test('isAuthenticated is true when user is set', () => {
    const user: User = {
      id: 1,
      username: 'alice',
      email: 'alice@example.com',
      displayName: null,
      bio: null,
      avatarPath: null,
      role: 'member',
      themePref: 'system',
      storageUsedBytes: 0,
      storageQuotaBytes: 0,
      createdAt: '2026-01-01T00:00:00Z',
      lastActive: null,
      invitedBy: null,
    };

    const { result } = renderHook(() => useAuth(), {
      wrapper: wrapper(makeValue(user)),
    });
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.user?.username).toBe('alice');
  });

  test('exposes the mutator functions from context', async () => {
    let loginCalled = false;
    const { result } = renderHook(() => useAuth(), {
      wrapper: wrapper(
        makeValue(null, {
          login: async () => {
            loginCalled = true;
            return 'signedIn';
          },
        }),
      ),
    });
    await act(async () => {
      await result.current.login('alice', 'pw');
    });
    expect(loginCalled).toBe(true);
  });
});
