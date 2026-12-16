import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Message } from '@forge/sdk';

// F-20 web (AC-72 to AC-76): MessageList renders the SDK groups.
const HOUR = 3_600_000;
const now = new Date(2026, 11, 8, 12, 0).getTime(); // local noon, so day lines are stable
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
let nextId = 1;
const m = (senderId: number, msAgo: number, extra: Partial<Message> = {}): Message => ({
  id: nextId++,
  channelId: 1,
  senderId,
  senderName: ['', 'michael', 'alice', 'sam'][senderId]!,
  senderDisplayName: senderId === 2 ? 'Alice Smith' : null,
  senderAvatarPath: senderId === 3 ? '/api/v1/users/3/avatar' : null,
  content: `msg ${nextId}`,
  createdAt: iso(msAgo),
  editedAt: null,
  ...extra,
});

const messages: Message[] = [
  m(2, 26 * HOUR), // yesterday or earlier: own day line
  m(2, 26 * HOUR - 60_000),
  m(1, 26 * HOUR - 120_000),
  m(1, 26 * HOUR - 180_000, { editedAt: iso(1000) }),
  m(2, 2 * HOUR),
  m(3, 2 * HOUR - 60_000),
];

vi.mock('../../hooks/useChat.ts', () => ({
  useChat: () => ({
    messages,
    messagesLoading: false,
    hasMoreMessages: false,
    loadMoreMessages: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
    markChannelRead: vi.fn(),
    activeChannelId: 1,
  }),
}));
vi.mock('../files/FilePreviewModal.tsx', () => ({ FilePreviewModal: () => null }));
vi.mock('./MessageAttachment.tsx', () => ({ MessageAttachment: () => null }));
vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: 'member', username: 'michael' } }),
}));
vi.mock('@forge/sdk', async (orig) => {
  const actual = await orig<typeof import('@forge/sdk')>();
  return {
    ...actual,
    usersApi: { avatarUrl: (u: { avatarPath: string | null }) => u.avatarPath },
  };
});

import { MessageList } from './MessageList.tsx';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});

afterAll(() => {
  vi.useRealTimers();
});

describe('MessageList chat look (F-20)', () => {
  test('AC-72: one group per run, avatar once per group of others, none for own', () => {
    render(<MessageList />);
    const groups = screen.getAllByTestId('chat-group');
    // alice x2, michael x2 | alice, sam
    expect(groups).toHaveLength(4);
    expect(within(groups[0]!).getAllByTestId('chat-message')).toHaveLength(2);
    expect(within(groups[0]!).getAllByRole('button', { name: 'Alice Smith' })).toHaveLength(1);
    expect(within(groups[1]!).queryByRole('button', { name: /michael/ })).toBeNull();
  });

  test('AC-73: avatar shows a photo or a coloured initial, name on hover and click', () => {
    render(<MessageList />);
    const alice = screen.getAllByRole('button', { name: 'Alice Smith' })[0]!;
    expect(alice).toHaveAttribute('title', 'Alice Smith');
    expect(alice.textContent).toBe('A');
    fireEvent.click(alice);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Alice Smith');
    const sam = screen.getByRole('button', { name: 'sam' });
    expect(sam.querySelector('img')).toHaveAttribute('src', '/api/v1/users/3/avatar');
  });

  test('fix 62 (AC-74): own messages on the right in a tonal bubble; others left', () => {
    render(<MessageList />);
    const [aliceGroup, ownGroup] = screen.getAllByTestId('chat-group');
    expect(ownGroup!.className).toContain('justify-end');
    expect(aliceGroup!.className).toContain('justify-start');
    const ownBubble = within(ownGroup!).getByText(messages[2]!.content).closest('div.rounded-2xl');
    expect(ownBubble!.className).toContain('bg-tonal');
    expect(ownBubble!.className).toContain('text-on-tonal');
    expect(ownBubble!.className).not.toContain('bg-accent');
  });

  test('AC-75: day lines separate days and today reads "Today"', () => {
    render(<MessageList />);
    const days = screen.getAllByTestId('chat-day-line').map((d) => d.textContent);
    expect(days).toHaveLength(2);
    expect(days).toEqual(['Yesterday', 'Today']);
  });

  test('fix 62: sender name and time on the first message of each run; own runs show the time', () => {
    render(<MessageList />);
    const headers = screen.getAllByTestId('chat-run-header');
    expect(headers).toHaveLength(4);
    expect(headers[0]).toHaveTextContent('Alice Smith');
    expect(headers[2]).toHaveTextContent('Alice Smith');
    expect(headers[3]).toHaveTextContent('sam');
    expect(headers[1]!.textContent).not.toMatch(/michael/);
    headers.forEach((h) => {
      const t = h.querySelector('time')!;
      expect(t.className).not.toContain('hidden');
      expect(t.textContent).toMatch(/\d:\d\d/);
    });
  });

  test('fix 62 (AC-76): later messages in a run keep their time on hover; "(edited)" stays visible', () => {
    render(<MessageList />);
    const hoverTimes = Array.from(document.querySelectorAll('[data-testid="chat-message"] time'));
    // Two runs of two messages: one hover time each for the second message.
    expect(hoverTimes).toHaveLength(2);
    hoverTimes.forEach((t) => expect(t.className).toContain('hidden'));
    expect(screen.getByText('(edited)')).toBeVisible();
  });
});
