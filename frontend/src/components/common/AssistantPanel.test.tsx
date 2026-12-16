import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { assistantApi } from '@forge/sdk';
import type { AssistantReply } from '@forge/sdk';
import { AssistantPanel, isSpaRoute } from './AssistantPanel.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: { ask: vi.fn(), confirm: vi.fn(), usage: vi.fn() },
}));

const auth = vi.hoisted(() => ({ role: 'member' }));
vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, username: 'u', role: auth.role } }),
}));

const api = vi.mocked(assistantApi);

function reply(over: Partial<AssistantReply> = {}): AssistantReply {
  return {
    status: 'done', skill: 'help', tier: 'read', message: 'ok',
    data: null, page: null, confirmToken: null, expiresIn: null,
    model: null, provider: null, fellBack: false, ...over,
  };
}

function NoteRoute() {
  const { noteId } = useParams();
  return <p>note page {noteId}</p>;
}

function renderPanel() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<AssistantPanel />} />
        <Route path="/calendar" element={<p>calendar page</p>} />
        <Route path="/notes/:noteId" element={<NoteRoute />} />
      </Routes>
    </MemoryRouter>,
  );
}

function ask(text: string) {
  fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: text } });
  fireEvent.click(screen.getByLabelText('Send'));
}

beforeEach(() => {
  api.ask.mockReset();
  api.confirm.mockReset();
  api.usage.mockReset();
  api.usage.mockRejectedValue(new Error('no usage'));  // no footer unless a test sets one
  auth.role = 'member';
});

describe('AssistantPanel', () => {
  test('a navigate reply opens the page', async () => {
    api.ask.mockResolvedValue(reply({
      skill: 'navigate', message: 'Opening Calendar.',
      data: { kind: 'navigate' }, page: { key: 'calendar', path: '/calendar', label: 'Calendar' },
    }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    ask('take me to my calendar');
    expect(await screen.findByText('calendar page')).toBeTruthy();
  });

  test('result rows link to items', async () => {
    api.ask.mockResolvedValue(reply({
      skill: 'create_note', tier: 'create', message: 'Saved the note "groceries".',
      data: { kind: 'note_created', note: { id: 9, title: 'groceries' } },
    }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    ask('make a note called groceries');
    expect(await screen.findByText('Saved the note "groceries".')).toBeTruthy();
    fireEvent.click(screen.getByText('groceries'));
    expect(await screen.findByText('note page 9')).toBeTruthy();
  });

  test('confirm-tier replies wait for Confirm', async () => {
    api.ask.mockResolvedValue(reply({
      status: 'needs_confirmation', skill: 'delete_note', tier: 'confirm',
      message: 'Delete the note "groceries"?', confirmToken: 'tok', expiresIn: 300,
    }));
    api.confirm.mockResolvedValue(reply({ skill: 'delete_note', tier: 'confirm', message: 'Note deleted.' }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    ask('delete my groceries note');
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Note deleted.')).toBeTruthy();
    expect(api.confirm).toHaveBeenCalledWith('tok');
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });

  test('cancel leaves things alone', async () => {
    api.ask.mockResolvedValue(reply({
      status: 'needs_confirmation', skill: 'delete_note', tier: 'confirm',
      message: 'Delete the note "groceries"?', confirmToken: 'tok', expiresIn: 300,
    }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    ask('delete my groceries note');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Okay, nothing was changed.')).toBeTruthy();
    expect(api.confirm).not.toHaveBeenCalled();
  });

  test('suggestions send straight away', async () => {
    api.ask.mockResolvedValue(reply({ message: 'I can open pages.' }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    fireEvent.click(screen.getByText('What can you do?'));
    await waitFor(() => expect(api.ask).toHaveBeenCalled());
    expect(api.ask.mock.calls[0]![0].message).toBe('What can you do?');
    expect(await screen.findByText('I can open pages.')).toBeTruthy();
  });

  test('each answer shows the model that wrote it', async () => {
    api.ask.mockResolvedValue(reply({ skill: 'answer', message: 'Paris.', model: 'Claude Opus 5.5', provider: 'claude' }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    ask('capital of France?');
    expect(await screen.findByText('Paris.')).toBeTruthy();
    expect(screen.getByText('Claude Opus 5.5')).toBeTruthy();
  });

  test('a fallback answer says so', async () => {
    api.ask.mockResolvedValue(reply({ message: 'ok', model: 'Qwen3-4B (local)', provider: 'local', fellBack: true }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    ask('hi');
    expect(await screen.findByText('Qwen3-4B (local) · fallback')).toBeTruthy();
  });

  test('the footer shows the caller\'s own spend and budget; admins also see everyone', async () => {
    api.usage.mockResolvedValue({
      month: '2026-12', spentUsd: 1.2, budgetUsd: 10, totalUsd: null, ceilingUsd: null,
      provider: 'claude', model: 'Claude Opus 5.5', claudeConfigured: true, requestsToday: null, requestsMonth: null,
    });
    const member = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    const mine = await screen.findByTestId('assistant-usage');
    expect(mine.textContent).toBe('Claude Opus 5.5 · $1.20 of $10 this month');
    member.unmount();

    auth.role = 'admin';
    api.usage.mockResolvedValue({
      month: '2026-12', spentUsd: 12.4, budgetUsd: 150, totalUsd: 30, ceilingUsd: 200,
      provider: 'claude', model: 'Claude Opus 5.5', claudeConfigured: true, requestsToday: null, requestsMonth: null,
    });
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    const line = await screen.findByTestId('assistant-usage');
    expect(line.textContent).toBe('Claude Opus 5.5 · $12.40 of $150 this month · everyone $30.00 of $200');
  });

  test('Enter sends and Shift+Enter does not', async () => {
    api.ask.mockResolvedValue(reply({ message: 'Hello.' }));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    const box = screen.getByLabelText('Message the assistant');
    expect(box.tagName).toBe('TEXTAREA');
    fireEvent.change(box, { target: { value: 'hi' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(api.ask).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText('Hello.')).toBeTruthy();
    expect(api.ask.mock.calls[0]![0].message).toBe('hi');
  });
});


describe('AC-255 isSpaRoute', () => {
  test('the Library is a page inside Forge; only the raw kiwix-serve address needs a full load', () => {
    expect(isSpaRoute('/library')).toBe(true);
    expect(isSpaRoute('/library/read/wikipedia_en_all/A/Water')).toBe(true);
    expect(isSpaRoute('/kiwix/')).toBe(false);
  });
});
