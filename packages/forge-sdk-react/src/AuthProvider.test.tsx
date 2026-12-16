import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { User } from '@forge/sdk';

const mocks = vi.hoisted(() => ({
  client: {
    refreshSession: vi.fn<() => Promise<'ok' | 'rejected' | 'unreachable'>>(),
    setAccessToken: vi.fn<(token: string, expiresAtMs?: number, mediaToken?: string | null) => void>(),
    setRefreshToken: vi.fn<(token: string) => void>(),
    clearAccessToken: vi.fn<() => void>(),
    setOnAuthFailure: vi.fn<(cb: () => void) => void>(),
    getAccessToken: vi.fn<() => string | null>(() => null),
  },
  authApi: {
    login: vi.fn(),
    loginTwoStep: vi.fn(),
    signup: vi.fn(),
    logout: vi.fn(),
  },
  usersApi: {
    getMe: vi.fn(),
  },
}));

vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return {
    ...actual,
    authApi: mocks.authApi,
    usersApi: mocks.usersApi,
    getApiClient: () => mocks.client,
  };
});

// Must import after mocks are installed.
const { AuthProvider } = await import('./AuthProvider.tsx');
const { useAuth } = await import('./useAuth.ts');

const sampleUser: User = {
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

const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.client.refreshSession.mockReset();
  mocks.client.setAccessToken.mockReset();
  mocks.client.setRefreshToken.mockReset();
  mocks.client.clearAccessToken.mockReset();
  mocks.client.setOnAuthFailure.mockReset();
  mocks.authApi.login.mockReset();
  mocks.authApi.signup.mockReset();
  mocks.authApi.logout.mockReset();
  mocks.usersApi.getMe.mockReset();
});

describe('AuthProvider mount', () => {
  test('valid refresh: populates user, isAuthenticated true', async () => {
    mocks.client.refreshSession.mockResolvedValue('ok');
    mocks.usersApi.getMe.mockResolvedValue(sampleUser);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.user?.username).toBe('alice');
    expect(result.current.isAuthenticated).toBe(true);
  });

  test('invalid refresh: user null, clearAccessToken called', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.user).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
    expect(mocks.client.clearAccessToken).toHaveBeenCalled();
  });
});

describe('AuthProvider offline start', () => {
  test('server unreachable: stays loading, keeps the session, retries, then signs in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.client.refreshSession.mockResolvedValueOnce('unreachable');
      mocks.client.refreshSession.mockResolvedValueOnce('ok');
      mocks.usersApi.getMe.mockResolvedValue(sampleUser);

      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.connectionError).toBe(true));
      expect(result.current.isLoading).toBe(true);
      expect(result.current.isAuthenticated).toBe(false);
      expect(mocks.client.clearAccessToken).not.toHaveBeenCalled();

      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
      expect(result.current.connectionError).toBe(false);
      expect(result.current.isLoading).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test('getMe failing offline also retries instead of signing out', async () => {
    mocks.client.refreshSession.mockResolvedValue('ok');
    mocks.usersApi.getMe.mockRejectedValueOnce(new TypeError('Network request failed'));
    mocks.usersApi.getMe.mockResolvedValueOnce(sampleUser);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.connectionError).toBe(true));
    act(() => result.current.retrySession());
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
    expect(mocks.client.clearAccessToken).not.toHaveBeenCalled();
  });

  test('a refused session after reconnecting goes to signed out', async () => {
    mocks.client.refreshSession.mockResolvedValueOnce('unreachable');
    mocks.client.refreshSession.mockResolvedValueOnce('rejected');

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.connectionError).toBe(true));
    act(() => result.current.retrySession());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(result.current.connectionError).toBe(false);
  });
});

describe('AuthProvider two-step login', () => {
  test('a two-step challenge holds the sign-in until the code is sent', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');
    mocks.authApi.login.mockResolvedValue({
      twoStepRequired: true,
      twoStepToken: 'ticket-1',
      expiresIn: 300,
    });
    mocks.authApi.loginTwoStep.mockResolvedValue({ accessToken: 'at2', mediaToken: 'mt2', user: sampleUser });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let outcome = '';
    await act(async () => {
      outcome = await result.current.login('alice', 'pw');
    });
    expect(outcome).toBe('twoStep');
    expect(result.current.twoStepPending).toBe(true);
    expect(result.current.isAuthenticated).toBe(false);
    expect(mocks.client.setAccessToken).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.completeTwoStep(' 123456 ');
    });
    expect(mocks.authApi.loginTwoStep).toHaveBeenCalledWith('ticket-1', '123456');
    expect(mocks.client.setAccessToken).toHaveBeenCalledWith('at2', undefined, 'mt2');
    expect(result.current.twoStepPending).toBe(false);
    expect(result.current.user?.username).toBe('alice');
  });

  test('a wrong code keeps the challenge; cancel drops it', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');
    mocks.authApi.login.mockResolvedValue({
      twoStepRequired: true,
      twoStepToken: 'ticket-2',
      expiresIn: 300,
    });
    mocks.authApi.loginTwoStep.mockRejectedValue(new Error('Invalid code'));

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.login('alice', 'pw');
    });
    await act(async () => {
      await expect(result.current.completeTwoStep('000000')).rejects.toThrow('Invalid code');
    });
    expect(result.current.twoStepPending).toBe(true);
    act(() => result.current.cancelTwoStep());
    expect(result.current.twoStepPending).toBe(false);
    expect(result.current.isAuthenticated).toBe(false);
  });
});

