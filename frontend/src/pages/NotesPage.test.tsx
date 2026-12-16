import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, test, vi, beforeEach } from 'vitest';
import type { Note } from '@forge/sdk';
import { NotesPage } from './NotesPage.tsx';

const auth = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: auth.role } }),
}));
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  check: vi.fn(),
  getConfig: vi.fn(),
  neighbours: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  inboxCount: vi.fn(),
}));
vi.mock('@forge/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk-react')>()),
  useMyProjects: () => [{ id: 3, title: 'Forge' }, { id: 4, title: 'Bastion' }],
  useTagNames: () => ({ names: tagNames.list, reload: () => undefined }),
}));
const tagNames = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  notesApi: {
    list: api.list, get: api.get, remove: vi.fn(), create: api.create, update: api.update,
    inboxCount: api.inboxCount,
  },
  automationApi: { check: api.check },
  adminConfigApi: { get: api.getConfig },
  loadReportNeighbours: api.neighbours,
}));

function note(id: number, over: Partial<Note> = {}): Note {
  return {
    id, ownerId: 1, title: `Note ${id}`, bodyMd: 'body', kind: 'note', state: 'filed', url: null,
    source: null, projectId: null, tags: [], createdAt: '2026-12-07T15:00:00Z', updatedAt: '2026-12-07T15:00:00Z',
    ...over,
  };
}
const brief = (id: number) =>
  note(id, { title: `Brief ${id}`, kind: 'report', source: 'automation:brief', createdAt: '2026-12-08T05:00:00Z' });

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/notes/:noteId?" element={<NotesPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  auth.role = 'admin';
  api.getConfig.mockResolvedValue({ config: {} });
  api.neighbours.mockResolvedValue({ newer: null, older: null });
  api.inboxCount.mockResolvedValue(0);
  tagNames.list = [];
});

