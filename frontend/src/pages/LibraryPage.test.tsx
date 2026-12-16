import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  LibraryError,
  LIBRARY_THEME_STYLE_ID,
  resolveTheme,
  type LibraryBook,
  type LibraryLanguage,
  type LibrarySearchOptions,
} from '@forge/sdk';
import { ThemeProvider, useTheme } from '../context/ThemeContext.tsx';
import { PAGE_COLOURS_KEY } from '../components/library/articleFrame.ts';
import { LibraryPage } from './LibraryPage.tsx';

const api = vi.hoisted(() => ({
  books: vi.fn(),
  languages: vi.fn(),
  onOldPath: vi.fn(),
  search: vi.fn(),
  suggest: vi.fn(),
  scriptsOrigin: vi.fn(),
}));
vi.mock('@forge/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@forge/sdk')>();
  return {
    ...actual,
    libraryApi: {
      ...api,
      url: () => '/kiwix/',
      contentUrl: (l: { book: string; path: string }) => `/kiwix/content/${l.book}${l.path ? `/${l.path}` : ''}`,
    },
  };
});

// The shell (header, sidebar) is lane 1's; the header title is checked in NavBar.test.tsx.
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div data-testid="shell">{children}</div>,
}));

const book = (name: string, title: string, language: string, category: string | null, extra: Partial<LibraryBook> = {}): LibraryBook => ({
  id: name, name, title, summary: `${title} summary`, language, category, articleCount: 10, sizeBytes: null, iconUrl: null, ...extra,
});
const BOOKS = [
  book('wikipedia_en_test', 'Wikipedia', 'eng', 'wikipedia', { iconUrl: '/kiwix/catalog/v2/illustration/1/?size=48' }),
  book('wikimed_en_test', 'Medical encyclopedia', 'eng', 'medicine'),
  book('ifixit_en_test', 'iFixit', 'eng', 'ifixit', { sizeBytes: 3_300_000_000 }),
  book('wikipedia_fr_test', 'Wikipédia', 'fra', 'wikipedia'),
];
const LANGS: LibraryLanguage[] = [
  { code: 'eng', label: 'English', count: 3 },
  { code: 'fra', label: 'français', count: 1 },
];

function results(n: number, offset = 0) {
  return Array.from({ length: n }, (_, i) => ({
    title: `Result ${offset + i + 1}`,
    book: 'wikipedia_en_test',
    bookTitle: 'Wikipedia',
    path: `R${offset + i + 1}.html`,
    snippet: [{ text: 'about ', hit: false }, { text: 'water', hit: true }],
  }));
}

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search + l.hash}</output>;
}

function ThemeSwitch() {
  const { setPalette, setTheme } = useTheme();
  return (
    <>
      <button onClick={() => setPalette('dusk-paper')}>palette dusk</button>
      <button onClick={() => setTheme('light')}>mode light</button>
    </>
  );
}

