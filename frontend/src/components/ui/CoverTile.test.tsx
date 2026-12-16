import { fireEvent, render } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { COVER_SHADES } from '@forge/sdk';
import { CoverTile } from './CoverTile.tsx';

describe('fix 54: CoverTile', () => {
  test('placeholder shows initials, type and the saved shade', () => {
    const { getByTestId, getByText } = render(<CoverTile type="project" name="Arcane Industry" shade={3} />);
    expect(getByTestId('cover-initials').textContent).toBe('AI');
    expect(getByText('project')).toBeTruthy();
    expect(getByTestId('cover-tile').getAttribute('data-shade')).toBe(COVER_SHADES[3]!.id);
  });

  test('no shade loaded yet: shade 0; showType=false hides the type', () => {
    const { getByTestId, queryByText } = render(<CoverTile type="album" name="Ember Lane EP" showType={false} />);
    expect(getByTestId('cover-tile').getAttribute('data-shade')).toBe(COVER_SHADES[0]!.id);
    expect(queryByText('album')).toBeNull();
  });

  test('a real image wins, and the placeholder comes back if it fails to load', () => {
    const { container, getByTestId, queryByTestId } = render(
      <CoverTile type="album" name="Harbour Lights" shade={5} imageUrl="/api/v1/files/9/thumbnail" />,
    );
    const img = container.querySelector('img[src="/api/v1/files/9/thumbnail"]')!;
    expect(img).toBeTruthy();
    expect(queryByTestId('cover-initials')).toBeNull();
    fireEvent.error(img);
    expect(getByTestId('cover-initials').textContent).toBe('HL');
  });

  test('12 tiles for 12 new items (shades 0..11) never put equal colours side by side', () => {
    const { getAllByTestId } = render(
      <div>
        {Array.from({ length: 12 }, (_, i) => (
          <CoverTile key={i} type="playlist" name={`List ${i}`} shade={i} />
        ))}
      </div>,
    );
    const ids = getAllByTestId('cover-tile').map((t) => t.getAttribute('data-shade'));
    expect(new Set(ids).size).toBe(12);
    for (let i = 1; i < ids.length; i++) expect(ids[i]).not.toBe(ids[i - 1]);
  });

  test('no onRepick: no repick button', () => {
    const { queryByRole } = render(<CoverTile type="folder" name="Photos" />);
    expect(queryByRole('button')).toBeNull();
  });

  test('repick: the button opens 12 shades, the current one pressed, and a pick is passed on', () => {
    const onRepick = vi.fn();
    const { getByRole, getAllByRole, queryByRole } = render(
      <CoverTile type="folder" name="Photos" shade={2} onRepick={onRepick} />,
    );
    const open = getByRole('button', { name: 'Change the folder colour of Photos' });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(open);
    const group = getByRole('group', { name: 'Cover colours' });
    const swatches = getAllByRole('button').filter((b) => group.contains(b));
    expect(swatches).toHaveLength(12);
    expect(swatches[2]!.getAttribute('aria-pressed')).toBe('true');
    expect(swatches.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
    fireEvent.click(getByRole('button', { name: COVER_SHADES[7]!.name }));
    expect(onRepick).toHaveBeenCalledWith(7);
    expect(queryByRole('group', { name: 'Cover colours' })).toBeNull();
  });

  test('repick menu closes on Escape and is hidden when a real image shows', () => {
    const { getByRole, queryByRole, rerender } = render(
      <CoverTile type="project" name="Forge" onRepick={() => {}} />,
    );
    fireEvent.click(getByRole('button', { name: /colour of Forge/ }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('group')).toBeNull();
    rerender(<CoverTile type="project" name="Forge" onRepick={() => {}} imageUrl="/x.png" />);
    expect(queryByRole('button')).toBeNull();
  });

  test('fix 66: a banner is not square and shows no type word', () => {
    const { getByTestId, queryByText } = render(
      <CoverTile type="project" name="Forge" shape="banner" className="w-full h-28" shade={2} />,
    );
    const tile = getByTestId('cover-tile');
    expect(tile.className).not.toContain('aspect-square');
    expect(tile.style.containerType).toBe('size');
    expect(getByTestId('cover-initials').textContent).toBe('F');
    expect(queryByText('project')).toBeNull();
  });
});
