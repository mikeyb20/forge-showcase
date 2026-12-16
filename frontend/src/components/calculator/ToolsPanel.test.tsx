import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { GRAPH_STORAGE_KEY, createMathSession, parseGraph } from '@forge/sdk';
import { ToolsPanel } from './ToolsPanel.tsx';
import { ScientificCalculator } from './ScientificCalculator.tsx';

vi.mock('../layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { CalculatorPage } from '../../pages/CalculatorPage.tsx';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

beforeEach(() => {
  localStorage.clear();
});

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function rows(label: string): Record<string, string> {
  const dl = screen.getByLabelText(label);
  const dts = within(dl).getAllByRole('term');
  const dds = within(dl).getAllByRole('definition');
  return Object.fromEntries(dts.map((t, i) => [t.textContent ?? '', dds[i]!.textContent ?? '']));
}

function tab(name: string) {
  fireEvent.click(within(screen.getByRole('group', { name: 'Tool' })).getByRole('button', { name }));
}

describe('ToolsPanel (M-30, F-24)', () => {
  test('lists: 1-var stats and a regression sent to the graph (AC-101)', () => {
    const send = vi.fn();
    render(<ToolsPanel session={createMathSession()} onSendToGraph={send} />);
    type('X list', '1, 2, 3, 4, 5, 6');
    type('Y list', '2.1\n3.9\n6.2\n7.8\n10.1\n12.2');
    fireEvent.click(screen.getByRole('button', { name: '1-var stats' }));
    expect(rows('Statistics')).toMatchObject({ n: '6', 'mean x̄': '3.5', Q1: '2', Q3: '5' });
    expect(screen.queryByRole('button', { name: 'Send to graph' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }));
    expect(rows('Statistics')).toMatchObject({ a: '2.02', b: '-0.02', 'y =': '2.02*x - 0.02' });
    fireEvent.click(screen.getByRole('button', { name: 'Send to graph' }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].fit.expression).toBe('2.02*x - 0.02');
  });

  test('lists: errors name the problem', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={() => {}} />);
    type('X list', '1, 2, oops(');
    fireEvent.click(screen.getByRole('button', { name: '1-var stats' }));
    expect(screen.getByRole('alert').textContent).toMatch(/Item 3/);
  });

  test('matrices: resize, determinant and solve (AC-102)', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={() => {}} />);
    tab('Matrices');
    type('A row 1 column 1', '1');
    type('A row 1 column 2', '2');
    type('A row 2 column 1', '3');
    type('A row 2 column 2', '4');
    fireEvent.click(screen.getByRole('button', { name: 'det A' }));
    expect(rows('Matrix result')).toEqual({ 'det A': '-2' });
    type('B row 1 column 1', '5');
    type('B row 2 column 1', '6');
    fireEvent.click(screen.getByRole('button', { name: 'Solve Ax = b' }));
    expect(rows('Matrix result')).toEqual({ x1: '-4', x2: '4.5' });
    fireEvent.change(screen.getByLabelText('A rows'), { target: { value: '3' } });
    expect(screen.getByLabelText('A row 3 column 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'det A' }));
    expect(screen.getByRole('alert').textContent).toMatch(/square/);
  });

  test('solver: equation and polynomial roots (AC-103)', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={() => {}} />);
    tab('Solver');
    type('Equation in x', 'x^2 = 2');
    type('Guess', '1');
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }));
    expect(rows('Solutions')).toEqual({ x: '1.41421356237' });
    type('Polynomial coefficients, highest power first (up to degree 6)', '1, 0, 4');
    fireEvent.click(screen.getByRole('button', { name: 'Roots' }));
    expect(rows('Solutions')).toEqual({ x1: '-2i', x2: '2i' });
  });

  test('calculus and number tools (AC-104, AC-106)', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={() => {}} />);
    tab('Calculus');
    fireEvent.change(screen.getByLabelText('Calculus tool'), { target: { value: 'integral' } });
    type('Expression in x', 'x^2');
    type('From', '0');
    type('To', '3');
    fireEvent.click(screen.getByRole('button', { name: 'Calculate' }));
    expect(rows('Calculus result')).toEqual({ '∫ from 0 to 3': '9' });
    tab('Numbers');
    type('Number or expression', '0.75');
    fireEvent.click(screen.getByRole('button', { name: 'Convert' }));
    expect(rows('Number facts')).toMatchObject({ fraction: '3/4' });
    type('Number or expression', '0xFF');
    fireEvent.click(screen.getByRole('button', { name: 'Convert' }));
    expect(rows('Number facts')).toMatchObject({ decimal: '255', binary: '0b11111111', 'prime factors': '3 × 5 × 17' });
  });
});