function renderAt(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/library/*" element={<LibraryPage />} />
        </Routes>
        <Where />
        <ThemeSwitch />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  localStorage.clear();
  Object.values(api).forEach((f) => f.mockReset());
  api.books.mockResolvedValue(BOOKS);
  api.languages.mockResolvedValue(LANGS);
  api.onOldPath.mockResolvedValue(false);
  api.suggest.mockResolvedValue([]);
  api.scriptsOrigin.mockResolvedValue(null);
  api.search.mockImplementation((o: LibrarySearchOptions) =>
    Promise.resolve({ total: 30, offset: o.offset ?? 0, results: results(o.offset ? 5 : 25, o.offset ?? 0) }),
  );
});

describe('AC-255 Library is a page in the Forge shell', () => {
  test('renders inside the shell with the hidden page name', async () => {
    renderAt('/library');
    expect(screen.getByTestId('shell')).toContainElement(await screen.findByRole('list', { name: 'Books' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toHaveClass('sr-only');
  });
});

describe('AC-256 books', () => {
  test('lists every book with title, description, size or article count, icon and a count', async () => {
    renderAt('/library');
    const list = await screen.findByRole('list', { name: 'Books' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    expect(within(list).getByText('Medical encyclopedia summary')).toBeInTheDocument();
    expect(within(list).getByText('3.1 GB')).toBeInTheDocument();
    expect(within(list).getAllByText('10 articles').length).toBe(3);
    expect(list.querySelector('img')).toHaveAttribute('src', '/kiwix/catalog/v2/illustration/1/?size=48');
    expect(screen.getByText(/^4 books/)).toBeInTheDocument();
  });

  test('filters by category', async () => {
    renderAt('/library');
    await screen.findByRole('list', { name: 'Books' });
    const cats = screen.getByRole('group', { name: 'Category' });
    fireEvent.click(within(cats).getByRole('button', { name: 'Medicine' }));
    const list = screen.getByRole('list', { name: 'Books' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(cats).getByRole('button', { name: 'Medicine' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(cats).getByRole('button', { name: 'All' }));
    expect(within(screen.getByRole('list', { name: 'Books' })).getAllByRole('listitem')).toHaveLength(4);
  });

  test('a book opens its book page', async () => {
    renderAt('/library');
    fireEvent.click(await screen.findByRole('link', { name: /iFixit/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/library/book/ifixit_en_test');
    expect(await screen.findByRole('heading', { name: 'iFixit' })).toBeInTheDocument();
  });
});

describe('AC-257 search', () => {
  async function search(text: string) {
    const box = await screen.findByRole('searchbox');
    fireEvent.change(box, { target: { value: text } });
    fireEvent.submit(box.closest('form')!);
  }

  test('searches all English books by default and shows title, book and snippet, 25 then "more"', async () => {
    renderAt('/library');
    await search('water');
    const region = await screen.findByRole('region', { name: 'Search results' });
    expect(api.search).toHaveBeenCalledWith({ pattern: 'water', book: undefined, books: ['wikipedia_en_test', 'wikimed_en_test', 'ifixit_en_test'], lang: 'eng' });
    expect(within(region).getAllByRole('listitem')).toHaveLength(25);
    expect(within(region).getByText('About 30 results in 3 books')).toBeInTheDocument();
    expect(within(region).getAllByText('Wikipedia')[0]).toBeInTheDocument();
    expect(within(region).getAllByText('water')[0].tagName).toBe('MARK');
    fireEvent.click(within(region).getByRole('button', { name: 'More results' }));
    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(30));
    expect(api.search).toHaveBeenLastCalledWith({ pattern: 'water', book: undefined, books: ['wikipedia_en_test', 'wikimed_en_test', 'ifixit_en_test'], lang: 'eng', offset: 25 });
    expect(within(region).queryByRole('button', { name: 'More results' })).toBeNull();
    expect(screen.getByTestId('where')).toHaveTextContent('/library?q=water');
  });

  test('(D-78) a language picker shows when there is more than one, and a search never mixes them', async () => {
    renderAt('/library?q=eau');
    const picker = await screen.findByRole('combobox', { name: 'Language' });
    fireEvent.change(picker, { target: { value: 'fra' } });
    await waitFor(() => expect(api.search).toHaveBeenLastCalledWith({ pattern: 'eau', book: 'wikipedia_fr_test', lang: 'fra' }));
    expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', 'Search all 1 français books');
    for (const [opts] of api.search.mock.calls) expect(opts.book ?? opts.books?.length).toBeTruthy();
  });

  test('no language picker with one language', async () => {
    api.books.mockResolvedValue(BOOKS.slice(0, 3));
    api.languages.mockResolvedValue(LANGS.slice(0, 1));
    renderAt('/library');
    await screen.findByRole('list', { name: 'Books' });
    expect(screen.queryByRole('combobox', { name: 'Language' })).toBeNull();
    expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', 'Search all 3 books');
  });

  test('a refused search shows the reason in plain words, not a blank list', async () => {
    api.search.mockRejectedValue(new LibraryError('refused', 'Two or more books in different languages would participate in search, which may lead to confusing results.'));
    renderAt('/library?q=water');
    expect(await screen.findByRole('alert')).toHaveTextContent('different languages would participate');
  });

  test('a book page searches only that book, with title suggestions while typing', async () => {
    api.suggest.mockResolvedValue([
      { label: 'Water purification', kind: 'article', path: 'Water_purification.html', term: 'Water purification' },
      { label: 'Search for "wat"', kind: 'search', path: null, term: 'wat' },
    ]);
    renderAt('/library/book/wikipedia_en_test');
    const box = await screen.findByRole('combobox', { name: 'Search this book' });
    fireEvent.change(box, { target: { value: 'wat' } });
    const list = await screen.findByRole('listbox', { name: 'Suggestions' }, { timeout: 2000 });
    expect(api.suggest).toHaveBeenCalledWith('wikipedia_en_test', 'wat');
    fireEvent.click(within(list).getByRole('button', { name: 'Water purification' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/library/read/wikipedia_en_test/Water_purification.html');
  });

  test('(fix list 35) a multi-language book stays out of the English search and is linked instead', async () => {
    api.books.mockResolvedValue([
      ...BOOKS,
      book('foss_cooking_multi', 'FOSS Cooking', 'eng,fra,deu,nld,spa,ita,por,pol,ara,vie,kor', 'other'),
    ]);
    renderAt('/library?q=water');
    const region = await screen.findByRole('region', { name: 'Search results' });
    expect(api.search).toHaveBeenCalledWith({ pattern: 'water', book: undefined, books: ['wikipedia_en_test', 'wikimed_en_test', 'ifixit_en_test'], lang: 'eng' });
    expect(within(region).getByText('About 30 results in 3 books')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'FOSS Cooking' });
    expect(link).toHaveAttribute('href', '/library/book/foss_cooking_multi?q=water');
  });

  test('(fix list 35) title matches show with a note when a multi-language book can only match titles', async () => {
    api.search.mockResolvedValue({
      total: 1, offset: 0, titlesOnly: true,
      results: [{ title: 'Water cooking', book: 'wikipedia_en_test', bookTitle: '', path: 'water.html', snippet: [] }],
    });
    renderAt('/library/book/wikipedia_en_test?q=water');
    const region = await screen.findByRole('region', { name: 'Search results' });
    expect(within(region).getByRole('link', { name: 'Water cooking' })).toBeInTheDocument();
    expect(within(region).getByText(/can only match article titles/)).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'More results' })).toBeNull();
  });

  test('book page search uses books.name', async () => {
    renderAt('/library/book/wikimed_en_test?q=fever');
    await screen.findByRole('region', { name: 'Search results' });
    expect(api.search).toHaveBeenCalledWith({ pattern: 'fever', book: 'wikimed_en_test', lang: 'eng' });
    expect(screen.getByText('About 30 results in this book')).toBeInTheDocument();
  });
});

describe('AC-258 reader address', () => {
  test('a picked result opens the article in the page at /library/read/BOOK/PATH', async () => {
    renderAt('/library?q=water');
    fireEvent.click(await screen.findByRole('link', { name: 'Result 1' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/library/read/wikipedia_en_test/R1.html');
    const frame = await screen.findByTitle('Wikipedia');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('src', '/kiwix/content/wikipedia_en_test/R1.html');
  });

  test('opening the address directly (reload, copied link) shows the same article', async () => {
    renderAt('/library/read/wikimed_en_test/A/Fever');
    expect(await screen.findByTitle('Medical encyclopedia')).toHaveAttribute('src', '/kiwix/content/wikimed_en_test/A/Fever');
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Medical encyclopedia');
  });
});

describe('audit S-04: book scripts never run on Forge\'s origin', () => {
  test('scripts off: the article stays on Forge\'s origin with no scripts', async () => {
    renderAt('/library/read/wikimed_en_test/A/Fever');
    const frame = await screen.findByTitle('Medical encyclopedia');
    expect(frame).toHaveAttribute('src', '/kiwix/content/wikimed_en_test/A/Fever');
    expect(frame.getAttribute('sandbox')).not.toMatch(/allow-scripts/);
  });

  test('scripts on with a games origin: the book opens there', async () => {
    api.scriptsOrigin.mockResolvedValue('https://box.ts.net:8443');
    renderAt('/library/read/wikimed_en_test/A/Fever');
    await screen.findByTitle('Medical encyclopedia');
    fireEvent.click(screen.getByRole('button', { name: 'Book scripts: Off' }));
    const frame = await screen.findByTitle('Medical encyclopedia');
    await waitFor(() =>
      expect(frame).toHaveAttribute('src', 'https://box.ts.net:8443/kiwix/content/wikimed_en_test/A/Fever'),
    );
    expect(frame.getAttribute('sandbox')).toMatch(/allow-scripts/);
    // Turned back off: Forge's origin again, no scripts.
    fireEvent.click(screen.getByRole('button', { name: 'Book scripts: On' }));
    const again = await screen.findByTitle('Medical encyclopedia');
    expect(again).toHaveAttribute('src', '/kiwix/content/wikimed_en_test/A/Fever');
    expect(again.getAttribute('sandbox')).not.toMatch(/allow-scripts/);
  });

  test('scripts on with no games origin: an opaque-origin frame', async () => {
    renderAt('/library/read/wikimed_en_test/A/Fever');
    await screen.findByTitle('Medical encyclopedia');
    fireEvent.click(screen.getByRole('button', { name: 'Book scripts: Off' }));
    const frame = await screen.findByTitle('Medical encyclopedia');
    expect(frame).toHaveAttribute('src', '/kiwix/content/wikimed_en_test/A/Fever');
    expect(frame.getAttribute('sandbox')).toMatch(/allow-scripts/);
    expect(frame.getAttribute('sandbox')).not.toMatch(/allow-same-origin/);
  });
});

describe('AC-260 / AC-261 article colours', () => {
  /** jsdom never loads the frame: give it an article and fire its load event. */
  function loadArticle(frame: HTMLIFrameElement) {
    const doc = frame.contentDocument!;
    if (!doc.documentElement) doc.appendChild(doc.createElement('html'));
    if (!doc.head) doc.documentElement.appendChild(doc.createElement('head'));
    if (!doc.body) doc.documentElement.appendChild(doc.createElement('body'));
    doc.title = 'Water purification';
    fireEvent.load(frame);
  }

  function styleIn(frame: HTMLIFrameElement) {
    return frame.contentDocument!.getElementById(LIBRARY_THEME_STYLE_ID)?.textContent ?? null;
  }

  test('theme tokens go into the article and follow a theme switch without a reload', async () => {
    renderAt('/library/read/wikipedia_en_test/Water_purification.html');
    const frame = (await screen.findByTitle('Wikipedia')) as HTMLIFrameElement;
    loadArticle(frame);
    const dark = resolveTheme('dark', 'm-blachford');
    expect(styleIn(frame)).toContain(`background: ${dark.surfacePrimary}`);
    expect(styleIn(frame)).toContain(`color: ${dark.accent}`);
    const src = frame.getAttribute('src');

    fireEvent.click(screen.getByRole('button', { name: 'palette dusk' }));
    fireEvent.click(screen.getByRole('button', { name: 'mode light' }));
    const light = resolveTheme('light', 'dusk-paper');
    await waitFor(() => expect(styleIn(frame)).toContain(`background: ${light.surfacePrimary}`));
    expect(styleIn(frame)).toContain('color-scheme: light');
    expect(screen.getByTitle('Water purification')).toBe(frame);
    expect(frame.getAttribute('src')).toBe(src);
  });

  test('"Page colours: Book" shows the book\'s own colours and is remembered', async () => {
    renderAt('/library/read/wikipedia_en_test/Water_purification.html');
    const frame = (await screen.findByTitle('Wikipedia')) as HTMLIFrameElement;
    loadArticle(frame);
    expect(styleIn(frame)).not.toBeNull();
    const toggle = screen.getByRole('button', { name: 'Page colours: Forge' });
    act(() => toggle.click());
    expect(styleIn(frame)).toBeNull();
    expect(localStorage.getItem(PAGE_COLOURS_KEY)).toBe('book');
    expect(screen.getByRole('button', { name: 'Page colours: Book' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the remembered choice applies when an article opens', async () => {
    localStorage.setItem(PAGE_COLOURS_KEY, 'book');
    renderAt('/library/read/wikipedia_en_test/Water_purification.html');
    const frame = (await screen.findByTitle('Wikipedia')) as HTMLIFrameElement;
    loadArticle(frame);
    expect(styleIn(frame)).toBeNull();
  });
});

describe('AC-262 not set up', () => {
  test('shows "Library is not set up" with the pointer to docs/offline.md', async () => {
    api.books.mockRejectedValue(new LibraryError('not-set-up', 'x'));
    renderAt('/library');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Library is not set up');
    expect(alert).toHaveTextContent('docs/offline.md');
    expect(screen.queryByRole('list', { name: 'Books' })).toBeNull();
  });

  test('says when kiwix-serve is still on the old /library/ address', async () => {
    api.books.mockRejectedValue(new LibraryError('not-set-up', 'x'));
    api.onOldPath.mockResolvedValue(true);
    renderAt('/library');
    expect(await screen.findByRole('alert')).toHaveTextContent('still published at the old /library/ address');
  });

  test('a reader address shows the notice, never a frame of Forge inside Forge', async () => {
    api.books.mockRejectedValue(new LibraryError('not-set-up', 'x'));
    renderAt('/library/read/wikipedia_en_test/A/Water');
    expect(await screen.findByRole('alert')).toHaveTextContent('Library is not set up');
    expect(document.querySelector('iframe')).toBeNull();
  });
});

describe('AC-263 narrow windows', () => {
  test('books stack in one column', async () => {
    renderAt('/library');
    expect(await screen.findByRole('list', { name: 'Books' })).toHaveClass('grid-cols-1');
  });

  test('article tools fold into one row', async () => {
    renderAt('/library/read/wikipedia_en_test/Water_purification.html');
    const bar = await screen.findByRole('toolbar', { name: 'Article tools' });
    expect(bar).toHaveClass('flex-nowrap', 'overflow-x-auto');
  });
});