describe('NotesPage reports', () => {
  test('AC-52: Reports opens the list filtered to kind report', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes?kind=report');
    expect(await screen.findByText('No reports yet')).toBeTruthy();
    expect(api.list).toHaveBeenCalledWith({ kind: 'report' });
  });

  test('AC-55: with no report chosen, the newest report opens in the reader', async () => {
    api.list.mockResolvedValue({ notes: [brief(7), brief(6)], hasMore: false, nextCursor: null });
    api.get.mockImplementation(async (id: number) => brief(id));
    renderAt('/notes?kind=report');
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(7));
    expect(await screen.findByRole('article', { name: 'Report' })).toBeTruthy();
  });

  test('AC-57: imported reports are read-only (no Edit or Delete)', async () => {
    api.list.mockResolvedValue({ notes: [brief(7)], hasMore: false, nextCursor: null });
    api.get.mockResolvedValue(brief(7));
    renderAt('/notes/7?kind=report');
    expect(await screen.findByRole('article', { name: 'Report' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  test('fix 61: a plain note keeps Edit; Delete and Archive move into the ⋯ menu', async () => {
    api.list.mockResolvedValue({ notes: [note(3)], hasMore: false, nextCursor: null });
    api.get.mockResolvedValue(note(3));
    renderAt('/notes/3');
    expect((await screen.findByRole('button', { name: 'Edit' })).className).toContain('bg-tonal');
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Note actions' }));
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeTruthy();
    expect(api.list).toHaveBeenCalledWith({});
  });

  test('AC-59: admin Check now runs a check, shows the result and reloads', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    api.check.mockResolvedValue({
      created: 1, updated: 0, unchanged: 0, skippedTooLarge: [], newTitles: ['Brief'],
      treeUnchanged: false, complete: true,
    });
    renderAt('/notes?kind=report');
    fireEvent.click(await screen.findByRole('button', { name: /Check now/ }));
    expect(await screen.findByText('1 new')).toBeTruthy();
    expect(api.check).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });

  test('AC-59: Check now error is shown', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    api.check.mockRejectedValue(new Error('A check is already running'));
    renderAt('/notes?kind=report');
    fireEvent.click(await screen.findByRole('button', { name: /Check now/ }));
    expect(await screen.findByText('A check is already running')).toBeTruthy();
  });

  test('AC-59: members get no Check now button', async () => {
    auth.role = 'member';
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes?kind=report');
    await screen.findByText('No reports yet');
    expect(screen.queryByRole('button', { name: /Check now/ })).toBeNull();
    expect(api.getConfig).not.toHaveBeenCalled();
  });
});

describe('NotesPage inbox and filters (M-04)', () => {
  test('AC-06: the Inbox lists inbox items and shows the count', async () => {
    api.list.mockResolvedValue({ notes: [note(1, { state: 'inbox' })], hasMore: false, nextCursor: null });
    api.inboxCount.mockResolvedValue(1);
    renderAt('/notes?view=inbox');
    expect(await screen.findByText('Note 1')).toBeTruthy();
    expect(api.list).toHaveBeenCalledWith({ state: 'inbox' });
    expect(await screen.findByLabelText('1 in inbox')).toBeTruthy();
  });

  test('AC-06: the Inbox empty state', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes?view=inbox');
    expect(await screen.findByText('Inbox is clear')).toBeTruthy();
  });

  test('AC-06: Load more passes the cursor', async () => {
    api.list
      .mockResolvedValueOnce({ notes: [note(2, { state: 'inbox' })], hasMore: true, nextCursor: 'c2' })
      .mockResolvedValueOnce({ notes: [note(1, { state: 'inbox' })], hasMore: false, nextCursor: null });
    renderAt('/notes?view=inbox');
    fireEvent.click(await screen.findByText('Load more'));
    expect(await screen.findByText('Note 1')).toBeTruthy();
    expect(api.list).toHaveBeenLastCalledWith({ cursor: 'c2', state: 'inbox' });
  });

  test('AC-26: Enter in the capture box saves to the inbox and shows it without a reload', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    api.create.mockResolvedValue(note(5, { title: 'Buy filters', state: 'inbox', source: 'web' }));
    renderAt('/notes?view=inbox');
    const box = await screen.findByLabelText('Capture to inbox');
    fireEvent.change(box, { target: { value: '  Buy filters ' } });
    api.inboxCount.mockResolvedValue(1);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText('Buy filters')).toBeTruthy();
    expect(api.create).toHaveBeenCalledWith({ title: 'Buy filters', state: 'inbox', source: 'web' });
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(await screen.findByLabelText('1 in inbox')).toBeTruthy();
    expect((box as HTMLInputElement).value).toBe('');
  });

  test('AC-26: a pasted link is captured as a bookmark', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    api.create.mockResolvedValue(note(6, { kind: 'bookmark', state: 'inbox' }));
    renderAt('/notes?view=inbox');
    const box = await screen.findByLabelText('Capture to inbox');
    fireEvent.change(box, { target: { value: 'https://example.com/a' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith({
        title: 'https://example.com/a', state: 'inbox', source: 'web', kind: 'bookmark', url: 'https://example.com/a',
      }),
    );
  });

  test('AC-07: filing an inbox item removes it, drops the count and opens the next one', async () => {
    const a = note(1, { state: 'inbox' });
    const b = note(2, { state: 'inbox' });
    api.list.mockResolvedValue({ notes: [a, b], hasMore: false, nextCursor: null });
    api.get.mockImplementation(async (id: number) => (id === 1 ? a : b));
    api.inboxCount.mockResolvedValue(2);
    renderAt('/notes/1?view=inbox');
    expect(await screen.findByLabelText('2 in inbox')).toBeTruthy();
    api.update.mockResolvedValue({ ...a, state: 'filed' });
    api.inboxCount.mockResolvedValue(1);
    fireEvent.click(await screen.findByRole('button', { name: 'File' }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith(1, { state: 'filed' }));
    expect(await screen.findByLabelText('1 in inbox')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Note 1')).toBeNull());
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(2));
  });

  test('AC-07: archive, kind and project are set from the triage bar', async () => {
    const a = note(1, { state: 'inbox' });
    api.list.mockResolvedValue({ notes: [a], hasMore: false, nextCursor: null });
    api.get.mockResolvedValue(a);
    renderAt('/notes/1?view=inbox');
    api.update.mockResolvedValueOnce({ ...a, kind: 'idea' });
    fireEvent.change(await screen.findByLabelText('Kind'), { target: { value: 'idea' } });
    await waitFor(() => expect(api.update).toHaveBeenCalledWith(1, { kind: 'idea' }));
    api.update.mockResolvedValueOnce({ ...a, kind: 'idea', projectId: 3 });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '3' } });
    await waitFor(() => expect(api.update).toHaveBeenCalledWith(1, { projectId: 3 }));
    api.update.mockResolvedValueOnce({ ...a, state: 'archived' });
    fireEvent.click(screen.getByRole('button', { name: 'Note actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith(1, { state: 'archived' }));
    expect(await screen.findByText('Inbox is clear')).toBeTruthy();
  });

  test('AC-07: a refused change shows the server reason', async () => {
    const a = note(1, { state: 'inbox' });
    api.list.mockResolvedValue({ notes: [a], hasMore: false, nextCursor: null });
    api.get.mockResolvedValue(a);
    api.update.mockRejectedValue(new Error('A bookmark needs a link'));
    renderAt('/notes/1?view=inbox');
    fireEvent.change(await screen.findByLabelText('Kind'), { target: { value: 'bookmark' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('A bookmark needs a link');
  });

  test('Flow D: the All tab filters by kind, project and state from the URL', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes?kind=idea&project=3&state=all');
    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
    expect(api.list).toHaveBeenCalledWith({ kind: 'idea', projectId: 3, includeArchived: true });
    expect((screen.getByLabelText('Filter by kind') as HTMLSelectElement).value).toBe('idea');
    expect((screen.getByLabelText('Filter by project') as HTMLSelectElement).value).toBe('3');
  });

  test('AC-08: picking Archived in the state filter reloads with state archived', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes');
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    fireEvent.change(await screen.findByLabelText('Filter by state'), { target: { value: 'archived' } });
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith({ state: 'archived' }));
    fireEvent.change(screen.getByLabelText('Filter by kind'), { target: { value: 'howto' } });
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith({ kind: 'howto', state: 'archived' }));
  });

  test('a bookmark shows its link as a button', async () => {
    const b = note(8, { kind: 'bookmark', url: 'https://example.com/x' });
    api.list.mockResolvedValue({ notes: [b], hasMore: false, nextCursor: null });
    api.get.mockResolvedValue(b);
    renderAt('/notes/8');
    const link = await screen.findByRole('link', { name: 'Open link' });
    expect(link.getAttribute('href')).toBe('https://example.com/x');
    expect(link.getAttribute('target')).toBe('_blank');
  });
});

