import { render, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Hoisted mocks so the vi.mock factories below can reference them safely.
const h = vi.hoisted(() => ({
  refreshActiveChannel: vi.fn(() => Promise.resolve()),
  resetCounts: vi.fn(),
  markRead: vi.fn(),
  setActiveChatChannel: vi.fn(),
  captured: { props: null as Record<string, (arg: unknown) => void> | null },
}));

// Stand-in for the SDK ChatProvider: render children (so VisibilityRefetcher
// mounts) and capture the callback props ChatProvider passes down.
vi.mock('@forge/sdk-react', () => ({
  ChatProvider: (props: { children: unknown }) => {
    h.captured.props = props as never;
    return props.children;
  },
  useChat: () => ({ refreshActiveChannel: h.refreshActiveChannel }),
}));

vi.mock('../hooks/useChatUnread.ts', () => ({
  useChatUnread: () => ({
    resetCounts: h.resetCounts,
    markRead: h.markRead,
    setActiveChatChannel: h.setActiveChatChannel,
  }),
}));

import { ChatProvider } from './ChatContext.tsx';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
}

describe('ChatProvider', () => {
  beforeEach(() => {
    h.refreshActiveChannel.mockClear();
    h.resetCounts.mockClear();
    h.markRead.mockClear();
    h.setActiveChatChannel.mockClear();
    h.captured.props = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('wires SDK callbacks through to the unread store', () => {
    render(
      <ChatProvider>
        <div />
      </ChatProvider>,
    );
    const props = h.captured.props!;

    const counts = new Map([[1, 3]]);
    act(() => props.onUnreadCountsReset(counts));
    expect(h.resetCounts).toHaveBeenCalledWith(counts);

    act(() => props.onChannelMarkedRead(7));
    expect(h.markRead).toHaveBeenCalledWith(7);

    act(() => props.onActiveChannelChange(9));
    expect(h.setActiveChatChannel).toHaveBeenCalledWith(9);

    act(() => props.onActiveChannelChange(null));
    expect(h.setActiveChatChannel).toHaveBeenCalledWith(null);
  });

  test('refetches the active channel on tab visible, throttled to 5s', () => {
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(100_000);
    render(
      <ChatProvider>
        <div />
      </ChatProvider>,
    );

    setVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(h.refreshActiveChannel).toHaveBeenCalledTimes(1);

    // Second visibility event within 5s is throttled.
    nowSpy.mockReturnValue(101_000);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(h.refreshActiveChannel).toHaveBeenCalledTimes(1);

    // After the 5s window it refetches again.
    nowSpy.mockReturnValue(106_001);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(h.refreshActiveChannel).toHaveBeenCalledTimes(2);
  });

  test('does not refetch while the tab is hidden', () => {
    render(
      <ChatProvider>
        <div />
      </ChatProvider>,
    );
    setVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(h.refreshActiveChannel).not.toHaveBeenCalled();
  });
});
