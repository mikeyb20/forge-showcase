import { ApiError } from '@forge/sdk';

/** Message for a failed sign-in step. 'password' = step 1, 'code' = the two-step code. */
export function loginErrorMessage(err: unknown, step: 'password' | 'code'): string {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      return step === 'password'
        ? 'Invalid username or password'
        : 'That code did not work. Try the newest code, or go back if this took over 5 minutes.';
    }
    if (err.status === 429) return 'Too many attempts. Please try again later.';
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}
