import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { TagInput } from './TagInput.tsx';

function Harness({ start = [] as string[] }) {
  const [tags, setTags] = useState(start);
  return (
    <>
      <TagInput tags={tags} onChange={setTags} known={['backend', 'cpp', 'rust']} />
      <output data-testid="out">{tags.join('|')}</output>
    </>
  );
}

describe('TagInput (AC-10)', () => {
  test('Enter and comma add trimmed names; case twins are skipped', () => {
    render(<Harness start={['Rust']} />);
    const box = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.change(box, { target: { value: '  web ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'rust,cli,' } });
    expect(screen.getByTestId('out').textContent).toBe('Rust|web|cli');
  });

  test('remove buttons, Backspace on an empty box, and blur commits', () => {
    render(<Harness start={['a', 'b']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag a' }));
    const box = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.keyDown(box, { key: 'Backspace' });
    expect(screen.getByTestId('out').textContent).toBe('');
    fireEvent.change(box, { target: { value: 'kept' } });
    fireEvent.blur(box);
    expect(screen.getByTestId('out').textContent).toBe('kept');
  });

  test('a name over 64 characters is refused with a reason', () => {
    render(<Harness />);
    const box = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.change(box, { target: { value: 'x'.repeat(65) } });
    expect(screen.getByRole('alert').textContent).toMatch(/at most 64/);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByTestId('out').textContent).toBe('');
  });

  test('suggests known tags not yet picked', () => {
    const { container } = render(<Harness start={['cpp']} />);
    const box = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.change(box, { target: { value: 'c' } });
    const opts = [...container.querySelectorAll('datalist option')].map((o) => o.getAttribute('value'));
    expect(opts).toEqual(['backend']);
  });
});
