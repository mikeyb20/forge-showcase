import { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import { resetCoverShades } from './useCoverShades.ts';
import type { ReactNode } from 'react';
import type { User, ApiClient } from '@forge/sdk';
import type { AuthResponse } from '@forge/sdk';
import {
  authApi,
  getApiClient,
  isTransientError,
  isTwoStepChallenge,
  usersApi,
} from '@forge/sdk';

export interface SignupRequest {
  username: string;
  email: string;
  password: string;
  inviteCode: string;
}

interface AuthState {
  user: User | null;
  isLoading: boolean;
}

export interface AuthContextValue extends AuthState {
  isAuthenticated: boolean;
  /**
   * True while a stored session could not be checked because the server is
   * unreachable. isLoading stays true and the check retries with backoff;
   * the user is not signed out.
   */
  connectionError: boolean;
  /** Retry the stored-session check now (while connectionError). */
  retrySession: () => void;
  /**
   * 'signedIn', or 'twoStep' when the password was right and the account has
   * two-step login on: then twoStepPending is true and completeTwoStep(code)
   * finishes the sign-in (cancelTwoStep goes back to the password).
   */
  login: (usernameOrEmail: string, password: string) => Promise<LoginOutcome>;
  twoStepPending: boolean;
  /** Authenticator or recovery code. Throws ApiError 401 on a wrong code or expired ticket. */
  completeTwoStep: (code: string) => Promise<void>;
  cancelTwoStep: () => void;
  signup: (data: SignupRequest) => Promise<void>;
  logout: () => Promise<void>;
  updateUser: (partial: Partial<User>) => void;
}

export type LoginOutcome = 'signedIn' | 'twoStep';

export interface AuthProviderProps {
  children: ReactNode;
  client?: ApiClient;
}

// Backoff between stored-session checks while the server is unreachable.
const RESTORE_RETRY_MS = [2_000, 4_000, 8_000, 15_000, 30_000];

// eslint-disable-next-line react-refresh/only-export-components
export const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children, client: clientProp }: AuthProviderProps) {
  const [state, setState] = useState<AuthState>({ user: null, isLoading: true });
  const [connectionError, setConnectionError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [twoStepToken, setTwoStepToken] = useState<string | null>(null);
  const isAuthenticated = state.user !== null;

  const doLogout = useCallback(() => {
    const client = clientProp ?? getApiClient();
    client.clearAccessToken();
    setState({ user: null, isLoading: false });
  }, [clientProp]);

  useEffect(() => {
    const client = clientProp ?? getApiClient();
    client.setOnAuthFailure(doLogout);
  }, [clientProp, doLogout]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const client = clientProp ?? getApiClient();

    const signedOut = () => {
      client.clearAccessToken();
      setConnectionError(false);
      setState({ user: null, isLoading: false });
    };

    async function restoreSession(attempt: number) {
      try {
        const outcome = await client.refreshSession();
        if (cancelled) return;
        if (outcome === 'rejected') {
          signedOut();
          return;
        }
        if (outcome === 'ok') {
          const user = await usersApi.getMe();
          if (cancelled) return;
          setConnectionError(false);
          setState({ user, isLoading: false });
          return;
        }
      } catch (e) {
        if (cancelled) return;
        if (!isTransientError(e)) {
          signedOut();
          return;
        }
      }
      // Unreachable (offline, timeout, 5xx): keep the stored session and retry.
      setConnectionError(true);
      const delay = RESTORE_RETRY_MS[Math.min(attempt, RESTORE_RETRY_MS.length - 1)];
      timer = setTimeout(() => void restoreSession(attempt + 1), delay);
    }

    void restoreSession(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clientProp, retryNonce]);

  const retrySession = useCallback(() => {
    if (state.isLoading) setRetryNonce((n) => n + 1);
  }, [state.isLoading]);

  const acceptTokens = useCallback(
    (result: AuthResponse) => {
      const client = clientProp ?? getApiClient();
      client.setAccessToken(result.accessToken, undefined, result.mediaToken ?? null);
      if (result.refreshToken !== undefined) {
        client.setRefreshToken(result.refreshToken);
      }
      setTwoStepToken(null);
      setState({ user: result.user, isLoading: false });
    },
    [clientProp],
  );

  const login = useCallback(
    async (usernameOrEmail: string, password: string): Promise<LoginOutcome> => {
      const result = await authApi.login({ usernameOrEmail, password });
      if (isTwoStepChallenge(result)) {
        setTwoStepToken(result.twoStepToken);
        return 'twoStep';
      }
      acceptTokens(result);
      return 'signedIn';
    },
    [acceptTokens],
  );

  const completeTwoStep = useCallback(
    async (code: string) => {
      if (twoStepToken === null) throw new Error('No two-step sign-in in progress');
      const result = await authApi.loginTwoStep(twoStepToken, code.trim());
      acceptTokens(result);
    },
    [twoStepToken, acceptTokens],
  );

  const cancelTwoStep = useCallback(() => setTwoStepToken(null), []);

  const signup = useCallback(
    async (data: SignupRequest) => {
      const client = clientProp ?? getApiClient();
      const result = await authApi.signup(data);
      client.setAccessToken(result.accessToken, undefined, result.mediaToken ?? null);
      if (result.refreshToken !== undefined) {
        client.setRefreshToken(result.refreshToken);
      }
      setState({ user: result.user, isLoading: false });
    },
    [clientProp],
  );

  // Saved cover shades belong to one user: forget them when the signed-in user changes.
  const userId = state.user?.id ?? null;
  useEffect(() => {
    resetCoverShades();
  }, [userId]);

  const logout = useCallback(async () => {
    await authApi.logout();
    doLogout();
  }, [doLogout]);

  const updateUser = useCallback((partial: Partial<User>) => {
    setState((prev) => {
      if (!prev.user) return prev;
      return { ...prev, user: { ...prev.user, ...partial } };
    });
  }, []);

  const value: AuthContextValue = useMemo(
    () => ({
      ...state,
      isAuthenticated,
      connectionError,
      retrySession,
      login,
      twoStepPending: twoStepToken !== null,
      completeTwoStep,
      cancelTwoStep,
      signup,
      logout,
      updateUser,
    }),
    [
      state,
      isAuthenticated,
      connectionError,
      retrySession,
      login,
      twoStepToken,
      completeTwoStep,
      cancelTwoStep,
      signup,
      logout,
      updateUser,
    ],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}
