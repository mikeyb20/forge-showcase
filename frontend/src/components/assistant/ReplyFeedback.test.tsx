import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { assistantApi, mapAssistantReply } from '@forge/sdk';
import { ReplyFeedback } from './AssistantReplyExtras.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: { feedback: vi.fn() },
}));

const api = vi.mocked(assistantApi);

const reply = (extra: Record<string, unknown> = {}) =>
  mapAssistantReply({ status: 'done', skill: 'help', tier: 'read', message: 'Hi', ...extra });

beforeEach(() => {
  api.feedback.mockReset();
  api.feedback.mockResolvedValue(undefined);
});

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

describe('ReplyFeedback (Fix 7: thumbs on each reply)', () => {
  test('rates the reply by its request id; tapping again clears; the other thumb switches', async () => {
    render(<ReplyFeedback reply={reply({ request_id: 'r1' })} />);
    const up = screen.getByRole('button', { name: 'Good answer' });
    const down = screen.getByRole('button', { name: 'Bad answer' });
    expect(up.getAttribute('aria-pressed')).toBe('false');

    await click('Good answer');
    expect(api.feedback).toHaveBeenLastCalledWith('r1', 1);
    expect(up.getAttribute('aria-pressed')).toBe('true');

    await click('Bad answer');
    expect(api.feedback).toHaveBeenLastCalledWith('r1', -1);
    expect(down.getAttribute('aria-pressed')).toBe('true');
    expect(up.getAttribute('aria-pressed')).toBe('false');

    await click('Bad answer');
    expect(api.feedback).toHaveBeenLastCalledWith('r1', 0);
    expect(down.getAttribute('aria-pressed')).toBe('false');
  });

  test('a failed save puts the thumb back and says so', async () => {
    api.feedback.mockRejectedValue(new Error('offline'));
    render(<ReplyFeedback reply={reply({ request_id: 'r1' })} />);
    await click('Good answer');
    expect(screen.getByRole('button', { name: 'Good answer' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('Not saved')).toBeTruthy();
  });

  test('(fix list 36) a reloaded reply shows its saved thumb, and tapping it again clears it', async () => {
    render(<ReplyFeedback reply={{ ...reply({ request_id: 'r1' }), rating: -1 }} />);
    expect(screen.getByRole('button', { name: 'Bad answer' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Good answer' }).getAttribute('aria-pressed')).toBe('false');
    await click('Bad answer');
    expect(api.feedback).toHaveBeenLastCalledWith('r1', 0);
    expect(screen.getByRole('button', { name: 'Bad answer' }).getAttribute('aria-pressed')).toBe('false');
  });

  test('no request id (older server): no thumbs', () => {
    const { container } = render(<ReplyFeedback reply={reply()} />);
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
