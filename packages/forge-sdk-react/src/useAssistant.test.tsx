import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AssistantReply } from '@forge/sdk';

const { ask, confirmCall, messages, fill } = vi.hoisted(() => ({
  ask: vi.fn(),
  confirmCall: vi.fn(),
  messages: vi.fn(),
  fill: vi.fn(),
}));

vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return {
    ...actual,
    assistantApi: { ask, confirm: confirmCall, conversationMessages: messages },
    fillPendingWidget: fill,
  };
});

const sdk = await import('@forge/sdk');
const { useAssistant } = await import('./useAssistant.ts');

function reply(over: Partial<AssistantReply> = {}): AssistantReply {
  return {
    status: 'done', skill: 'navigate', tier: 'read', message: 'Opening Calendar.',
    data: { kind: 'navigate' }, page: null, confirmToken: null, expiresIn: null,
    model: null, provider: null, fellBack: false, ...over,
  };
}

beforeEach(() => {
  ask.mockReset();
  confirmCall.mockReset();
  messages.mockReset();
  fill.mockReset().mockResolvedValue(null);
});

describe('useAssistant', () => {
  test('send records both sides and passes earlier turns as history', async () => {
    ask.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply({ message: 'Your notes.' }));
    const { result } = renderHook(() => useAssistant());

    await act(async () => { await result.current.send('  open calendar  '); });
    expect(ask).toHaveBeenLastCalledWith(
      { message: 'open calendar', history: [] },
      expect.any(Date),
      { signal: expect.any(AbortSignal) },
    );
    expect(result.current.entries.map((e) => [e.role, e.text])).toEqual([
      ['user', 'open calendar'], ['assistant', 'Opening Calendar.'],
    ]);

    await act(async () => { await result.current.send('my notes'); });
    expect(ask.mock.calls[1]![0].history).toEqual([
      { role: 'user', content: 'open calendar' },
      { role: 'assistant', content: 'Opening Calendar.' },
    ]);
  });

  test('unmounting stops waiting for the model and adds no entry', async () => {
    let seen: AbortSignal | undefined;
    ask.mockImplementation((_req: unknown, _now: unknown, opts: { signal: AbortSignal }) => {
      seen = opts.signal;
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const { result, unmount } = renderHook(() => useAssistant());
    let pending: Promise<unknown> | undefined;
    act(() => { pending = result.current.send('slow one'); });
    unmount();
    expect(seen?.aborted).toBe(true);
    await expect(pending).resolves.toBeNull();
  });

  test('item 18: a pending widget reply is filled in place once the data is in', async () => {
    const pending = reply({
      skill: 'widget_data', message: 'Still fetching the weather for "Toronto"; it shows here in a moment.',
      data: { kind: 'widget', widget: 'weather', pending: true, location: 'Toronto', units: 'metric' },
    });
    const filled = { ...pending, data: { kind: 'widget', widget: 'weather', weather: { current: { temp: 5 } } } };
    let release: (r: AssistantReply) => void = () => {};
    fill.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    ask.mockResolvedValueOnce(pending);
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('weather in Toronto'); });
    expect(fill).toHaveBeenCalledWith(pending);
    expect(result.current.entries[1]!.reply).toBe(pending);
    await act(async () => { release(filled); });
    expect(result.current.entries[1]!.reply).toEqual(filled);
    expect(result.current.entries[1]!.text).toBe(pending.message);
  });

  test('item 18: a fill that fails leaves the reply as it was', async () => {
    fill.mockRejectedValueOnce(new Error('still fetching'));
    ask.mockResolvedValueOnce(reply());
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('open calendar'); });
    expect(result.current.entries[1]!.reply).toEqual(reply());
  });

  test('blank input is ignored', async () => {
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('   '); });
    expect(ask).not.toHaveBeenCalled();
    expect(result.current.entries).toEqual([]);
  });

  test('errors become friendly entries and stay out of history', async () => {
    ask.mockRejectedValueOnce(new sdk.ServiceUnavailableError('down')).mockResolvedValueOnce(reply());
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('hi'); });
    const err = result.current.entries[1]!;
    expect(err.error).toBe(true);
    expect(err.text).toMatch(/model isn't running/);

    await act(async () => { await result.current.send('again'); });
    expect(ask.mock.calls[1]![0].history).toEqual([{ role: 'user', content: 'hi' }]);
  });

  test('confirm runs the parked action once', async () => {
    ask.mockResolvedValue(reply({
      status: 'needs_confirmation', skill: 'delete_note', tier: 'confirm',
      message: 'Delete the note "x"?', data: null, confirmToken: 'tok', expiresIn: 300,
    }));
    confirmCall.mockResolvedValue(reply({ skill: 'delete_note', tier: 'confirm', message: 'Note deleted.' }));
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('delete x'); });
    const pendingId = result.current.entries[1]!.id;

    await act(async () => { await result.current.confirm(pendingId); });
    await act(async () => { await result.current.confirm(pendingId); });
    expect(confirmCall).toHaveBeenCalledTimes(1);
    expect(confirmCall).toHaveBeenCalledWith('tok');
    expect(result.current.entries[1]!.resolved).toBe('confirmed');
    expect(result.current.entries.at(-1)!.text).toBe('Note deleted.');
  });

  test('a tapped choice confirms with its own token, once (M-26, AC-210)', async () => {
    ask.mockResolvedValue(reply({
      status: 'done', skill: 'done_todo', tier: 'confirm', message: 'Several to-dos match "milk".',
      data: { kind: 'choices', action: 'todo_done', choices: [{ label: 'a', confirm_token: 'c1' }] },
    }));
    confirmCall.mockResolvedValue(reply({ skill: 'done_todo', tier: 'confirm', message: 'Done. It is off your list.' }));
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('mark milk done'); });
    const id = result.current.entries[1]!.id;
    await act(async () => { await result.current.confirm(id, 'c1'); });
    await act(async () => { await result.current.confirm(id, 'c1'); });
    expect(confirmCall).toHaveBeenCalledTimes(1);
    expect(confirmCall).toHaveBeenCalledWith('c1');
    expect(result.current.entries.at(-1)!.text).toBe('Done. It is off your list.');
  });

  test('expired confirmation says so', async () => {
    ask.mockResolvedValue(reply({ status: 'needs_confirmation', tier: 'confirm', confirmToken: 't' }));
    confirmCall.mockRejectedValue(new sdk.NotFoundError('gone'));
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('delete x'); });
    await act(async () => { await result.current.confirm(result.current.entries[1]!.id); });
    expect(result.current.entries.at(-1)!.text).toMatch(/expired/);
  });

  test('cancel never calls the server', async () => {
    ask.mockResolvedValue(reply({ status: 'needs_confirmation', tier: 'confirm', confirmToken: 't' }));
    const { result } = renderHook(() => useAssistant());
    await act(async () => { await result.current.send('delete x'); });
    act(() => { result.current.cancel(result.current.entries[1]!.id); });
    expect(confirmCall).not.toHaveBeenCalled();
    expect(result.current.entries[1]!.resolved).toBe('cancelled');
    // A cancelled entry can't be confirmed afterwards.
    await act(async () => { await result.current.confirm(result.current.entries[1]!.id); });
    expect(confirmCall).not.toHaveBeenCalled();
  });
});