describe('AuthProvider actions', () => {
  test('login success sets user and access token', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');
    mocks.authApi.login.mockResolvedValue({ accessToken: 'at', user: sampleUser });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.login('alice', 'pw');
    });

    expect(mocks.authApi.login).toHaveBeenCalledWith({ usernameOrEmail: 'alice', password: 'pw' });
    expect(mocks.client.setAccessToken).toHaveBeenCalledWith('at', undefined, null);
    expect(result.current.user?.username).toBe('alice');
  });

  test('login persists refresh token when present', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');
    mocks.authApi.login.mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt-mobile',
      user: sampleUser,
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.login('alice', 'pw');
    });

    expect(mocks.client.setAccessToken).toHaveBeenCalledWith('at', undefined, null);
    expect(mocks.client.setRefreshToken).toHaveBeenCalledWith('rt-mobile');
  });

  test('login skips refresh-token persist when absent (web cookie path)', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');
    mocks.authApi.login.mockResolvedValue({ accessToken: 'at', user: sampleUser });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.login('alice', 'pw');
    });

    expect(mocks.client.setAccessToken).toHaveBeenCalledWith('at', undefined, null);
    expect(mocks.client.setRefreshToken).not.toHaveBeenCalled();
  });

  test('signup persists refresh token when present', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');
    mocks.authApi.signup.mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt-mobile',
      user: sampleUser,
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.signup({
        username: 'alice',
        email: 'alice@example.com',
        password: 'pw',
        inviteCode: 'INVITE123',
      });
    });

    expect(mocks.client.setAccessToken).toHaveBeenCalledWith('at', undefined, null);
    expect(mocks.client.setRefreshToken).toHaveBeenCalledWith('rt-mobile');
  });

  test('login error bubbles; user stays null', async () => {
    mocks.client.refreshSession.mockResolvedValue('rejected');
    const err = new Error('bad creds');
    mocks.authApi.login.mockRejectedValue(err);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await expect(
      act(async () => {
        await result.current.login('alice', 'wrong');
      }),
    ).rejects.toThrow('bad creds');
    expect(result.current.user).toBeNull();
  });

  test('logout calls authApi.logout then clears token', async () => {
    mocks.client.refreshSession.mockResolvedValue('ok');
    mocks.usersApi.getMe.mockResolvedValue(sampleUser);
    mocks.authApi.logout.mockResolvedValue(undefined);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).not.toBeNull());

    await act(async () => {
      await result.current.logout();
    });

    expect(mocks.authApi.logout).toHaveBeenCalled();
    expect(mocks.client.clearAccessToken).toHaveBeenCalled();
    expect(result.current.user).toBeNull();
  });

  test('onAuthFailure callback wipes user', async () => {
    mocks.client.refreshSession.mockResolvedValue('ok');
    mocks.usersApi.getMe.mockResolvedValue(sampleUser);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).not.toBeNull());

    // Fetch the registered callback and invoke it.
    const cb = mocks.client.setOnAuthFailure.mock.calls.at(-1)?.[0];
    expect(cb).toBeDefined();
    act(() => {
      cb!();
    });

    expect(result.current.user).toBeNull();
    expect(mocks.client.clearAccessToken).toHaveBeenCalled();
  });

  test('updateUser merges partial fields', async () => {
    mocks.client.refreshSession.mockResolvedValue('ok');
    mocks.usersApi.getMe.mockResolvedValue(sampleUser);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).not.toBeNull());

    act(() => {
      result.current.updateUser({ displayName: 'Alice A.' });
    });

    expect(result.current.user?.displayName).toBe('Alice A.');
    expect(result.current.user?.username).toBe('alice');
  });
});

describe('useAuth hook guards', () => {
  test('throws outside AuthProvider', () => {
    expect(() => renderHook(() => useAuth())).toThrow(/must be used within an AuthProvider/);
  });
});
