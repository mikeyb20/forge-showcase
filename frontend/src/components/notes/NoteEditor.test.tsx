import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NoteEditor } from './NoteEditor.tsx';
import { NoteConflictError, notesApi } from '@forge/sdk';
import type { Note } from '@forge/sdk';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  notesApi: {
    create: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('@forge/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk-react')>()),
  useMyProjects: () => [{ id: 3, title: 'Forge' }],
  useTagNames: () => ({ names: ['rust', 'cli'], reload: () => undefined }),
}));

const mockApi = vi.mocked(notesApi);

function makeNote(over: Partial<Note> = {}): Note {
  return {
    id: 7,
    ownerId: 1,
    title: 'Existing',
    bodyMd: 'old body',
    kind: 'note',
    state: 'filed',
    url: null,
    source: null,
    projectId: null, tags: [],
    createdAt: '2026-06-13T00:00:00Z',
    updatedAt: '2026-06-13T00:00:00Z',
    ...over,
  };
}

describe('NoteEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('blank title keeps Create disabled and does not call the API', () => {
    render(<NoteEditor onSave={vi.fn()} onCancel={vi.fn()} />);
    const submit = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(mockApi.create).not.toHaveBeenCalled();
  });

  test('empty title surfaces "Title is required" on form submit', async () => {
    render(<NoteEditor onSave={vi.fn()} onCancel={vi.fn()} />);
    // The submit button is disabled while the title is blank, so exercise the
    // handler's guard directly via an implicit form submit (e.g. Enter key).
    const form = screen.getByLabelText('Title').closest('form')!;
    fireEvent.submit(form);
    expect(await screen.findByText('Title is required')).toBeInTheDocument();
    expect(mockApi.create).not.toHaveBeenCalled();
  });

  test('create path: trims title, sends body, and fires onSave', async () => {
    const saved = makeNote({ id: 42, title: 'Hello', bodyMd: '# Hi' });
    mockApi.create.mockResolvedValue(saved);
    const onSave = vi.fn();
    render(<NoteEditor onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '  Hello  ' } });
    fireEvent.change(screen.getByLabelText('Body (Markdown)'), { target: { value: '# Hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(mockApi.create).toHaveBeenCalledWith({
        title: 'Hello', bodyMd: '# Hi', kind: 'note', projectId: null, tags: [],
      }),
    );
    expect(mockApi.update).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledWith(saved);
  });

  test('edit path: prefills from note and calls update with its id', async () => {
    const note = makeNote();
    const updated = makeNote({ title: 'Renamed' });
    mockApi.update.mockResolvedValue(updated);
    const onSave = vi.fn();
    render(<NoteEditor note={note} onSave={onSave} onCancel={vi.fn()} />);

    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Existing');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockApi.update).toHaveBeenCalledWith(note.id, {
        title: 'Renamed',
        bodyMd: 'old body',
        kind: 'note',
        projectId: null,
        tags: [],
        baseUpdatedAt: '2026-06-13T00:00:00Z',
      }),
    );
    expect(mockApi.create).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledWith(updated);
  });

  test('surfaces the API error message when save rejects', async () => {
    mockApi.create.mockRejectedValue(new Error('boom'));
    render(<NoteEditor onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('boom')).toBeInTheDocument();
    // saving resets — button is interactive again
    const submit = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
  });

  test('kind, link and project are saved; a bookmark needs a link', async () => {
    const saved = makeNote({ id: 9, kind: 'bookmark', url: 'https://example.com', projectId: 3 });
    mockApi.create.mockResolvedValue(saved);
    render(<NoteEditor onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Docs' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'bookmark' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('A bookmark needs a link')).toBeInTheDocument();
    expect(mockApi.create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Link'), { target: { value: 'https://example.com' } });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(mockApi.create).toHaveBeenCalledWith({
        title: 'Docs', bodyMd: '', kind: 'bookmark', projectId: 3, tags: [], url: 'https://example.com',
      }),
    );
  });

  test('emptying the link of an edited note clears it', async () => {
    const note = makeNote({ url: 'https://old.example' });
    mockApi.update.mockResolvedValue(makeNote());
    render(<NoteEditor note={note} onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Link (optional)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockApi.update).toHaveBeenCalledWith(7, expect.objectContaining({ url: null })),
    );
  });

  test('AC-10: tags are added on Enter or comma, removed, and saved', async () => {
    mockApi.update.mockResolvedValue(makeNote());
    render(<NoteEditor note={makeNote({ tags: ['Rust'] })} onSave={vi.fn()} onCancel={vi.fn()} />);
    const box = screen.getByLabelText('Tags');
    fireEvent.change(box, { target: { value: ' web ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'RUST, cli,' } });
    expect(screen.getByText('web')).toBeInTheDocument();
    expect(screen.getByText('cli')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag web' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockApi.update).toHaveBeenCalledWith(7, expect.objectContaining({ tags: ['Rust', 'cli'] })),
    );
  });

  describe('E14: changed on another device', () => {
    const theirs = makeNote({
      title: 'Their title', bodyMd: 'their body', tags: ['phone'], updatedAt: '2026-06-14T09:00:00.000Z',
    });

    function saveMine() {
      render(<NoteEditor note={makeNote()} onSave={onSave} onCancel={vi.fn()} />);
      fireEvent.change(screen.getByLabelText('Body (Markdown)'), { target: { value: 'my body' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    }
    let onSave = vi.fn<(note: Note) => void>();
    beforeEach(() => {
      onSave = vi.fn<(note: Note) => void>();
    });

    test('a conflict shows the banner with both choices and keeps my text', async () => {
      mockApi.update.mockRejectedValueOnce(new NoteConflictError('Changed on another device', theirs));
      saveMine();
      expect(await screen.findByText('Changed on another device')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Keep mine' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Load theirs' })).toBeInTheDocument();
      expect((screen.getByLabelText('Body (Markdown)') as HTMLTextAreaElement).value).toBe('my body');
      expect(onSave).not.toHaveBeenCalled();
    });

    test('Keep mine saves my text again on their updated_at', async () => {
      const saved = makeNote({ bodyMd: 'my body', updatedAt: '2026-06-14T09:00:01.000Z' });
      mockApi.update
        .mockRejectedValueOnce(new NoteConflictError('Changed on another device', theirs))
        .mockResolvedValueOnce(saved);
      saveMine();
      fireEvent.click(await screen.findByRole('button', { name: 'Keep mine' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledWith(saved));
      expect(mockApi.update).toHaveBeenLastCalledWith(
        7,
        expect.objectContaining({ bodyMd: 'my body', baseUpdatedAt: '2026-06-14T09:00:00.000Z' }),
      );
    });

    test('Load theirs puts their version in the form and saves on top of it', async () => {
      mockApi.update.mockRejectedValueOnce(new NoteConflictError('Changed on another device', theirs));
      saveMine();
      fireEvent.click(await screen.findByRole('button', { name: 'Load theirs' }));
      expect(screen.queryByText('Changed on another device')).not.toBeInTheDocument();
      expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Their title');
      expect((screen.getByLabelText('Body (Markdown)') as HTMLTextAreaElement).value).toBe('their body');
      expect(screen.getByText('phone')).toBeInTheDocument();
      expect(onSave).not.toHaveBeenCalled();

      mockApi.update.mockResolvedValueOnce(theirs);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(mockApi.update).toHaveBeenLastCalledWith(
          7,
          expect.objectContaining({ bodyMd: 'their body', baseUpdatedAt: '2026-06-14T09:00:00.000Z' }),
        ),
      );
    });
  });
});
