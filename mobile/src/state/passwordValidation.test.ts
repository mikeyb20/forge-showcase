import { describe, expect, test } from 'vitest';
import { validatePasswordChange } from './passwordValidation.ts';

describe('validatePasswordChange', () => {
  test('requires the current password', () => {
    expect(validatePasswordChange('', 'longenough12', 'longenough12')).toBe(
      'Enter your current password',
    );
  });

  test('requires the new password to be at least 12 characters', () => {
    expect(validatePasswordChange('cur', 'short', 'short')).toBe(
      'New password must be at least 12 characters',
    );
  });

  test('requires the confirmation to match', () => {
    expect(validatePasswordChange('cur', 'longenough12', 'different')).toBe(
      'Passwords do not match',
    );
  });

  test('returns null when valid', () => {
    expect(validatePasswordChange('cur', 'longenough12', 'longenough12')).toBeNull();
  });
});
