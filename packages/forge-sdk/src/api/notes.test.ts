import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { NoteConflictError, notesApi } from './notes.ts';
import { ConflictError } from '../errors.ts';

const rawNote = {
  id: 5,
  owner_id: 2,
  title: 'Hi',
  body_md: '# yo',
  created_at: '2026-06-01T00:00:00Z',
  updated_at: '2026-06-01T00:00:00Z',
};

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
  mockClient.put.mockReset();
  mockClient.del.mockReset();
});

describe('notesApi.list', () => {
  test('maps rows to camelCase + pagination fields', async () => {
    mockClient.get.mockResolvedValue({ notes: [rawNote], has_more: true, next_cursor: 'c1' });
    const res = await notesApi.list();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes');
    expect(res.notes[0]).toEqual({
      id: 5, ownerId: 2, title: 'Hi', bodyMd: '# yo',
      kind: 'note', state: 'filed', url: null, source: null, projectId: null, tags: [],
      createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z',
    });
    expect(res.hasMore).toBe(true);
    expect(res.nextCursor).toBe('c1');
  });

  test('forwards limit + cursor; missing next_cursor → null', async () => {
    mockClient.get.mockResolvedValue({ notes: [], has_more: false });
    const res = await notesApi.list({ limit: 10, cursor: 'abc,3' });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes?limit=10&cursor=abc%2C3');
    expect(res.nextCursor).toBeNull();
  });

  test('AC-52: forwards the kind filter', async () => {
    mockClient.get.mockResolvedValue({ notes: [], has_more: false });
    await notesApi.list({ kind: 'report', limit: 50 });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes?limit=50&kind=report');
  });
});

describe('notesApi hub fields', () => {
  test('maps kind, state, url, source and project_id', async () => {
    mockClient.get.mockResolvedValue({
      ...rawNote,
      kind: 'report',
      state: 'filed',
      url: null,
      source: 'automation:brief',
      project_id: 3,
    });
    const res = await notesApi.get(5);
    expect(res.kind).toBe('report');
    expect(res.state).toBe('filed');
    expect(res.url).toBeNull();
    expect(res.source).toBe('automation:brief');
    expect(res.projectId).toBe(3);
  });

  test('a server without the hub fields reads as a filed plain note', async () => {
    mockClient.get.mockResolvedValue(rawNote);
    const res = await notesApi.get(5);
    expect(res).toMatchObject({ kind: 'note', state: 'filed', url: null, source: null, projectId: null });
  });
});

describe('notesApi.get', () => {
  test('maps a single note', async () => {
    mockClient.get.mockResolvedValue(rawNote);
    const res = await notesApi.get(5);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes/5');
    expect(res.bodyMd).toBe('# yo');
  });
});

describe('notesApi.create', () => {
  test('sends snake_case body and omits body_md when absent', async () => {
    mockClient.post.mockResolvedValue(rawNote);
    await notesApi.create({ title: 'Hi', bodyMd: '# yo' });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/notes', { title: 'Hi', body_md: '# yo' });

    mockClient.post.mockResolvedValue(rawNote);
    await notesApi.create({ title: 'NoBody' });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/notes', { title: 'NoBody' });
  });
});

describe('notesApi.update', () => {
  test('sends only the provided fields, mapped to snake_case', async () => {
    mockClient.put.mockResolvedValue(rawNote);
    await notesApi.update(5, { title: 'Renamed' });
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/notes/5', { title: 'Renamed' });
  });
});

