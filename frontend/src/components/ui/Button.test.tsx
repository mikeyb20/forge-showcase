import { render } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Button } from './Button.tsx';

describe('Button', () => {
  test('renders children and the primary variant by default', () => {
    const { getByRole } = render(<Button>Go</Button>);
    const btn = getByRole('button', { name: 'Go' });
    expect(btn).toBeTruthy();
    expect(btn.className).toContain('bg-accent');
  });

  test('loading disables the button', () => {
    const { getByRole } = render(<Button loading>Go</Button>);
    expect((getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  });

  test('secondary variant uses the surface-tertiary class', () => {
    const { getByRole } = render(<Button variant="secondary">X</Button>);
    expect(getByRole('button').className).toContain('bg-surface-tertiary');
  });

  test('fix item 52: tonal variant uses the tonal fill and on-tonal text', () => {
    const { getByRole } = render(<Button variant="tonal">Add widget</Button>);
    const cls = getByRole('button').className;
    expect(cls).toContain('bg-tonal');
    expect(cls).toContain('hover:bg-tonal-hover');
    expect(cls).toContain('text-on-tonal');
    expect(cls).toContain('ring-tonal-border'); // inset ring: same size as a primary button
    expect(cls).not.toContain('bg-accent');
  });

  test('fix item 52: tonal keeps the shared shape, so it lines up with primary', () => {
    const { getAllByRole } = render(
      <>
        <Button>Save</Button>
        <Button variant="tonal">Cancel</Button>
      </>,
    );
    const [a, b] = getAllByRole('button');
    for (const c of ['inline-flex', 'px-4', 'py-2', 'rounded-md']) {
      expect(a.className).toContain(c);
      expect(b.className).toContain(c);
    }
  });
});
