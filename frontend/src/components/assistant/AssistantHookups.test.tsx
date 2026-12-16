// Fix list 5/6 client actions in the web app: Library, appearance, now playing and the
// calculator handoff run once for a fresh reply; a stored reply only shows them.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { assistantApi, configureSdk, libraryApi, mapAssistantReply } from '@forge/sdk';
import type { AssistantReply, AssistantStoredMessage, AuthStore, LibraryBook } from '@forge/sdk';
import { AssistantPanel } from '../common/AssistantPanel.tsx';
import { AssistantChat } from '../common/AssistantChat.tsx';
import { PlayerContext } from '../../context/PlayerContext.tsx';
import type { PlayerContextValue } from '../../context/PlayerContext.tsx';
import { ThemeContext } from '../../context/ThemeContext.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: { ask: vi.fn(), confirm: vi.fn(), usage: vi.fn(), conversationMessages: vi.fn() },
  libraryApi: { books: vi.fn(), suggest: vi.fn() },
}));

vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, username: 'u', role: 'member' } }),
}));

const api = vi.mocked(assistantApi);
const lib = vi.mocked(libraryApi);

configureSdk({
  baseUrl: 'https://forge.test',
  credentialsMode: 'omit',
  authStore: { getAccessToken: () => 'tok', getToken: () => 'tok' } as unknown as AuthStore,
});

function reply(skill: string, message: string, data: Record<string, unknown>): AssistantReply {
  return mapAssistantReply({ status: 'done', skill, tier: 'read', message, data });
}

function book(name: string, title: string): LibraryBook {
  return { id: name, name, title, summary: '', language: 'eng', category: null, articleCount: null, sizeBytes: null, iconUrl: null };
}

function fakePlayer(over: Partial<PlayerContextValue> = {}): PlayerContextValue {
  return {
    currentTrack: null, queue: [], isPlaying: false,
    playTrack: vi.fn(), togglePlay: vi.fn(), nextTrack: vi.fn(),
    ...over,
  } as unknown as PlayerContextValue;
}

function fakeTheme() {
  return {
    theme: 'dark' as const, resolvedTheme: 'dark' as const, palette: 'm-blachford' as const, font: 'inter' as const,
    setTheme: vi.fn(), setPalette: vi.fn(), setFont: vi.fn(),
  };
}

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname}{loc.search}</p>;
}

function Providers({ children, player, theme }: { children: ReactNode; player: PlayerContextValue; theme: ReturnType<typeof fakeTheme> }) {
  return (
    <ThemeContext value={theme}>
      <PlayerContext.Provider value={player}>{children}</PlayerContext.Provider>
    </ThemeContext>
  );
}

function renderPanel(player = fakePlayer(), theme = fakeTheme()) {
  render(
    <Providers player={player} theme={theme}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<AssistantPanel />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </Providers>,
  );
  return { player, theme };
}

async function ask(text: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
  fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Send'));
  });
}

const where = () => screen.getByTestId('where').textContent;

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.usage.mockRejectedValue(new Error('no usage'));
  lib.books.mockReset();
  lib.suggest.mockReset();
  localStorage.clear();
});

afterEach(() => vi.clearAllMocks());

