import { MIN_PASSWORD_LENGTH } from '@forge/sdk';

/**
 * Validate a change-password form. Returns an error message to show inline, or
 * `null` if the input is valid. Mirrors the web `PasswordChangeForm` rules.
 */
export function validatePasswordChange(
  current: string,
  next: string,
  confirm: string,
): string | null {
  if (!current) return 'Enter your current password';
  if (next.length < MIN_PASSWORD_LENGTH) {
    return `New password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (next !== confirm) return 'Passwords do not match';
  return null;
}
