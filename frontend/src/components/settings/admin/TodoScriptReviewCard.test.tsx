import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '@forge/sdk';
import type { TodoScriptReview } from '@forge/sdk';
import { TodoScriptReviewCard } from './TodoScriptReviewCard.tsx';

const { review, approve } = vi.hoisted(() => ({ review: vi.fn(), approve: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  todoScriptApi: { review, approve },
}));

const pending: TodoScriptReview = {
  sha256: 'b'.repeat(64),
  commit: 'c'.repeat(40),
  commitUrl: `https://github.com/someone/automation/commit/${'c'.repeat(40)}`,
  seenAt: '2026-12-14T20:00:00Z',
};

function fill(password: string, code: string) {
  fireEvent.change(screen.getByLabelText('Your password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Two-step code'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve this version' }));
}

describe('TodoScriptReviewCard (audit S-01)', () => {
  beforeEach(() => {
    review.mockReset();
    approve.mockReset();
  });

  test('shows nothing when no version waits, or when the route is missing', async () => {
    review.mockResolvedValue(null);
    const { container, unmount } = render(<TodoScriptReviewCard />);
    await waitFor(() => expect(review).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();

    review.mockRejectedValue(new ApiError(404, 'Not found'));
    const second = render(<TodoScriptReviewCard />);
    await waitFor(() => expect(review).toHaveBeenCalledTimes(2));
    expect(second.container).toBeEmptyDOMElement();
  });

  test('links the commit and approves that exact version with password and code', async () => {
    review.mockResolvedValue(pending);
    approve.mockResolvedValue(undefined);
    render(<TodoScriptReviewCard />);
    const link = await screen.findByRole('link', { name: pending.commit! });
    expect(link).toHaveAttribute('href', pending.commitUrl);
    expect(screen.getByText(pending.sha256)).toBeInTheDocument();

    fill('hunter2', ' 123456 ');
    await screen.findByText('Approved. To-do sync is running again.');
    expect(approve).toHaveBeenCalledWith(pending.sha256, 'hunter2', '123456');
  });

  test('a wrong code is shown and the fields are cleared', async () => {
    review.mockResolvedValue(pending);
    approve.mockRejectedValue(new ApiError(400, 'That code is not right'));
    render(<TodoScriptReviewCard />);
    await screen.findByTestId('todo-script-review');
    fill('hunter2', '000000');
    await screen.findByText('That code is not right');
    expect(screen.getByLabelText('Your password')).toHaveValue('');
    expect(screen.queryByText('Approved. To-do sync is running again.')).toBeNull();
  });

  test('a missing script offers no approval', async () => {
    review.mockResolvedValue({ ...pending, sha256: 'missing', commit: null, commitUrl: null });
    render(<TodoScriptReviewCard />);
    await screen.findByTestId('todo-script-review');
    expect(screen.queryByRole('button', { name: 'Approve this version' })).toBeNull();
    expect(screen.getByText(/no longer has scripts\/todos.py/)).toBeInTheDocument();
  });
});