describe('Fix 5: Library client actions', () => {
  test('Fix 5: library_search opens the Library search', async () => {
    api.ask.mockResolvedValue(reply('library_search', 'Searching the Library for "black holes".', {
      kind: 'library_search', query: 'black holes', page: { key: 'library', path: '/library?q=black%20holes', label: 'Library' },
    }));
    renderPanel();
    await ask('look up black holes');
    await waitFor(() => expect(where()).toBe('/library?q=black%20holes'));
    expect(lib.books).not.toHaveBeenCalled();
  });

  test('Fix 5: library_search with a book hint opens that book\'s search', async () => {
    lib.books.mockResolvedValue([book('foss.cooking_en_all_2025-11', 'Cooking'), book('wikipedia_en_all_maxi_2024-01', 'Wikipedia')]);
    api.ask.mockResolvedValue(reply('library_search', 'Searching the Library for "basil" in cooking.', {
      kind: 'library_search', query: 'basil', book: 'cooking', page: { path: '/library?q=basil' },
    }));
    renderPanel();
    await ask('search cooking for basil');
    await waitFor(() => expect(where()).toBe('/library/book/foss.cooking_en_all_2025-11?q=basil'));
  });

  test('Fix 5: open_article opens the first match in the reader', async () => {
    lib.books.mockResolvedValue([book('wikispecies_en_all_maxi_2025-10', 'Wikispecies'), book('wikipedia_en_all_maxi_2024-01', 'Wikipedia')]);
    lib.suggest.mockResolvedValue([{ label: 'Panthera leo', kind: 'article', path: 'Panthera_leo', term: 'x' }]);
    api.ask.mockResolvedValue(reply('open_article', 'Opening "Panthera leo" in the Library.', {
      kind: 'open_article', title: 'Panthera leo', book: 'wikispecies', page: { path: '/library?q=Panthera%20leo' },
    }));
    renderPanel();
    await ask('open panthera leo in wikispecies');
    await waitFor(() => expect(where()).toBe('/library/read/wikispecies_en_all_maxi_2025-10/Panthera_leo'));
    expect(lib.suggest).toHaveBeenCalledWith('wikispecies_en_all_maxi_2025-10', 'Panthera leo', 5);
  });

  test('Fix 5: open_article with no match falls back to the book search', async () => {
    lib.books.mockResolvedValue([book('wikipedia_en_all_maxi_2024-01', 'Wikipedia')]);
    lib.suggest.mockResolvedValue([]);
    api.ask.mockResolvedValue(reply('open_article', 'Opening "Zzyzx" in the Library.', {
      kind: 'open_article', title: 'Zzyzx', page: { path: '/library?q=Zzyzx' },
    }));
    renderPanel();
    await ask('open zzyzx');
    await waitFor(() => expect(where()).toBe('/library/book/wikipedia_en_all_maxi_2024-01?q=Zzyzx'));
  });
});

describe('Fix 5: appearance and now playing', () => {
  test('Fix 5: set_theme applies the palette and mode through ThemeContext', async () => {
    api.ask.mockResolvedValue(reply('set_theme', 'Switching to the Night Forge theme in light mode.', {
      kind: 'appearance', theme: 'night-forge', mode: 'light',
    }));
    const { theme } = renderPanel();
    await ask('night forge theme, light');
    await screen.findByText('Switching to the Night Forge theme in light mode.');
    expect(theme.setPalette).toHaveBeenCalledWith('night-forge');
    expect(theme.setTheme).toHaveBeenCalledWith('light');
    expect(theme.setFont).not.toHaveBeenCalled();
  });

  test('Fix 5: set_font applies the font', async () => {
    api.ask.mockResolvedValue(reply('set_font', 'Switching the font to Lexend.', { kind: 'appearance', font: 'lexend' }));
    const { theme } = renderPanel();
    await ask('use lexend');
    await screen.findByText('Switching the font to Lexend.');
    expect(theme.setFont).toHaveBeenCalledWith('lexend');
    expect(theme.setPalette).not.toHaveBeenCalled();
  });

  test('Fix 5: now_playing reads the web player', async () => {
    const player = fakePlayer({
      currentTrack: { fileId: 1, filename: 's.mp3', title: 'So What', artist: 'Miles Davis' } as PlayerContextValue['currentTrack'],
      isPlaying: true,
    });
    api.ask.mockResolvedValue(reply('now_playing', 'Checking the player.', { kind: 'now_playing' }));
    renderPanel(player);
    await ask("what's playing");
    expect(await screen.findByText('Playing: So What by Miles Davis')).toBeTruthy();
  });

  test('Fix 5: now_playing with nothing loaded', async () => {
    api.ask.mockResolvedValue(reply('now_playing', 'Checking the player.', { kind: 'now_playing' }));
    renderPanel();
    await ask("what's playing");
    expect(await screen.findByText('Nothing is playing.')).toBeTruthy();
  });
});