describe('NotesPage tags (M-08)', () => {
  test('AC-11: picking tag chips filters the list by all of them, in the Inbox too', async () => {
    tagNames.list = ['cli', 'rust'];
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes?view=inbox');
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    fireEvent.click(await screen.findByRole('button', { name: '#rust' }));
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith({ state: 'inbox', tags: ['rust'] }));
    fireEvent.click(screen.getByRole('button', { name: '#cli' }));
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith({ state: 'inbox', tags: ['rust', 'cli'] }),
    );
    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith({ state: 'inbox' }));
  });

  test('AC-11: tag filters combine with kind on the All tab', async () => {
    tagNames.list = ['rust'];
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes?kind=idea&tag=rust');
    await waitFor(() => expect(api.list).toHaveBeenCalledWith({ kind: 'idea', tags: ['rust'] }));
    expect(screen.getByRole('button', { name: '#rust' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('AC-10: tags added in triage are saved; a removed tag drops the item from a tag filter', async () => {
    const a = note(1, { state: 'inbox', tags: ['rust'] });
    tagNames.list = ['rust'];
    api.list.mockResolvedValue({ notes: [a], hasMore: false, nextCursor: null });
    api.get.mockResolvedValue(a);
    renderAt('/notes/1?view=inbox&tag=rust');
    const box = await screen.findByRole('combobox', { name: 'Tags' });
    api.update.mockResolvedValueOnce({ ...a, tags: ['rust', 'cli'] });
    fireEvent.change(box, { target: { value: 'cli' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.update).toHaveBeenCalledWith(1, { tags: ['rust', 'cli'] }));
    expect(await screen.findByRole('list', { name: 'Tags' })).toHaveTextContent('#cli');
    api.update.mockResolvedValueOnce({ ...a, tags: ['cli'] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag rust' }));
    await waitFor(() => expect(api.update).toHaveBeenLastCalledWith(1, { tags: ['cli'] }));
    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
  });
});

describe('NotesPage layout (fix 61)', () => {
  test('fix 61: one line per note with kind icon, title and date; no "Select a note" pane', async () => {
    api.list.mockResolvedValue({
      notes: [note(1, { kind: 'howto', title: 'Rotate token' }), note(2)],
      hasMore: false,
      nextCursor: null,
    });
    renderAt('/notes');
    const list = await screen.findByRole('list', { name: 'Notes' });
    const rows = within(list).getAllByRole('button');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole('img', { name: 'How-to' })).toBeTruthy();
    expect(within(rows[0]!).getByText('Rotate token')).toBeTruthy();
    expect(rows[0]!.querySelector('time')).not.toBeNull();
    expect(screen.queryByText(/Select a note/)).toBeNull();
    expect(screen.getByTestId('notes-list-pane').className).not.toContain('hidden');
  });

  test('fix 61: filters and tags sit behind one Filter button with a summary line', async () => {
    tagNames.list = ['rust'];
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    renderAt('/notes');
    expect(await screen.findByTestId('notes-filter-summary')).toHaveTextContent('All kinds · all tags');
    expect(screen.queryByLabelText('Filter by kind')).toBeNull();
    expect(screen.queryByRole('button', { name: '#rust' })).toBeNull();
    const filter = screen.getByRole('button', { name: 'Filter' });
    expect(filter).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(filter);
    expect(screen.getByLabelText('Filter by kind')).toBeTruthy();
    expect(screen.getByRole('button', { name: '#rust' })).toBeTruthy();
  });

  test('fix 61: kind, project and tags fold into a Details strip; dates have no seconds', async () => {
    const n = note(3, { kind: 'howto', tags: ['forge', 'ops'], projectId: 3, updatedAt: '2026-12-10T12:22:29Z' });
    api.list.mockResolvedValue({ notes: [n], hasMore: false, nextCursor: null });
    api.get.mockResolvedValue(n);
    renderAt('/notes/3');
    await screen.findByRole('heading', { name: 'Note 3' });
    expect(screen.getByRole('list', { name: 'Tags' })).toHaveTextContent('#forge#ops');
    expect(screen.getByText('Forge')).toBeTruthy();
    expect(screen.queryByLabelText('Kind')).toBeNull();
    const details = screen.getByRole('button', { name: 'Details' });
    fireEvent.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Kind')).toBeTruthy();
    expect(screen.getByText(/Updated/).textContent).not.toMatch(/:\d\d:\d\d/);
  });

  test('fix 61: at phone width a note opens as its own screen and the back arrow returns to the list', async () => {
    api.list.mockResolvedValue({ notes: [note(1), note(2)], hasMore: false, nextCursor: null });
    api.get.mockImplementation(async (id: number) => note(id));
    renderAt('/notes');
    const pane = await screen.findByTestId('notes-list-pane');
    // List first: the pane fills the screen and nothing else is shown.
    expect(pane.className).toMatch(/(^| )flex( |$)/);
    expect(pane.className).not.toMatch(/(^| )hidden( |$)/);
    fireEvent.click(await screen.findByText('Note 2'));
    expect(await screen.findByRole('heading', { name: 'Note 2' })).toBeTruthy();
    // The list hides below md while the note is open...
    expect(screen.getByTestId('notes-list-pane').className).toMatch(/(^| )hidden md:flex/);
    // ...and the back arrow (phone only) goes back to it.
    const back = screen.getByRole('link', { name: 'Back to notes' });
    expect(back.className).toContain('md:hidden');
    fireEvent.click(back);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Note 2' })).toBeNull());
    expect(screen.getByTestId('notes-list-pane').className).not.toMatch(/(^| )hidden( |$)/);
  });

  test('fix 61: a list that fails to load shows an error with Try again', async () => {
    api.list.mockRejectedValueOnce(new Error('Server down'));
    renderAt('/notes');
    expect(await screen.findByText('Server down')).toBeTruthy();
    api.list.mockResolvedValue({ notes: [note(1)], hasMore: false, nextCursor: null });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Note 1')).toBeTruthy();
  });

  test('fix 61: a note that fails to open shows an error, not an endless Loading', async () => {
    api.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    api.get.mockRejectedValue(new Error('Not found'));
    renderAt('/notes/99');
    expect(await screen.findByText("Couldn't open this note")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to notes' })).toBeTruthy();
  });
});
