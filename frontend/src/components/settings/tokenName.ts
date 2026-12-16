import { API_TOKEN_NAME_MAX } from '@forge/sdk';

/** API token name check (docs/api_reference.md): 1..58 characters after trimming; '' when valid. */
export function tokenNameError(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Give the token a name.';
  if (trimmed.length > API_TOKEN_NAME_MAX) {
    return `Name is too long (${trimmed.length} of ${API_TOKEN_NAME_MAX} characters).`;
  }
  return '';
}
