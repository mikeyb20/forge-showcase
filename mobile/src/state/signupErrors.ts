import type { ApiError } from '@forge/sdk';

export interface SignupFieldErrors {
  general?: string;
  username?: string;
  email?: string;
  password?: string;
  inviteCode?: string;
}

// 409: the username or email is already taken.
function mapConflictError(msg: string, message: string): SignupFieldErrors {
  if (msg.includes('username')) return { username: message };
  if (msg.includes('email')) return { email: message };
  return { general: message };
}

// 400: a field failed validation (bad invite, username format, password length...).
function mapBadRequestError(msg: string, message: string): SignupFieldErrors {
  if (msg.includes('invite')) return { inviteCode: message };
  if (msg.includes('username')) return { username: message };
  if (msg.includes('email')) return { email: message };
  if (msg.includes('password')) return { password: message };
  return { general: message };
}

/** Where to show a failed signup's error: next to a field, or as a general message. */
export function signupFieldErrors(err: ApiError): SignupFieldErrors {
  const msg = err.message.toLowerCase();
  if (err.status === 409) return mapConflictError(msg, err.message);
  if (err.status === 400) return mapBadRequestError(msg, err.message);
  if (err.status === 429) return { general: 'Too many attempts. Please try again later.' };
  return { general: err.message };
}