describe('useAssistant with a saved conversation', () => {
  const stored = (id: number, role: 'user' | 'assistant', content: string) => ({
    id, conversationId: 7, role, content, reply: role === 'assistant' ? reply({ message: content }) : null,
    failed: false, requestId: null, createdAt: '2026-12-08T10:00:00.000Z',
  });

  test('loads the stored messages, sends the conversation id and no history', async () => {
    messages.mockResolvedValue({ items: [stored(1, 'user', 'hi'), stored(2, 'assistant', 'Hello')], hasMore: false, nextCursor: null });
    ask.mockResolvedValue(reply({ message: 'Your notes.' }));
    const onConversation = vi.fn();
    const { result } = renderHook(() => useAssistant({ conversationId: 7, onConversation }));
    expect(result.current.loading).toBe(true);
    await act(async () => {});
    expect(messages).toHaveBeenCalledWith(7, { limit: 50 });
    expect(result.current.loading).toBe(false);
    expect(result.current.entries.map((e) => [e.role, e.text, e.stored])).toEqual([
      ['user', 'hi', true], ['assistant', 'Hello', true],
    ]);

    await act(async () => { await result.current.send('my notes'); });
    const [req, , opts] = ask.mock.calls[0]!;
    expect(req).toEqual({ message: 'my notes', conversationId: 7 });
    opts.onConversation({ id: 7, title: 'My notes' });
    expect(onConversation).toHaveBeenCalledWith({ id: 7, title: 'My notes' });
    expect(result.current.entries.at(-1)!.text).toBe('Your notes.');
    expect(result.current.entries.at(-1)!.stored).toBeUndefined();
  });

  test('loads earlier pages in front, and switching conversations starts over', async () => {
    messages
      .mockResolvedValueOnce({ items: [stored(3, 'user', 'later')], hasMore: true, nextCursor: 'c1' })
      .mockResolvedValueOnce({ items: [stored(1, 'user', 'first')], hasMore: false, nextCursor: null })
      .mockResolvedValueOnce({ items: [stored(9, 'user', 'other chat')], hasMore: false, nextCursor: null });
    const { result, rerender } = renderHook(({ id }) => useAssistant({ conversationId: id }), {
      initialProps: { id: 7 },
    });
    await act(async () => {});
    expect(result.current.hasEarlier).toBe(true);
    await act(async () => { await result.current.loadEarlier(); });
    expect(messages).toHaveBeenLastCalledWith(7, { cursor: 'c1', limit: 50 });
    expect(result.current.entries.map((e) => e.text)).toEqual(['first', 'later']);
    expect(result.current.hasEarlier).toBe(false);

    rerender({ id: 8 });
    await act(async () => {});
    expect(messages).toHaveBeenLastCalledWith(8, { limit: 50 });
    expect(result.current.entries.map((e) => e.text)).toEqual(['other chat']);
  });

  test('a failed load says so; confirm stores in the conversation', async () => {
    messages.mockRejectedValueOnce(new sdk.ServiceUnavailableError('down'));
    const { result } = renderHook(() => useAssistant({ conversationId: 7 }));
    await act(async () => {});
    expect(result.current.loadError).toBeTruthy();

    ask.mockResolvedValue(reply({ status: 'needs_confirmation', tier: 'confirm', confirmToken: 't' }));
    confirmCall.mockResolvedValue(reply({ message: 'Deleted.' }));
    await act(async () => { await result.current.send('delete x'); });
    await act(async () => { await result.current.confirm(result.current.entries[1]!.id); });
    expect(confirmCall).toHaveBeenCalledWith('t', 7);
  });

  test('a reply still coming for the old chat is not shown in the new one, and not aborted', async () => {
    messages.mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
    let finish: (r: AssistantReply) => void = () => {};
    let signal: AbortSignal | undefined;
    ask.mockImplementation((_req: unknown, _now: unknown, opts: { signal: AbortSignal }) => {
      signal = opts.signal;
      return new Promise<AssistantReply>((resolve) => { finish = resolve; });
    });
    const { result, rerender } = renderHook(({ id }) => useAssistant({ conversationId: id }), {
      initialProps: { id: 7 },
    });
    await act(async () => {});
    let pending: Promise<unknown> | undefined;
    act(() => { pending = result.current.send('slow'); });
    expect(result.current.busy).toBe(true);
    rerender({ id: 8 });
    await act(async () => {});
    expect(result.current.busy).toBe(false);
    expect(signal?.aborted).toBe(false);  // the server still stores it
    await act(async () => { finish(reply({ message: 'late' })); await pending; });
    expect(result.current.entries.map((e) => e.text)).toEqual([]);
  });
});