describe('Fix 4: calculator_open in the chat', () => {
  test('Fix 4: opens the calculator with the handoff in the URL', async () => {
    api.ask.mockResolvedValue(reply('calculator_open', 'Plotting 2 lines on the graph.', {
      kind: 'calculator_open', mode: 'graph', expressions: ['y = x^2', 'sin('],
      page: { key: 'calculator', path: '/calculator?mode=graph', label: 'Calculator' },
    }));
    renderPanel();
    await ask('plot x squared');
    await waitFor(() => expect(where()).toBe('/calculator?mode=graph&expr=y+%3D+x%5E2&expr=sin%28'));
  });
});

describe('Fix 5: stored replies render without running their actions', () => {
  const stored = (id: number, r: AssistantReply): AssistantStoredMessage[] => [
    { id: id * 2, conversationId: 9, role: 'user', content: 'q', reply: null, failed: false, rating: 0, requestId: null, createdAt: '2026-12-08T10:00:00.000Z' },
    { id: id * 2 + 1, conversationId: 9, role: 'assistant', content: r.message, reply: r, failed: false, rating: 0, requestId: null, createdAt: '2026-12-08T10:00:00.000Z' },
  ];

  test('Fix 5: library, theme, now playing and calculator replies from history do nothing until tapped', async () => {
    const replies = [
      reply('open_article', 'Opening "Basil" in the Library.', { kind: 'open_article', title: 'Basil', page: { key: 'library', path: '/library?q=Basil', label: 'Library' } }),
      reply('library_search', 'Searching the Library for "x".', { kind: 'library_search', query: 'x', page: { key: 'library', path: '/library?q=x', label: 'Library' } }),
      reply('set_theme', 'Switching to the Dusk Paper theme.', { kind: 'appearance', theme: 'dusk-paper' }),
      reply('set_font', 'Switching the font to Lexend.', { kind: 'appearance', font: 'lexend' }),
      reply('now_playing', 'Checking the player.', { kind: 'now_playing' }),
      reply('calculator_open', 'Plotting 2 lines on the graph.', {
        kind: 'calculator_open', mode: 'graph', expressions: ['y = x^2', 'sin('],
        page: { key: 'calculator', path: '/calculator?mode=graph', label: 'Calculator' },
      }),
    ];
    api.conversationMessages.mockResolvedValue({
      items: replies.flatMap((r, i) => stored(i + 1, r)), hasMore: false, nextCursor: null,
    });
    const theme = fakeTheme();
    const player = fakePlayer();
    const onOpen = vi.fn();
    render(
      <Providers player={player} theme={theme}>
        <MemoryRouter>
          <AssistantChat size="page" conversationId={9} onOpen={onOpen} autoFocus={false} />
        </MemoryRouter>
      </Providers>,
    );
    await screen.findByText('Plotting 2 lines on the graph.');
    // Nothing ran: no navigation, no theme change, no library lookups, no player note.
    expect(onOpen).not.toHaveBeenCalled();
    expect(theme.setPalette).not.toHaveBeenCalled();
    expect(theme.setFont).not.toHaveBeenCalled();
    expect(theme.setTheme).not.toHaveBeenCalled();
    expect(lib.books).not.toHaveBeenCalled();
    expect(screen.queryByText('Nothing is playing.')).toBeNull();

    // The calculator card still shows the check, with the bad line named.
    // The card loads on demand (fix list 51).
    const card = within(await screen.findByTestId('assistant-calculator-handoff'));
    expect(card.getByText('y = x^2')).toBeTruthy();
    expect(card.getByText(/^Syntax/)).toBeTruthy();
    expect(card.getByText('1 could not be read and is left out.')).toBeTruthy();
    // Library replies keep an Open button; tapping it is the user's own action.
    const open = screen.getAllByRole('button', { name: 'Open Library' });
    expect(open).toHaveLength(2);
    fireEvent.click(open[0]!);
    expect(onOpen).toHaveBeenCalledWith('/library?q=Basil');
    fireEvent.click(card.getByRole('button', { name: 'Open the graph' }));
    expect(onOpen).toHaveBeenLastCalledWith('/calculator?mode=graph&expr=y+%3D+x%5E2&expr=sin%28');
  });
});
