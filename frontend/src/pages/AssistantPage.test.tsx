import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { assistantApi } from '@forge/sdk';
import type { AssistantConversation, AssistantReply, AssistantStoredMessage } from '@forge/sdk';
import { AssistantProvider } from '../context/AssistantContext.tsx';
import { AssistantPanel } from '../components/common/AssistantPanel.tsx';
import { AssistantPage } from './AssistantPage.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: {
    ask: vi.fn(),
    confirm: vi.fn(),
    usage: vi.fn(),
    conversations: vi.fn(),
    createConversation: vi.fn(),
    updateConversation: vi.fn(),
    deleteConversation: vi.fn(),
    conversationMessages: vi.fn(),
  },
}));

// The page sits in the shell; the shell itself (header, sidebar) is lane 1's and not under test.
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: ReactNode }) => (
    <div>
      <AssistantPanel />
      {children}
    </div>
  ),
}));

const auth = vi.hoisted(() => ({ role: 'member' }));
vi.mock('../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: auth.role } }),
}));

const api = vi.mocked(assistantApi);

function reply(message: string, over: Partial<AssistantReply> = {}): AssistantReply {
  return {
    status: 'done', skill: 'answer', tier: 'read', message,
    data: null, page: null, confirmToken: null, expiresIn: null,
    model: 'Claude Opus 5.5', provider: 'claude', fellBack: false, ...over,
  };
}

// ─── An in-memory server for the conversation endpoints ──────

let store: { convs: AssistantConversation[]; messages: Map<number, AssistantStoredMessage[]>; nextId: number };

function conv(id: number, title: string, preview = ''): AssistantConversation {
  return {
    id, title, preview, archived: false,
    createdAt: '2026-12-08T10:00:00.000Z', updatedAt: `2026-12-08T10:${String(id).padStart(2, '0')}:00.000Z`,
  };
}

function msg(id: number, conversationId: number, role: 'user' | 'assistant', content: string,
             r: AssistantReply | null = null): AssistantStoredMessage {
  return { id, conversationId, role, content, reply: r, failed: false, rating: 0, requestId: null, createdAt: '2026-12-08T10:00:00.000Z' };
}

function seed(convs: AssistantConversation[]) {
  store = { convs: [...convs], messages: new Map(), nextId: 100 };
}

function wireApi() {
  api.conversations.mockImplementation(async (q = {}) => {
    let items = store.convs.filter((c) => !q.q || c.title.toLowerCase().includes(q.q.toLowerCase()));
    const start = q.cursor ? Number(q.cursor) : 0;
    const limit = q.limit ?? 30;
    const page = items.slice(start, start + limit);
    const more = start + limit < items.length;
    items = page;
    return { items, hasMore: more, nextCursor: more ? String(start + limit) : null };
  });
  api.createConversation.mockImplementation(async () => {
    const c = conv(store.nextId++, '');
    store.convs.unshift(c);
    return c;
  });
  api.updateConversation.mockImplementation(async (id, change) => {
    const c = store.convs.find((x) => x.id === id)!;
    Object.assign(c, change);
    return { ...c };
  });
  api.deleteConversation.mockImplementation(async (id) => {
    store.convs = store.convs.filter((x) => x.id !== id);
  });
  api.conversationMessages.mockImplementation(async (id) => ({
    items: store.messages.get(id) ?? [], hasMore: false, nextCursor: null,
  }));
}

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname}</p>;
}

function renderApp(start = '/notes') {
  return render(
    <MemoryRouter initialEntries={[start]}>
      <AssistantProvider>
        <Routes>
          <Route path="/" element={<div><AssistantPanel /><p>home page</p></div>} />
          <Route path="/notes" element={<div><AssistantPanel /><p>notes page</p></div>} />
          <Route path="/assistant" element={<AssistantPage />} />
          <Route path="/assistant/c/:conversationId" element={<AssistantPage />} />
          <Route path="/assistant/usage" element={<p>usage page</p>} />
        </Routes>
        <Where />
      </AssistantProvider>
    </MemoryRouter>,
  );
}

const where = () => screen.getByTestId('where').textContent;

function openPanel() {
  fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
}

function type(text: string) {
  const box = screen.getByLabelText('Message the assistant');
  fireEvent.change(box, { target: { value: text } });
  return box;
}

/** The saved chats, in the picker above the chat (fix list 22, layout C); opens it if shut. */
function chatList() {
  if (!screen.queryByTestId('assistant-chat-list')) {
    fireEvent.click(screen.getByRole('button', { name: 'Pick a chat' }));
  }
  return within(screen.getByTestId('assistant-chat-list'));
}

