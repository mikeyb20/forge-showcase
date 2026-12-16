import { describe, expect, it } from 'vitest';
import { avatarCacheKey } from './cacheKeys.ts';

describe('avatarCacheKey', () => {
  it('formats userId with avatar_ prefix', () => {
    expect(avatarCacheKey(42)).toBe('avatar_42');
  });

  it('produces distinct keys for distinct ids', () => {
    expect(avatarCacheKey(1)).not.toBe(avatarCacheKey(2));
  });
});

