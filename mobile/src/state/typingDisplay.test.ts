import { describe, expect, it } from 'vitest';
import type { TypingUser } from '@forge/sdk';
import { formatTypingUsers } from './typingDisplay.ts';

function makeUser(id: number, username: string): TypingUser {
  return { userId: id, username, expiresAt: 0 };
}

describe('formatTypingUsers', () => {
  it('returns null for empty array', () => {
    expect(formatTypingUsers([])).toBe(null);
  });

  it('formats single user as "X is typing…"', () => {
    expect(formatTypingUsers([makeUser(1, 'alice')])).toBe('alice is typing…');
  });

  it('formats two users as "X and Y are typing…"', () => {
    expect(formatTypingUsers([makeUser(1, 'alice'), makeUser(2, 'bob')])).toBe(
      'alice and bob are typing…',
    );
  });

  it('formats three users as "X and 2 others are typing…"', () => {
    expect(
      formatTypingUsers([makeUser(1, 'alice'), makeUser(2, 'bob'), makeUser(3, 'carol')]),
    ).toBe('alice and 2 others are typing…');
  });

  it('formats five users as "X and 4 others are typing…"', () => {
    expect(
      formatTypingUsers([
        makeUser(1, 'alice'),
        makeUser(2, 'bob'),
        makeUser(3, 'carol'),
        makeUser(4, 'dan'),
        makeUser(5, 'eve'),
      ]),
    ).toBe('alice and 4 others are typing…');
  });
});
