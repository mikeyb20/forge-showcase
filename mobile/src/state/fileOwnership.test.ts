import { describe, expect, it } from 'vitest';
import { isFileOwner } from './fileOwnership.ts';

describe('isFileOwner', () => {
  it('returns true when owner_id matches currentUserId', () => {
    expect(isFileOwner({ owner_id: 7 }, 7)).toBe(true);
  });

  it('returns false when owner_id differs from currentUserId', () => {
    expect(isFileOwner({ owner_id: 7 }, 99)).toBe(false);
  });

  it('returns false when currentUserId is null', () => {
    expect(isFileOwner({ owner_id: 7 }, null)).toBe(false);
  });

  it('returns false when currentUserId is undefined', () => {
    expect(isFileOwner({ owner_id: 7 }, undefined)).toBe(false);
  });
});
