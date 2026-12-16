import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import type { Note } from '@forge/sdk';
import { NoteCard } from '../components/notes/NoteCard.tsx';

const note: Note = {
  id: 5,
  ownerId: 1,
  title: 'Garage shelves',
  bodyMd: '# Garage shelves\n\nMeasure **twice** then cut.\nSecond line.',
  kind: 'howto',
  state: 'filed',
  url: null,
  source: null,
  projectId: null, tags: [],
  createdAt: '2026-11-01T12:00:00Z',
  updatedAt: new Date().toISOString(),
};

describe('note rows (fix 61, replaces the F-34 cards)', () => {
  test('fix 61: one compact row per note; the open one is highlighted, no card border', () => {
    const { rerender } = render(<NoteCard note={note} active={false} onSelect={() => {}} />);
    const row = screen.getByRole('button');
    expect(row.className).not.toMatch(/\bborder\b/);
    expect(row).not.toHaveAttribute('aria-current');
    rerender(<NoteCard note={note} active onSelect={() => {}} />);
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(row.className).toContain('bg-accent-muted');
  });

  test('fix 61: the row shows the kind icon, title and a relative date; the preview is the tooltip', () => {
    const onSelect = vi.fn();
    render(<NoteCard note={note} active={false} onSelect={onSelect} />);
    const row = screen.getByRole('button');
    expect(within(row).getByRole('img', { name: 'How-to' })).toBeInTheDocument();
    expect(within(row).getByText('Garage shelves')).toHaveClass('truncate');
    expect(within(row).queryByText('Measure twice then cut. Second line.')).toBeNull();
    expect(row.closest('[title]')).toHaveAttribute('title', 'Measure twice then cut. Second line.');
    expect(row.querySelector('time')!.textContent).toBe('just now');
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalled();
  });

  test('fix 61: a report row dates from its report day', () => {
    render(
      <NoteCard
        note={{ ...note, kind: 'report', createdAt: '2026-11-01T12:00:00Z' }}
        active={false}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByRole('img', { name: 'Brief' })).toBeInTheDocument();
    expect(screen.getByRole('button').querySelector('time')!.getAttribute('datetime')).toBe('2026-11-01T12:00:00.000Z');
  });
});
