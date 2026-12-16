import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { OverflowMenu } from './OverflowMenu.tsx';

describe('fix item 53: OverflowMenu', () => {
  test('opens on click, runs the choice and closes', () => {
    const archive = vi.fn();
    render(<OverflowMenu label="Note actions" items={[{ label: 'Archive', onSelect: archive }]} />);
    const btn = screen.getByRole('button', { name: 'Note actions' });
    expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(archive).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('closes on Escape and on an outside click', () => {
    render(
      <div>
        <p>outside</p>
        <OverflowMenu items={[{ label: 'Rename', onSelect: () => {} }]} />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.mouseDown(screen.getByText('outside'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('danger items are red, hidden items are left out, disabled items do nothing', () => {
    const del = vi.fn();
    const off = vi.fn();
    render(
      <OverflowMenu
        items={[
          { label: 'Delete', onSelect: del, danger: true },
          { label: 'Owner only', onSelect: () => {}, hidden: true },
          { label: 'Share', onSelect: off, disabled: true },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Delete' }).className).toContain('text-error');
    expect(screen.queryByRole('menuitem', { name: 'Owner only' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
    expect(off).not.toHaveBeenCalled();
  });

  test('arrow keys move between items and the first item gets focus on open', () => {
    render(
      <OverflowMenu
        items={[
          { label: 'One', onSelect: () => {} },
          { label: 'Two', onSelect: () => {} },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'One' }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Two' }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'One' }));
  });

  test('a click inside a link does not follow the link', () => {
    const nav = vi.fn((e: React.MouseEvent) => e.defaultPrevented);
    render(
      <a href="/x" onClick={nav}>
        <OverflowMenu items={[{ label: 'Move', onSelect: () => {} }]} />
      </a>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(nav).not.toHaveBeenCalled();
  });

  test('nothing to show: renders nothing', () => {
    const { container } = render(<OverflowMenu items={[{ label: 'X', onSelect: () => {}, hidden: true }]} />);
    expect(container.innerHTML).toBe('');
  });
});
