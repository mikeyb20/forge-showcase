import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { CALC_MODE_KEY, CALC_STORAGE_KEY } from '@forge/sdk';
import { ScientificCalculator } from './ScientificCalculator.tsx';

vi.mock('../layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { CalculatorPage } from '../../pages/CalculatorPage.tsx';

function typeLine(text: string) {
  const box = screen.getByLabelText('Expression');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.submit(box.closest('form')!);
}

function historyItems(): string[] {
  return within(screen.getByLabelText('History'))
    .getAllByRole('listitem')
    .map((li) => li.textContent ?? '')
    .filter((t) => t !== '');
}

beforeEach(() => {
  localStorage.clear();
});

describe('ScientificCalculator (F-22, AC-90, AC-92)', () => {
  test('evaluates typed lines with the SDK engine and lists them', () => {
    render(<ScientificCalculator />);
    typeLine('2+3*4');
    typeLine('a = 5');
    typeLine('f(x) = x^2 + 1');
    typeLine('f(a)');
    typeLine('1/0');
    expect(historyItems()).toEqual([
      '2+3*414',
      'a = 5a = 5',
      'f(x) = x^2 + 1f(x) = x^2 + 1',
      'f(a)26',
      '1/0Divide by zero: Cannot divide by 0',
    ]);
    const vars = within(screen.getByLabelText('Variables'));
    expect(vars.getByText('a = 5')).toBeInTheDocument();
    expect(vars.getByText('f(x) = x^2 + 1')).toBeInTheDocument();
    expect(vars.getByText('ans = 26')).toBeInTheDocument();
  });

  test('AC-168 Exact / Decimal switch shows fractions, roots and π, and is remembered', () => {
    render(<ScientificCalculator />);
    const group = screen.getByRole('group', { name: 'Answer form' });
    fireEvent.click(within(group).getByRole('button', { name: 'Exact' }));
    typeLine('1/3 + 1/6');
    typeLine('sqrt(8)');
    typeLine('diff(x^3, x)');
    const items = historyItems();
    expect(items[0]).toContain('1/2');
    expect(items[1]).toContain('2√2');
    expect(items[2]).toContain('3x^2');
    expect(JSON.parse(localStorage.getItem(CALC_STORAGE_KEY)!).exact).toBe(true);
    fireEvent.click(within(group).getByRole('button', { name: 'Decimal' }));
    typeLine('1/4');
    expect(historyItems()[3]).toContain('0.25');
  });

  test('DEG/RAD switch changes trig results', () => {
    render(<ScientificCalculator />);
    typeLine('sin(90)');
    fireEvent.click(screen.getByRole('button', { name: 'DEG' }));
    expect(screen.getByRole('button', { name: 'DEG' })).toHaveAttribute('aria-pressed', 'true');
    typeLine('sin(90)');
    expect(historyItems()).toEqual(['sin(90)0.893996663601', 'sin(90)1']);
  });

  test('function keys insert at the cursor', () => {
    render(<ScientificCalculator />);
    const box = screen.getByLabelText('Expression') as HTMLInputElement;
    fireEvent.change(box, { target: { value: '2' } });
    box.setSelectionRange(1, 1);
    fireEvent.click(screen.getByRole('button', { name: 'square root' }));
    expect(box.value).toBe('2sqrt(');
    fireEvent.change(box, { target: { value: '2sqrt(9)' } });
    fireEvent.submit(box.closest('form')!);
    expect(historyItems()).toEqual(['2sqrt(9)6']);
  });

  test('a history line can be re-used and edited; a result can be inserted', () => {
    render(<ScientificCalculator />);
    typeLine('3*4');
    fireEvent.click(screen.getByRole('button', { name: 'Edit 3*4' }));
    const box = screen.getByLabelText('Expression') as HTMLInputElement;
    expect(box.value).toBe('3*4');
    fireEvent.change(box, { target: { value: '3*5' } });
    fireEvent.submit(box.closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'Insert 15' }));
    expect(box.value).toBe('15');
  });

  test('arrow keys step through earlier lines', () => {
    render(<ScientificCalculator />);
    typeLine('1+1');
    typeLine('2+2');
    const box = screen.getByLabelText('Expression') as HTMLInputElement;
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.value).toBe('2+2');
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.value).toBe('1+1');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box.value).toBe('2+2');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box.value).toBe('');
  });

  test('history, variables and angle survive a reload (AC-90)', () => {
    const first = render(<ScientificCalculator />);
    typeLine('k = 7');
    fireEvent.click(screen.getByRole('button', { name: 'DEG' }));
    first.unmount();
    expect(localStorage.getItem(CALC_STORAGE_KEY)).toContain('"k":7');
    render(<ScientificCalculator />);
    expect(historyItems()).toEqual(['k = 7k = 7']);
    expect(screen.getByRole('button', { name: 'DEG' })).toHaveAttribute('aria-pressed', 'true');
    typeLine('k*2');
    expect(historyItems().at(-1)).toBe('k*214');
  });

  test('clear history keeps memory; clear memory keeps history', () => {
    render(<ScientificCalculator />);
    typeLine('m = 2');
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(historyItems()[0]).toMatch(/^Type a line/);
    typeLine('m + 1');
    expect(historyItems()).toEqual(['m + 13']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear memory' }));
    expect(screen.getByText(/^No variables yet/)).toBeInTheDocument();
    expect(historyItems()).toEqual(['m + 13']);
  });

  test('corrupt stored data starts fresh instead of crashing', () => {
    localStorage.setItem(CALC_STORAGE_KEY, '{oops');
    render(<ScientificCalculator />);
    expect(historyItems()[0]).toMatch(/^Type a line/);
  });
});

