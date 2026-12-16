import { describe, expect, test } from 'vitest';
import { errorFromStatus } from '@forge/sdk';
import { loginErrorMessage } from './loginErrors.ts';

describe('loginErrorMessage', () => {
  test('401 on the password step names the credentials', () => {
    expect(loginErrorMessage(errorFromStatus(401, 'Invalid credentials'), 'password')).toBe(
      'Invalid username or password',
    );
  });

  test('401 on the code step says the code (or the 5-minute ticket) failed', () => {
    expect(loginErrorMessage(errorFromStatus(401, 'Invalid code'), 'code')).toMatch(/code did not work/);
  });

  test('429 is a lockout on either step', () => {
    for (const step of ['password', 'code'] as const) {
      expect(loginErrorMessage(errorFromStatus(429, 'Too many'), step)).toMatch(/Too many attempts/);
    }
  });

  test('other errors pass through; non-API errors get a general message', () => {
    expect(loginErrorMessage(errorFromStatus(500, 'Database error'), 'password')).toBe('Database error');
    expect(loginErrorMessage(new Error('x'), 'code')).toBe('Something went wrong. Please try again.');
  });
});