beforeEach(() => {
  auth.role = 'member';
  for (const fn of Object.values(api)) fn.mockReset();
  api.usage.mockResolvedValue({
    month: '2026-12', spentUsd: 1.2, budgetUsd: 10, totalUsd: null, ceilingUsd: null,
    provider: 'claude', model: 'Claude Opus 5.5', claudeConfigured: true, requestsToday: null, requestsMonth: null,
  });
  seed([conv(2, 'Garden plans', 'Plant beans'), conv(1, 'Trip to Ottawa', 'Book a hotel')]);
  store.messages.set(2, [msg(1, 2, 'user', 'plan my garden'), msg(2, 2, 'assistant', 'Plant beans', reply('Plant beans'))]);
  store.messages.set(1, [msg(3, 1, 'user', 'trip ideas'), msg(4, 1, 'assistant', 'Book a hotel', reply('Book a hotel'))]);
  wireApi();
});

describe('Assistant page: saved conversations', () => {
  test('/assistant opens the most recent chat at its own URL and lists the others', async () => {
    renderApp('/assistant');
    expect(await screen.findByText('Plant beans', { selector: 'p' })).toBeTruthy();
    expect(where()).toBe('/assistant/c/2');
    expect(chatList().getByText('Garden plans')).toBeTruthy();
    expect(chatList().getByText('Trip to Ottawa')).toBeTruthy();
    expect(api.conversationMessages).toHaveBeenCalledWith(2, { limit: 50 });
  });

  test('with no chats yet, /assistant starts a new one', async () => {
    seed([]);
    renderApp('/assistant');
    await waitFor(() => expect(where()).toBe('/assistant/c/100'));
    expect(api.createConversation).toHaveBeenCalledTimes(1);
    expect(await chatList().findByText('Untitled chat', { selector: 'span' })).toBeTruthy();
  });

  test('switching to another chat loads its messages', async () => {
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    fireEvent.click(chatList().getByText('Trip to Ottawa'));
    expect(await screen.findByText('trip ideas')).toBeTruthy();
    expect(screen.queryByText('plan my garden')).toBeNull();
    expect(where()).toBe('/assistant/c/1');
  });

  test('a message is sent with the conversation id; the first one names a new chat', async () => {
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    fireEvent.click(screen.getByTestId('assistant-new-chat'));
    await waitFor(() => expect(where()).toBe('/assistant/c/100'));

    api.ask.mockImplementation(async (req, _now, opts) => {
      opts?.onConversation?.({ ...conv(100, 'What is on today?', `${req.message} (preview)`) });
      return reply('Nothing is on today.');
    });
    type('What is on today?');
    fireEvent.keyDown(screen.getByLabelText('Message the assistant'), { key: 'Enter' });
    expect(await screen.findByText('Nothing is on today.')).toBeTruthy();
    expect(api.ask.mock.calls[0]![0]).toEqual({ message: 'What is on today?', conversationId: 100 });
    expect(chatList().getByText('What is on today?', { selector: 'span' })).toBeTruthy();

    // This chat has a title now, so New chat makes another.
    fireEvent.click(screen.getByTestId('assistant-new-chat'));
    await waitFor(() => expect(api.createConversation).toHaveBeenCalledTimes(2));
  });

  test('New chat reuses an empty untitled chat', async () => {
    seed([conv(5, ''), conv(2, 'Garden plans', 'Plant beans')]);
    renderApp('/assistant/c/2');
    await chatList().findByText('Garden plans');
    fireEvent.click(screen.getByTestId('assistant-new-chat'));
    await waitFor(() => expect(where()).toBe('/assistant/c/5'));
    expect(api.createConversation).not.toHaveBeenCalled();
  });

  test('rename in place: Enter saves, Escape cancels', async () => {
    renderApp('/assistant/c/2');
    await chatList().findByText('Garden plans');
    fireEvent.click(chatList().getByRole('button', { name: 'Rename Garden plans' }));
    const input = chatList().getByLabelText('Chat title');
    fireEvent.change(input, { target: { value: 'Spring garden' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await chatList().findByText('Spring garden')).toBeTruthy();
    expect(api.updateConversation).toHaveBeenCalledWith(2, { title: 'Spring garden' });

    fireEvent.click(chatList().getByRole('button', { name: 'Rename Trip to Ottawa' }));
    const again = chatList().getByLabelText('Chat title');
    fireEvent.change(again, { target: { value: 'Nope' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    expect(chatList().getByText('Trip to Ottawa')).toBeTruthy();
    expect(api.updateConversation).toHaveBeenCalledTimes(1);
  });

  test('delete asks first, then removes the chat and opens the next one', async () => {
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    fireEvent.click(chatList().getByRole('button', { name: 'Delete Garden plans' }));
    const dialog = await screen.findByRole('dialog', { name: '' });
    expect(dialog.textContent).toContain('Garden plans');
    // Cancel keeps it.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.deleteConversation).not.toHaveBeenCalled();

    fireEvent.click(chatList().getByRole('button', { name: 'Delete Garden plans' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: '' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteConversation).toHaveBeenCalledWith(2));
    await waitFor(() => expect(where()).toBe('/assistant/c/1'));
    expect(chatList().queryByText('Garden plans')).toBeNull();
    expect(await screen.findByText('trip ideas')).toBeTruthy();
  });

  test('search asks the server for matching titles', async () => {
    renderApp('/assistant/c/2');
    await chatList().findByText('Garden plans');
    fireEvent.change(chatList().getByLabelText('Search chats'), { target: { value: 'ottawa' } });
    await waitFor(() => expect(chatList().queryByText('Garden plans')).toBeNull());
    expect(chatList().getByText('Trip to Ottawa')).toBeTruthy();
    expect(api.conversations).toHaveBeenLastCalledWith({ q: 'ottawa', limit: 30 });
    // The open chat stays open while searching.
    expect(where()).toBe('/assistant/c/2');
  });

  test('Load more fetches the next page', async () => {
    seed(Array.from({ length: 35 }, (_, i) => conv(200 - i, `Chat ${i}`, 'x')));
    renderApp('/assistant/c/200');
    await chatList().findByText('Chat 0');
    expect(chatList().queryByText('Chat 34')).toBeNull();
    fireEvent.click(chatList().getByRole('button', { name: 'Load more' }));
    expect(await chatList().findByText('Chat 34')).toBeTruthy();
    expect(api.conversations).toHaveBeenLastCalledWith({ q: '', cursor: '30', limit: 30 });
  });

  test('a saved confirm card shows as expired, with no Confirm button', async () => {
    store.messages.set(2, [
      msg(1, 2, 'user', 'delete note x'),
      msg(2, 2, 'assistant', 'Delete "x"?', reply('Delete "x"?', { status: 'needs_confirmation', tier: 'confirm' })),
    ]);
    renderApp('/assistant/c/2');
    expect(await screen.findByTestId('assistant-expired')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });

  test('the header panel keeps its own unsaved chat and links to all chats', async () => {
    api.ask.mockResolvedValue(reply('Panel answer.'));
    renderApp('/notes');
    openPanel();
    type('quick one');
    fireEvent.click(screen.getByLabelText('Send'));
    expect(await screen.findByText('Panel answer.')).toBeTruthy();
    // The panel's chat is not saved: no conversation id.
    expect(api.ask.mock.calls[0]![0]).toEqual({ message: 'quick one', history: [] });

    fireEvent.click(screen.getByTestId('assistant-all-chats'));
    await screen.findByText('plan my garden');
    expect(screen.queryByText('Panel answer.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Shrink assistant' }));
    await screen.findByText('notes page');
    expect(screen.getByRole('dialog', { name: 'Assistant' }).textContent).toContain('Panel answer.');
  });
});

describe('Assistant full-area mode (F-30)', () => {
  test('the button at the top left expands the panel to /assistant and shrinks it back (AC-131)', async () => {
    renderApp('/notes');
    openPanel();
    const dialog = screen.getByRole('dialog', { name: 'Assistant' });
    const buttons = dialog.querySelectorAll('button');
    expect(buttons[0]!.getAttribute('aria-label')).toBe('Expand assistant');  // top left

    fireEvent.click(screen.getByRole('button', { name: 'Expand assistant' }));
    expect(await screen.findByRole('heading', { name: /Assistant/ })).toBeTruthy();
    expect(screen.queryByText('notes page')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Assistant' })).toBeNull();
    // A multi-line box in full size.
    expect((await screen.findByLabelText('Message the assistant')).getAttribute('rows')).toBe('4');

    fireEvent.click(screen.getByRole('button', { name: 'Shrink assistant' }));
    expect(await screen.findByText('notes page')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Assistant' })).toBeTruthy();
  });

  test('in full size Enter sends and Shift+Enter makes a new line (AC-133)', async () => {
    api.ask.mockResolvedValue(reply('Done.'));
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    const box = type('line one');
    const shift = fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(shift).toBe(true);  // not prevented: the browser adds the new line
    fireEvent.change(box, { target: { value: 'line one\nline two' } });
    expect(api.ask).not.toHaveBeenCalled();

    const enter = fireEvent.keyDown(box, { key: 'Enter' });
    expect(enter).toBe(false);  // prevented: no stray new line
    expect(await screen.findByText('Done.')).toBeTruthy();
    expect(api.ask).toHaveBeenCalledTimes(1);
    expect(api.ask.mock.calls[0]![0].message).toBe('line one\nline two');
    expect((box as HTMLTextAreaElement).value).toBe('');
    // The question keeps its line break.
    expect(screen.getByText((_, el) => el?.textContent === 'line one\nline two' && el.tagName === 'P')).toBeTruthy();
  });

  test('Enter on an empty box sends nothing', async () => {
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    const box = type('   ');
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.usage).toHaveBeenCalled());
    expect(api.ask).not.toHaveBeenCalled();
  });

  test('the draft starts empty in each chat', async () => {
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    type('half a thought');
    fireEvent.click(chatList().getByText('Trip to Ottawa'));
    await screen.findByText('trip ideas');
    expect((screen.getByLabelText('Message the assistant') as HTMLTextAreaElement).value).toBe('');
  });

  test("fix item 58: the header shows the model chip and the caller's budget bar (AC-157)", async () => {
    renderApp('/assistant');
    await waitFor(() => expect(screen.getByTestId('assistant-budget-text').textContent).toBe('$1.20 of $10'));
    expect(screen.getByTestId('assistant-model-chip').textContent).toBe('Claude Opus 5.5');
    const meter = screen.getByRole('meter', { name: 'Assistant budget used this month' });
    expect(meter.getAttribute('aria-valuenow')).toBe('1.2');
    expect(meter.getAttribute('aria-valuemax')).toBe('10');
    // The whole usage line is still there, as the tooltip.
    expect(screen.getByTitle('Claude Opus 5.5 · $1.20 of $10 this month')).toBeTruthy();
  });

  test.each(['member', 'admin'])('fix item 58: the ⚙ opens Settings > Assistant for a %s', async (role) => {
    auth.role = role;
    renderApp('/assistant');
    const gear = await screen.findByRole('link', { name: 'Assistant settings' });
    expect(gear.getAttribute('href')).toBe('/settings?tab=assistant');
    // Usage and LLM settings moved into Settings (fix item 57): no header links to them.
    expect(screen.queryByRole('link', { name: /Usage/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'LLM settings' })).toBeNull();
  });

  test('fix item 58: a blank chat is "Untitled chat" in the picker, never a second "New chat"', async () => {
    seed([]);
    renderApp('/assistant');
    await waitFor(() => expect(where()).toBe('/assistant/c/100'));
    const picker = await screen.findByRole('button', { name: 'Pick a chat' });
    await waitFor(() => expect(picker.textContent).toContain('Untitled chat'));
    expect(screen.getAllByText('New chat')).toHaveLength(1);  // only the New chat button
  });

  test('shrinking a page opened directly goes home', async () => {
    renderApp('/assistant');
    await screen.findByText('plan my garden');
    fireEvent.click(screen.getByRole('button', { name: 'Shrink assistant' }));
    expect(await screen.findByText('home page')).toBeTruthy();
  });

  test('fix list 22: the chat picker names the open chat and closes on a pick', async () => {
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    const picker = screen.getByRole('button', { name: 'Pick a chat' });
    expect(picker.textContent).toBe('Garden plans');
    expect(picker.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(picker);
    const panel = screen.getByRole('dialog', { name: 'Pick a chat' });
    await act(async () => {
      fireEvent.click(within(panel).getByText('Trip to Ottawa'));
    });
    expect(screen.queryByRole('dialog', { name: 'Pick a chat' })).toBeNull();
    expect(await screen.findByText('trip ideas')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pick a chat' }).textContent).toBe('Trip to Ottawa');
  });

  test('fix list 22: the picker keeps the open chat\'s title while a search hides it', async () => {
    renderApp('/assistant/c/2');
    await chatList().findByText('Garden plans');
    fireEvent.change(chatList().getByLabelText('Search chats'), { target: { value: 'ottawa' } });
    await waitFor(() => expect(chatList().queryByText('Garden plans')).toBeNull());
    expect(screen.getByRole('button', { name: 'Pick a chat' }).textContent).toBe('Garden plans');
  });

  test('fix list 22: Escape in the delete confirm closes only the confirm', async () => {
    renderApp('/assistant/c/2');
    await screen.findByText('plan my garden');
    fireEvent.click(chatList().getByRole('button', { name: 'Delete Garden plans' }));
    const confirm = await screen.findByRole('dialog', { name: '' });
    fireEvent.keyDown(within(confirm).getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '' })).toBeNull());
    expect(screen.getByTestId('assistant-chat-list')).toBeTruthy();
  });
});