describe('CalculatorPage mode switch', () => {
  test('opens in Basic with the old keypad, switches to Scientific and remembers it', () => {
    const page = render(<MemoryRouter><CalculatorPage /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Basic' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '7' }));
    fireEvent.click(screen.getByRole('button', { name: '×' }));
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    fireEvent.click(screen.getByRole('button', { name: '=' }));
    expect(screen.getByText('42')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Scientific' }));
    expect(screen.getByLabelText('Expression')).toBeInTheDocument();
    expect(localStorage.getItem(CALC_MODE_KEY)).toBe('scientific');
    page.unmount();

    render(<MemoryRouter><CalculatorPage /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Scientific' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('basic-mode keyboard shortcuts do not fire while typing in scientific mode', () => {
    render(<MemoryRouter><CalculatorPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Scientific' }));
    const box = screen.getByLabelText('Expression') as HTMLInputElement;
    fireEvent.change(box, { target: { value: '12' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(box.value).toBe('12');
  });
});

describe('Calculator layout (fix list 69)', () => {
  test('fix 69: history and memory sit together in the side panel, the entry line outside it', () => {
    render(<ScientificCalculator />);
    typeLine('a = 5');
    const side = screen.getByTestId('calculator-side-panel');
    expect(side.className).toContain('lg:flex');
    expect(within(side).getByLabelText('History')).toBeInTheDocument();
    expect(within(side).getByLabelText('Variables')).toBeInTheDocument();
    expect(within(side).queryByLabelText('Expression')).toBeNull();
    // Narrow screens: history first, then entry + keys, modes, memory.
    expect(within(side).getByLabelText('History').closest('.order-1')).not.toBeNull();
    expect(screen.getByLabelText('Expression').closest('.order-2')).not.toBeNull();
  });

  test('fix 69: operator keys and the chosen modes are tonal; = is the one filled key', () => {
    render(<ScientificCalculator />);
    expect(screen.getByRole('button', { name: 'square' }).className).toContain('bg-tonal');
    expect(screen.getByRole('button', { name: 'sine' }).className).not.toContain('bg-tonal');
    const angle = within(screen.getByRole('group', { name: 'Angle mode' }));
    const pressed = angle.getAllByRole('button').find((b) => b.getAttribute('aria-pressed') === 'true')!;
    expect(pressed.className).toContain('bg-tonal');
    expect(screen.getByRole('button', { name: 'Calculate' }).className).toContain('bg-accent');
    // The Tools panel below is not part of this change; count the calculator itself.
    const grid = screen.getByTestId('calculator-side-panel').parentElement!;
    const filled = within(grid).getAllByRole('button').filter((b) => /(^| )bg-accent( |$)/.test(b.className));
    expect(filled).toHaveLength(1);
  });

  test('fix 69: page uses the wide layout for scientific; basic operator keys are tonal', () => {
    localStorage.setItem(CALC_MODE_KEY, 'basic');
    render(
      <MemoryRouter>
        <CalculatorPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: '+' }).className).toContain('bg-tonal');
    expect(screen.getByRole('button', { name: '=' }).className).toContain('bg-accent');
    fireEvent.click(screen.getByRole('button', { name: 'Scientific' }));
    expect(screen.getByRole('button', { name: 'Scientific' }).className).toContain('bg-tonal');
    expect(screen.getByLabelText('Expression').closest('.max-w-7xl')).not.toBeNull();
  });
});

