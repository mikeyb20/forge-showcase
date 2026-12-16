import type { ThemePref } from './user.ts';

export type UserRole = 'admin' | 'member';

/** Shortest new password the server accepts (server util/Constants.h MIN_PASSWORD_LENGTH). */
export const MIN_PASSWORD_LENGTH = 12;

export interface User {
  id: number;
  username: string;
  email: string;
  displayName: string | null;
  bio: string | null;
  avatarPath: string | null;
  role: UserRole;
  themePref: ThemePref;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  createdAt: string;
  lastActive: string | null;
  invitedBy: number | null;
  /** Two-step login is on (server 035+; absent from older servers). */
  twoStepEnabled?: boolean;
}

export interface LoginRequest {
  usernameOrEmail: string;
  password: string;
}

export interface SignupRequest {
  username: string;
  email: string;
  password: string;
  inviteCode: string;
}

export interface AuthResponse {
  accessToken: string;
  /** Read-only token for URLs; absent from servers before 2026-12-13. */
  mediaToken?: string;
  refreshToken?: string;
  user: User;
}

/** Password was right but two-step login is on: send a code with this ticket. */
export interface TwoStepChallenge {
  twoStepRequired: true;
  twoStepToken: string;
  /** Seconds the ticket stays valid. */
  expiresIn: number;
}

export type LoginResponse = AuthResponse | TwoStepChallenge;

export function isTwoStepChallenge(r: LoginResponse): r is TwoStepChallenge {
  return (r as TwoStepChallenge).twoStepRequired === true;
}

export interface TwoStepStatus {
  enabled: boolean;
  setupPending: boolean;
  recoveryCodesLeft: number;
}

export interface TwoStepSetup {
  /** Base32 secret to type into an authenticator app. */
  secret: string;
  /** otpauth:// URI for a QR code. */
  otpauthUri: string;
}