describe('Scientific mode complex numbers and More keys (AC-105 to AC-107)', () => {
  function typeLine(text: string) {
    const box = screen.getByLabelText('Expression');
    fireEvent.change(box, { target: { value: text } });
    fireEvent.submit(box.closest('form')!);
  }
  const lastOutput = () => {
    const items = within(screen.getByLabelText('History')).getAllByRole('listitem');
    return items[items.length - 1]!.textContent ?? '';
  };

  test('real mode errors, complex mode answers, polar display, stored', () => {
    const { unmount } = render(<ScientificCalculator />);
    typeLine('sqrt(-4)');
    expect(lastOutput()).toMatch(/Domain error/);
    fireEvent.click(screen.getByRole('button', { name: 'a+bi' }));
    typeLine('sqrt(-4)');
    expect(lastOutput()).toBe('sqrt(-4)2i');
    fireEvent.click(screen.getByRole('button', { name: 'r∠θ' }));
    typeLine('3+4i');
    expect(lastOutput()).toBe('3+4i5∠0.927295218002');
    unmount();
    render(<ScientificCalculator />);
    expect(screen.getByRole('button', { name: 'r∠θ' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the More key page inserts number and probability functions', () => {
    render(<ScientificCalculator />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'combinations: nCr(n, r)' }));
    const box = screen.getByLabelText('Expression') as HTMLInputElement;
    expect(box.value).toBe('nCr(');
    fireEvent.change(box, { target: { value: 'nCr(5, 2) + normcdf(0)' } });
    fireEvent.submit(box.closest('form')!);
    expect(lastOutput()).toBe('nCr(5, 2) + normcdf(0)10.5');
  });

  test('Send to graph opens graph mode with the curve and the points', () => {
    localStorage.setItem('forge_calculator_mode', 'scientific');
    render(<MemoryRouter><CalculatorPage /></MemoryRouter>);
    type('X list', '1, 2, 3');
    type('Y list', '3, 5, 7');
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to graph' }));
    expect(screen.getByRole('button', { name: 'Graph' })).toHaveAttribute('aria-pressed', 'true');
    expect((screen.getByLabelText('y1 =') as HTMLInputElement).value).toBe('2*x + 1');
    expect(screen.getByRole('button', { name: 'Clear points' })).toBeInTheDocument();
    expect(parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY)).scatter).toEqual({ xs: [1, 2, 3], ys: [3, 5, 7] });
    fireEvent.click(screen.getByRole('button', { name: 'Clear points' }));
    expect(screen.queryByRole('button', { name: 'Clear points' })).toBeNull();
  });
});

describe('Units tool (M-38)', () => {
  test('AC-190 converts with the pickers and puts the line in the input', () => {
    render(<ScientificCalculator />);
    tab('Units');
    fireEvent.click(within(screen.getByRole('group', { name: 'Unit category' })).getByRole('button', { name: 'Speed' }));
    type('Value', '60');
    fireEvent.change(screen.getByLabelText('From', { exact: true }), { target: { value: 'mph' } });
    fireEvent.change(screen.getByLabelText('To', { exact: true }), { target: { value: 'km/h' } });
    fireEvent.click(screen.getByRole('button', { name: 'Convert' }));
    expect(rows('Unit conversion')).toEqual({ Result: '96.56064 km/h', Line: '60 mph to km/h' });
    fireEvent.click(screen.getByRole('button', { name: 'Put in the line' }));
    expect((screen.getByLabelText('Expression') as HTMLInputElement).value).toBe('60 mph to km/h');
  });

  test('AC-190 a temperature and a units line in the calculator', () => {
    render(<ScientificCalculator />);
    tab('Units');
    fireEvent.click(within(screen.getByRole('group', { name: 'Unit category' })).getByRole('button', { name: 'Temperature' }));
    type('Value', '20');
    fireEvent.change(screen.getByLabelText('To', { exact: true }), { target: { value: '°F' } });
    fireEvent.click(screen.getByRole('button', { name: 'Convert' }));
    expect(rows('Unit conversion').Result).toBe('68 °F');
  });
});

