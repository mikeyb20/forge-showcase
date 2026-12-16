import type {
  AuthResponse,
  LoginRequest,
  LoginResponse,
  SignupRequest,
  TwoStepSetup,
  TwoStepStatus,
} from '../types/auth.ts';
import { getApiClient } from '../configure.ts';
import { logger } from '../util/logger.ts';
import { mapRawUser } from './mappers.ts';
import type { RawUser } from './mappers.ts';

interface RawAuthResponse {
  access_token: string;
  media_token?: string;
  refresh_token?: string;
  user: RawUser;
}

interface RawTwoStepChallenge {
  two_step_required: true;
  two_step_token: string;
  expires_in: number;
}

function mapAuthResponse(raw: RawAuthResponse): AuthResponse {
  const result: AuthResponse = {
    accessToken: raw.access_token,
    user: mapRawUser(raw.user),
  };
  if (raw.media_token !== undefined) {
    result.mediaToken = raw.media_token;
  }
  if (raw.refresh_token !== undefined) {
    result.refreshToken = raw.refresh_token;
  }
  return result;
}

export const authApi = {
  /** Either tokens, or a two-step challenge to finish with loginTwoStep. */
  async login(req: LoginRequest): Promise<LoginResponse> {
    const raw = await getApiClient().post<RawAuthResponse | RawTwoStepChallenge>(
      '/api/v1/auth/login',
      {
        username_or_email: req.usernameOrEmail,
        password: req.password,
      },
    );
    if ('two_step_required' in raw && raw.two_step_required) {
      return {
        twoStepRequired: true,
        twoStepToken: raw.two_step_token,
        expiresIn: raw.expires_in,
      };
    }
    return mapAuthResponse(raw as RawAuthResponse);
  },

  /** Step 2: an authenticator code or a recovery code. 401 = wrong code or ticket expired. */
  async loginTwoStep(twoStepToken: string, code: string): Promise<AuthResponse> {
    const raw = await getApiClient().post<RawAuthResponse>('/api/v1/auth/login/two-step', {
      two_step_token: twoStepToken,
      code,
    });
    return mapAuthResponse(raw);
  },

  async signup(req: SignupRequest): Promise<AuthResponse> {
    const raw = await getApiClient().post<RawAuthResponse>('/api/v1/auth/signup', {
      username: req.username,
      email: req.email,
      password: req.password,
      invite_code: req.inviteCode,
    });
    return mapAuthResponse(raw);
  },

  /**
   * Ends this session on the server and forgets it here. The phone has no cookie, so its saved
   * refresh token goes in the body (the web's goes as the cookie); without it the server
   * revoked nothing and a restart signed back in (P6). The saved token is deleted even when
   * the call fails.
   */
  async logout(): Promise<void> {
    const client = getApiClient();
    const refreshToken = client.getRefreshToken();
    try {
      await client.post(
        '/api/v1/auth/logout',
        refreshToken ? { refresh_token: refreshToken } : undefined,
      );
    } catch (e) {
      logger.debug('auth', 'Logout API call failed (client cleanup proceeds)', e);
    } finally {
      client.clearRefreshToken();
    }
  },
};

/** The signed-in user's two-step login settings. Wrong password or code = 400. */
export const twoStepApi = {
  async status(): Promise<TwoStepStatus> {
    const raw = await getApiClient().get<{
      enabled: boolean;
      setup_pending: boolean;
      recovery_codes_left: number;
    }>('/api/v1/users/me/two-step');
    return {
      enabled: raw.enabled,
      setupPending: raw.setup_pending,
      recoveryCodesLeft: raw.recovery_codes_left,
    };
  },

  async setup(password: string): Promise<TwoStepSetup> {
    const raw = await getApiClient().post<{ secret: string; otpauth_uri: string }>(
      '/api/v1/users/me/two-step/setup',
      { password },
    );
    return { secret: raw.secret, otpauthUri: raw.otpauth_uri };
  },

  /** Turns two-step on; returns the recovery codes (shown once). */
  async enable(code: string): Promise<string[]> {
    const raw = await getApiClient().post<{ recovery_codes: string[] }>(
      '/api/v1/users/me/two-step/enable',
      { code },
    );
    return raw.recovery_codes;
  },

  async disable(password: string, code: string): Promise<void> {
    await getApiClient().post('/api/v1/users/me/two-step/disable', { password, code });
  },

  async regenerateRecoveryCodes(code: string): Promise<string[]> {
    const raw = await getApiClient().post<{ recovery_codes: string[] }>(
      '/api/v1/users/me/two-step/recovery-codes',
      { code },
    );
    return raw.recovery_codes;
  },
};

/** Sign out every session: mine, or (admin) one user's or everyone's. */
export const sessionsApi = {
  async revokeMine(): Promise<number> {
    const raw = await getApiClient().post<{ sessions_ended: number }>(
      '/api/v1/users/me/sessions/revoke-all',
    );
    return raw.sessions_ended;
  },

  async revokeUser(userId: number): Promise<number> {
    const raw = await getApiClient().post<{ sessions_ended: number }>(
      '/api/v1/admin/users/' + userId + '/sessions/revoke',
    );
    return raw.sessions_ended;
  },

  async revokeEveryone(): Promise<number> {
    const raw = await getApiClient().post<{ sessions_ended: number }>(
      '/api/v1/admin/sessions/revoke-all',
    );
    return raw.sessions_ended;
  },

  /** Admin: turn off a user's two-step login (lost phone) and sign them out. */
  async resetTwoStep(userId: number): Promise<void> {
    await getApiClient().del<void>('/api/v1/admin/users/' + userId + '/two-step');
  },
};
