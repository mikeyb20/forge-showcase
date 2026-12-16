import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import { CompactRow } from './CompactRow.tsx';
import { ListRow } from './ListRow.tsx';
import { OverflowMenu } from './OverflowMenu.tsx';

function wrap(ui: React.ReactNode) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe('fix item 53: CompactRow', () => {
  test('shows icon, title, one muted line and a relative trailing date with the full date as tooltip', () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    wrap(<CompactRow leading={<span data-testid="icon" />} title="Groceries" meta="Note · Home" date={fiveMinAgo} />);
    expect(screen.getByTestId('icon')).toBeTruthy();
    expect(screen.getByText('Groceries').className).toContain('truncate');
    expect(screen.getByText('Note · Home').className).toContain('text-text-muted');
    const time = screen.getByText('5 min ago');
    expect(time.tagName).toBe('TIME');
    expect(time.getAttribute('title')).not.toMatch(/:\d\d:\d\d/); // no seconds
  });

  test('`to` renders a link and `selected` marks it current', () => {
    wrap(<CompactRow title="Plan" to="/notes/4" selected />);
    const link = screen.getByRole('link', { name: /Plan/ });
    expect(link.getAttribute('href')).toBe('/notes/4');
    expect(link.getAttribute('aria-current')).toBe('page');
  });

  test('onClick renders a button; actions sit outside it so the ⋯ menu does not open the row', () => {
    const open = vi.fn();
    const del = vi.fn();
    wrap(
      <CompactRow
        title="Plan"
        onClick={open}
        actions={<OverflowMenu label="Plan actions" items={[{ label: 'Delete', onSelect: del, danger: true }]} />}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Plan actions' }));
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(del).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Plan$/ }));
    expect(open).toHaveBeenCalledOnce();
  });

  test('no date and no trailing: no empty right-hand slot', () => {
    const { container } = wrap(<CompactRow title="Bare" />);
    expect(container.querySelector('time')).toBeNull();
    expect(container.querySelector('.ml-auto')).toBeNull();
  });

  test('ListRow keeps its taller spacing through CompactRow (no visual change on Agenda)', () => {
    const click = vi.fn();
    wrap(<ListRow title="Stand-up" subtitle="8:30 AM" onClick={click} />);
    const btn = screen.getByRole('button');
    expect(btn.className).toContain('px-4');
    expect(btn.className).toContain('py-3');
    expect(screen.getByText('8:30 AM').className).toContain('text-sm');
    fireEvent.click(btn);
    expect(click).toHaveBeenCalledOnce();
  });
});
