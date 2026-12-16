import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

// Fix item 62: Delete channel lives in the channel header's ⋯ menu.
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../components/chat/ChannelList.tsx', () => ({ ChannelList: () => null }));
vi.mock('../components/chat/MessageList.tsx', () => ({ MessageList: () => null }));
vi.mock('../components/chat/MessageInput.tsx', () => ({ MessageInput: () => null }));
vi.mock('../components/chat/TypingIndicator.tsx', () => ({ TypingIndicator: () => null }));
vi.mock('../hooks/useWebSocket.ts', () => ({ useWebSocket: () => ({ isConnected: true }) }));

const me = vi.hoisted(() => ({ id: 1, role: 'member' }));
vi.mock('../hooks/useAuth.ts', () => ({ useAuth: () => ({ user: me }) }));
const deleteChannel = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useChat.ts', () => ({
  useChat: () => ({
    channels: [{ id: 5, name: 'general', createdBy: 1, memberCount: 2 }],
    channelsLoading: false,
    activeChannelId: 5,
    setActiveChannelId: vi.fn(),
    deleteChannel,
  }),
}));

import { ChatPage } from './ChatPage.tsx';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/chat/5']}>
      <Routes>
        <Route path="/chat/:channelId?" element={<ChatPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  me.id = 1;
  me.role = 'member';
  deleteChannel.mockReset().mockResolvedValue(undefined);
});

describe('ChatPage header (fix 62)', () => {
  test('fix 62: Delete channel sits in the ⋯ menu, not as a header button', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage();
    expect(screen.queryByRole('button', { name: 'Delete channel' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Channel actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete channel' }));
    expect(window.confirm).toHaveBeenCalled();
    expect(deleteChannel).toHaveBeenCalledWith(5);
  });

  test('fix 62: members who did not create the channel get no ⋯ menu', () => {
    me.id = 2;
    renderPage();
    expect(screen.queryByRole('button', { name: 'Channel actions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Members' })).toBeTruthy();
  });
});
