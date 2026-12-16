import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { PageHeader } from './PageHeader.tsx';
import { ErrorState } from './ErrorState.tsx';
import { Button } from './Button.tsx';

describe('fix item 53: PageHeader', () => {
  test('title as h1, one-line purpose, meta and actions on the right', () => {
    render(
      <PageHeader
        title="Photos"
        meta="128 photos"
        purpose="Everything you've uploaded, newest first."
        actions={<Button variant="tonal">Select</Button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Photos' })).toBeTruthy();
    expect(screen.getByText('128 photos')).toBeTruthy();
    expect(screen.getByText("Everything you've uploaded, newest first.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select' })).toBeTruthy();
  });

  test('level 2 for sections inside a page; no purpose or actions renders just the title', () => {
    const { container } = render(<PageHeader title="Users" level={2} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Users' })).toBeTruthy();
    expect(container.querySelectorAll('p')).toHaveLength(0);
  });
});

describe('fix item 53: ErrorState', () => {
  test('announces the error with a default title and a Try again button', () => {
    const retry = vi.fn();
    render(<ErrorState description="Server said no." onRetry={retry} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain("Couldn't load this");
    expect(alert.textContent).toContain('Server said no.');
    const btn = screen.getByRole('button', { name: 'Try again' });
    expect(btn.className).toContain('bg-tonal');
    fireEvent.click(btn);
    expect(retry).toHaveBeenCalledOnce();
  });

  test('custom title and action, no retry button', () => {
    render(<ErrorState title="You can't open this playlist" action={<a href="/music">Back to Music</a>} />);
    expect(screen.getByText("You can't open this playlist")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Music' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});