describe('Stats tool (M-39)', () => {
  function pick(id: string) {
    fireEvent.change(screen.getByLabelText('Statistic'), { target: { value: id } });
  }

  test('AC-197 a t-test shows t, df, p and the decision at α', () => {
    render(<ScientificCalculator />);
    tab('Stats');
    pick('ttest');
    type('List', '5.1, 4.9, 5.6, 5.8, 6.0, 5.3, 5.5, 4.7, 5.9, 6.2');
    type('μ0', '5.2');
    fireEvent.change(screen.getByLabelText('Alternative'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(rows('Stats result')).toMatchObject({ t: '1.9188064472', df: '9', p: '0.0436115437706', 'at α = 0.05': 'Reject H₀' });
  });

  test('AC-197 ANOVA takes one group per line; an interval shows its bounds', () => {
    render(<ScientificCalculator />);
    tab('Stats');
    pick('anova');
    type('Groups (one per line)', '5.1, 4.9, 5.6, 5.8, 6.0, 5.3, 5.5, 4.7, 5.9, 6.2\n4.8, 4.4, 5.0, 5.2, 4.9, 4.6, 5.1, 4.3\n6.1, 6.4, 5.9, 6.8, 6.3, 6.0');
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(rows('Stats result')).toMatchObject({ F: '22.2319698601', 'df between': '2', 'df within': '21' });
    pick('propint');
    type('Successes x', '58');
    type('Trials n', '100');
    type('Level C', '0.99');
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(rows('Stats result')['99% CI']).toBe('(0.452867753422, 0.707132246578)');
  });

  test('AC-198 a box plot goes to the graph and can be cleared', () => {
    localStorage.setItem('forge_calculator_mode', 'scientific');
    render(<MemoryRouter><CalculatorPage /></MemoryRouter>);
    tab('Stats');
    pick('boxplot');
    type('List', '2, 4, 4, 4, 5, 5, 7, 9, 12, 30');
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }));
    expect(rows('Stats result')['outliers (1.5 × IQR)']).toBe('30');
    fireEvent.click(screen.getByRole('button', { name: 'Send to graph' }));
    expect(screen.getByRole('button', { name: 'Graph' })).toHaveAttribute('aria-pressed', 'true');
    expect(parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY)).statPlot).toMatchObject({ kind: 'box', box: { q1: 4, q3: 9, outliers: [30] } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear box plot' }));
    expect(screen.queryByRole('button', { name: 'Clear box plot' })).toBeNull();
  });
});

describe('ODE tool (M-41)', () => {
  test('AC-239 solves into a table and sends the slope field to the graph', () => {
    localStorage.setItem('forge_calculator_mode', 'scientific');
    render(<MemoryRouter><CalculatorPage /></MemoryRouter>);
    tab('ODE');
    type('y′ = f(x, y)', 'y');
    type('Steps', '2');
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }));
    const r = rows('ODE table');
    expect(Object.keys(r)).toEqual(['y(0)', 'y(0.5)', 'y(1)']);
    expect(Number(r['y(1)'])).toBeCloseTo(Math.E, 9);
    fireEvent.click(screen.getByRole('button', { name: 'Send to graph' }));
    expect(screen.getByRole('button', { name: 'Graph' })).toHaveAttribute('aria-pressed', 'true');
    expect(parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY)).entries[0]!.text).toBe("y' = y; (0, 1)");
  });

  test('AC-240 an ODE error is named', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={vi.fn()} />);
    tab('ODE');
    type('y′ = f(x, y)', 'y^2');
    type('to x1', '2');
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }));
    expect(screen.getByRole('alert').textContent).toMatch(/blows up near x = 1/);
  });
});

describe('Finance tool (M-43)', () => {
  test('AC-251 TVM solves and fills the blank field', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={vi.fn()} />);
    tab('Finance');
    type('N', '300');
    type('I%', '5');
    type('PV', '250000');
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }));
    expect(rows('Finance result')['PMT (solved)']).toBe('-1461.47510377');
    expect(screen.getByLabelText('PMT')).toHaveValue('-1461.47510377');
  });

  test('AC-251 cash flows and an amortization table', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={vi.fn()} />);
    tab('Finance');
    fireEvent.click(screen.getByRole('button', { name: 'Cash flows' }));
    type('Rate % per period', '8');
    type('CF0', '-10000');
    type('Later flows', '3000, 4200, 6800');
    fireEvent.click(screen.getByRole('button', { name: 'NPV and IRR' }));
    expect(rows('Finance result')).toEqual({ NPV: '1776.66006198', 'IRR %': '16.3405600689' });
    fireEvent.click(screen.getByRole('button', { name: 'Amortization' }));
    type('I%', '6');
    type('PV', '10000');
    type('PMT', '-304.21937451555715');
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(within(screen.getByLabelText('Amortization table')).getAllByRole('row')).toHaveLength(13);
    expect(rows('Finance result')['Balance after 12']).toBe('6864.06104926');
  });

  test('AC-252 a finance error is named', () => {
    render(<ToolsPanel session={createMathSession()} onSendToGraph={vi.fn()} />);
    tab('Finance');
    type('N', '10');
    type('PV', '1000');
    type('PMT', '100');
    type('FV', '100');
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }));
    expect(screen.getByRole('alert').textContent).toMatch(/No interest rate solves it/);
  });
});
