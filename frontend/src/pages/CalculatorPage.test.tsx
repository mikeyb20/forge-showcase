// Fix 4: the Assistant's calculator handoff (calculator_open). The page reads
// `?mode=…&expr=…`, checks each line with the SDK parser, fills in the ones that read and says
// which did not; the URL is then cleaned so the lines are added once.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { StrictMode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  CALC_MODE_KEY,
  CALC_STORAGE_KEY,
  GRAPH_STORAGE_KEY,
  calculatorHandoffRoute,
  parseGraph,
  parseScientific,
} from '@forge/sdk';
import { CalculatorPage } from './CalculatorPage.tsx';

vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

beforeEach(() => {
  localStorage.clear();
});

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname}{loc.search}</p>;
}

function GoTo({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button onClick={() => navigate(to)}>go</button>;
}

function renderAt(url: string, extra: ReactNode = null) {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[url]}>
        <CalculatorPage />
        <Where />
        {extra}
      </MemoryRouter>
    </StrictMode>,
  );
}

const graphTexts = () => parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY)).entries.map((e) => e.text);

describe('Fix 4: calculator handoff', () => {
  test('Fix 4: graph lines are plotted once; failed lines are named', () => {
    renderAt(calculatorHandoffRoute({ mode: 'graph', expressions: ['y = x^2', 'a*x + 1', 'sin('] }));
    const banner = within(screen.getByTestId('calculator-handoff'));
    expect(banner.getByText('From the Assistant: 2 lines added to the graph.')).toBeTruthy();
    expect(banner.getByText('sin(')).toBeTruthy();
    expect(banner.getByText(/Syntax/)).toBeTruthy();
    // StrictMode runs the effect twice: still added once.
    expect(graphTexts()).toEqual(['y = x^2', 'a*x + 1', '', '', '', '']);
    expect(parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY)).sliders?.map((s) => s.name)).toEqual(['a']);
    // Graph mode is on and shows the lines; the URL is clean.
    expect(screen.getByRole('button', { name: 'Graph' }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText('y1 =') as HTMLInputElement).value).toBe('y = x^2');
    expect((screen.getByLabelText('y2 =') as HTMLInputElement).value).toBe('a*x + 1');
    expect(screen.getByTestId('where').textContent).toBe('/calculator');
    expect(localStorage.getItem(CALC_MODE_KEY)).toBe('graph');
  });

  test('Fix 4: scientific lines run into the history', () => {
    renderAt(calculatorHandoffRoute({ mode: 'scientific', expressions: ['2+2', 'x = 3; x^2'] }));
    expect(screen.getByText('From the Assistant: 2 lines added to the history.')).toBeTruthy();
    const history = parseScientific(localStorage.getItem(CALC_STORAGE_KEY)).history;
    expect(history.map((h) => h.input)).toEqual(['2+2', 'x = 3; x^2']);
    expect(screen.getByRole('button', { name: 'Scientific' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('Fix 4: works when already on the calculator, and keeps the user\'s own graph', () => {
    localStorage.setItem(CALC_MODE_KEY, 'graph');
    renderAt('/calculator', <GoTo to={calculatorHandoffRoute({ mode: 'graph', expressions: ['cos(x)'] })} />);
    fireEvent.change(screen.getByLabelText('y1 ='), { target: { value: 'x/2' } });
    expect(screen.queryByTestId('calculator-handoff')).toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'go' }));
    });
    expect(screen.getByText('From the Assistant: 1 line added to the graph.')).toBeTruthy();
    expect((screen.getByLabelText('y1 =') as HTMLInputElement).value).toBe('cos(x)');
    expect((screen.getByLabelText('y2 =') as HTMLInputElement).value).toBe('x/2');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('calculator-handoff')).toBeNull();
  });

  test('Fix 4: nothing readable adds nothing', () => {
    renderAt(calculatorHandoffRoute({ mode: 'graph', expressions: ['sin(', 'x)'] }));
    expect(screen.getByText('From the Assistant: none of the lines could be read.')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Lines not added' })).getAllByRole('listitem')).toHaveLength(2);
    expect(graphTexts().every((t) => t === '')).toBe(true);
  });

  test('Fix 4: a plain /calculator visit shows no note', () => {
    renderAt('/calculator?foo=1');
    expect(screen.queryByTestId('calculator-handoff')).toBeNull();
  });
});
