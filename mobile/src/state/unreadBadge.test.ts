import { describe, expect, it } from 'vitest';
import { formatUnreadBadge } from './unreadBadge.ts';

describe('formatUnreadBadge', () => {
  it('returns null for 0', () => {
    expect(formatUnreadBadge(0)).toBe(null);
  });

  it('returns null for negative counts', () => {
    expect(formatUnreadBadge(-1)).toBe(null);
    expect(formatUnreadBadge(-100)).toBe(null);
  });

  it('returns "1" for a single unread', () => {
    expect(formatUnreadBadge(1)).toBe('1');
  });

  it('passes through 1..99 as numeric strings', () => {
    expect(formatUnreadBadge(7)).toBe('7');
    expect(formatUnreadBadge(42)).toBe('42');
    expect(formatUnreadBadge(99)).toBe('99');
  });

  it('caps at "99+" for 100 and above', () => {
    expect(formatUnreadBadge(100)).toBe('99+');
    expect(formatUnreadBadge(9999)).toBe('99+');
  });
});