describe('notesApi.update conflict check (E14)', () => {
  test('sends base_updated_at when given; none when not (old behaviour)', async () => {
    mockClient.put.mockResolvedValue(rawNote);
    await notesApi.update(5, { bodyMd: 'x', baseUpdatedAt: '2026-06-01T00:00:00.123Z' });
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/notes/5', {
      body_md: 'x', base_updated_at: '2026-06-01T00:00:00.123Z',
    });
    await notesApi.update(5, { bodyMd: 'y' });
    expect(mockClient.put).toHaveBeenLastCalledWith('/api/v1/notes/5', { body_md: 'y' });
  });

  test('a 409 note_conflict throws NoteConflictError with the note as it is now', async () => {
    mockClient.put.mockRejectedValue(new ConflictError('Changed on another device', 'note_conflict'));
    mockClient.get.mockResolvedValue({ ...rawNote, body_md: 'theirs', updated_at: '2026-06-02T00:00:00.000Z' });
    const err = await notesApi
      .update(5, { bodyMd: 'mine', baseUpdatedAt: '2026-06-01T00:00:00.000Z' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NoteConflictError);
    expect(err).toBeInstanceOf(ConflictError);
    const conflict = err as NoteConflictError;
    expect(conflict.message).toBe('Changed on another device');
    expect(conflict.current.bodyMd).toBe('theirs');
    expect(conflict.current.updatedAt).toBe('2026-06-02T00:00:00.000Z');
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes/5');
  });

  test('another 409, or a note gone when re-read, rethrows the original error', async () => {
    const other = new ConflictError('Something else');
    mockClient.put.mockRejectedValue(other);
    await expect(notesApi.update(5, { title: 'x' })).rejects.toBe(other);
    expect(mockClient.get).not.toHaveBeenCalled();

    const conflict = new ConflictError('Changed on another device', 'note_conflict');
    mockClient.put.mockRejectedValue(conflict);
    mockClient.get.mockRejectedValue(new Error('Note not found'));
    await expect(notesApi.update(5, { title: 'x', baseUpdatedAt: 'b' })).rejects.toBe(conflict);
  });
});

describe('notesApi.remove', () => {
  test('calls del on the note path', async () => {
    mockClient.del.mockResolvedValue(undefined);
    await notesApi.remove(5);
    expect(mockClient.del).toHaveBeenCalledWith('/api/v1/notes/5');
  });
});

describe('notesApi M-03 fields', () => {
  test('AC-06, AC-08, AC-15: list forwards state, project and include_archived', async () => {
    mockClient.get.mockResolvedValue({ notes: [], has_more: false });
    await notesApi.list({ state: 'inbox', projectId: 4, includeArchived: true });
    expect(mockClient.get).toHaveBeenCalledWith(
      '/api/v1/notes?state=inbox&project_id=4&include_archived=true',
    );
  });

  test('create sends kind, state, url and project_id', async () => {
    mockClient.post.mockResolvedValue(rawNote);
    await notesApi.create({
      title: 'Link', kind: 'bookmark', state: 'inbox', url: 'https://example.com', projectId: 2,
    });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/notes', {
      title: 'Link', kind: 'bookmark', state: 'inbox', url: 'https://example.com', project_id: 2,
    });
  });

  test('update sends null to clear url and project, leaves out what is not given', async () => {
    mockClient.put.mockResolvedValue(rawNote);
    await notesApi.update(5, { state: 'archived', url: null, projectId: null });
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/notes/5', {
      state: 'archived', url: null, project_id: null,
    });
  });

  test('inboxCount reads the count', async () => {
    mockClient.get.mockResolvedValue({ count: 3 });
    expect(await notesApi.inboxCount()).toBe(3);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes/inbox/count');
  });
});

describe('notesApi tags and source (M-07, D-58)', () => {
  test('AC-11: repeats tag for every picked tag', async () => {
    mockClient.get.mockResolvedValue({ notes: [], has_more: false });
    await notesApi.list({ tags: ['rust', 'c++ tips'] });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes?tag=rust&tag=c%2B%2B+tips');
  });

  test('AC-10: sends tags on create and update, maps them back', async () => {
    mockClient.post.mockResolvedValue({ ...rawNote, tags: ['Rust'] });
    const made = await notesApi.create({ title: 'Hi', tags: ['Rust'], source: 'share' });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/notes', {
      title: 'Hi', tags: ['Rust'], source: 'share',
    });
    expect(made.tags).toEqual(['Rust']);

    mockClient.put.mockResolvedValue({ ...rawNote, tags: [] });
    const cleared = await notesApi.update(5, { tags: [] });
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/notes/5', { tags: [] });
    expect(cleared.tags).toEqual([]);
  });
});
