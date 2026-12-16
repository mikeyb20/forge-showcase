import { describe, expect, test } from 'vitest';
import { errorFromStatus } from '@forge/sdk';
import { signupFieldErrors } from './signupErrors.ts';

describe('signupFieldErrors', () => {
  test('409 username taken goes on the username field', () => {
    expect(signupFieldErrors(errorFromStatus(409, 'Username already taken'))).toEqual({
      username: 'Username already taken',
    });
  });

  test('409 email taken goes on the email field', () => {
    expect(signupFieldErrors(errorFromStatus(409, 'Email already registered'))).toEqual({
      email: 'Email already registered',
    });
  });

  test('400 invite error goes on the invite code field', () => {
    expect(signupFieldErrors(errorFromStatus(400, 'Invalid or expired invite code'))).toEqual({
      inviteCode: 'Invalid or expired invite code',
    });
  });

  test('400 password error goes on the password field', () => {
    expect(
      signupFieldErrors(errorFromStatus(400, 'Password must be at least 12 characters')),
    ).toEqual({ password: 'Password must be at least 12 characters' });
  });

  test('500 database failure is a general error', () => {
    expect(signupFieldErrors(errorFromStatus(500, 'Database error'))).toEqual({
      general: 'Database error',
    });
  });

  test('429 asks the user to wait', () => {
    expect(signupFieldErrors(errorFromStatus(429, 'Too Many Requests'))).toEqual({
      general: 'Too many attempts. Please try again later.',
    });
  });
});
