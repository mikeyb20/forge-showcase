import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  CALC_STORAGE_KEY,
  GRAPH_STORAGE_KEY,
  parseGraph,
  createScientificState,
  runScientificLine,
  serializeScientific,
} from '@forge/sdk';
import { GraphPanel } from './GraphPanel.tsx';

vi.mock('../layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { CalculatorPage } from '../../pages/CalculatorPage.tsx';

beforeAll(() => {
  // jsdom has no canvas: return null quietly so drawing is skipped (the SDK sampling is tested there).
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

beforeEach(() => {
  localStorage.clear();
});

function setFn(k: number, text: string) {
  fireEvent.change(screen.getByLabelText(`y${k} =`), { target: { value: text } });
}

function results(): string[] {
  return within(screen.getByLabelText('Results'))
    .getAllByRole('listitem')
    .map((li) => li.textContent ?? '');
}

function windowField(k: 'xMin' | 'xMax' | 'yMin' | 'yMax'): string {
  return (screen.getByLabelText(k) as HTMLInputElement).value;
}

function analyse(tool: string, extra: Record<string, string> = {}) {
  fireEvent.change(screen.getByLabelText('Analyse tool'), { target: { value: tool } });
  for (const [label, value] of Object.entries(extra)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
}

describe('GraphPanel (F-23)', () => {
  test('AC-93: up to 6 functions with their own show/hide; errors per line', () => {
    render(<GraphPanel />);
    for (let k = 1; k <= 6; k++) expect(screen.getByLabelText(`y${k} =`)).toBeInTheDocument();
    setFn(1, 'sin(x)');
    setFn(2, 'x +');
    expect(screen.getByText('Unexpected end of line')).toBeInTheDocument();
    const show = screen.getByLabelText('Show y1 =') as HTMLInputElement;
    expect(show.checked).toBe(true);
    fireEvent.click(show);
    expect(show.checked).toBe(false);
  });

  test('AC-97: zeros, minimum, maximum of x^3 - 2x inside the window', () => {
    render(<GraphPanel />);
    setFn(1, 'x^3 - 2x');
    analyse('zero');
    expect(results()).toEqual([
      'y1 zero: x = -1.4142136, y = 0',
      'y1 zero: x = 0, y = 0',
      'y1 zero: x = 1.4142136, y = 0',
    ]);
    analyse('min');
    // Golden-section search pins x to about 1e-8 (a minimum is flat); y is exact to display.
    expect(results()).toHaveLength(1);
    expect(results()[0]).toMatch(/^y1 minimum: x = 0\.816496(5|6)\d*, y = -1\.0886621$/);
    analyse('max');
    expect(results()[0]).toMatch(/^y1 maximum: x = -0\.816496(5|6)\d*, y = 1\.0886621$/);
  });

  test('AC-97: intersection, value, slope and area', () => {
    render(<GraphPanel />);
    setFn(1, 'x^2');
    setFn(2, 'x + 2');
    analyse('intersect');
    fireEvent.change(screen.getByLabelText('Second curve'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(results()).toEqual(['y1 meets y2: x = -1, y = 1', 'y1 meets y2: x = 2, y = 4']);
    analyse('value', { x: '3' });
    expect(results()).toEqual(['y1 value: x = 3, y = 9']);
    analyse('slope', { x: '3' });
    expect(results()).toEqual(['y1 slope at x = 3: 6']);
    analyse('area', { a: '0', b: '3' });
    expect(results()).toEqual(['y1 area from 0 to 3: 9']);
    analyse('area', { a: '-1', b: 'pi' }); // fields take expressions
    expect(results()[0]).toMatch(/^y1 area from -1 to 3.1415927: 10.6687/);
  });

  test('AC-98: table view from a start by a step', () => {
    render(<GraphPanel />);
    setFn(1, 'x^2');
    setFn(2, '1/x');
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    fireEvent.change(screen.getByLabelText('Table start'), { target: { value: '-1' } });
    fireEvent.change(screen.getByLabelText('Table step'), { target: { value: '0.5' } });
    const rows = within(screen.getByLabelText('Table')).getAllByRole('row');
    expect(rows[0]!.textContent).toBe('xy1y2');
    expect(rows.slice(1, 5).map((r) => r.textContent)).toEqual(['-11-1', '-0.50.25-2', '00undefined', '0.50.252']);
    expect(rows).toHaveLength(21);
  });

  test('AC-94: typed window, zoom buttons and reset', () => {
    render(<GraphPanel />);
    fireEvent.change(screen.getByLabelText('xMin'), { target: { value: '-2pi' } });
    fireEvent.change(screen.getByLabelText('xMax'), { target: { value: '2pi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply window' }));
    expect(windowField('xMin')).toBe('-6.2831853');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(windowField('yMax')).toBe('5');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(windowField('yMax')).toBe('20');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(windowField('xMin')).toBe('-10');
    // A bad window is refused.
    fireEvent.change(screen.getByLabelText('xMax'), { target: { value: '-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply window' }));
    expect(windowField('xMax')).toBe('-20'); // field keeps what was typed
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(windowField('xMax')).toBe('5'); // the graph kept the last good window
  });

  test('AC-94: drag pans, wheel zooms, two-finger pinch zooms', () => {
    render(<GraphPanel />);
    const canvas = screen.getByRole('img');
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 164, clientY: 100 }); // 64 px of 640 = 2 units
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 164, clientY: 100 });
    expect(windowField('xMin')).toBe('-12');
    expect(windowField('xMax')).toBe('8');

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.wheel(canvas, { deltaY: -500, clientX: 320, clientY: 210 }); // centre, zoom in
    expect(Number(windowField('xMax'))).toBeLessThan(10);
    expect(Number(windowField('xMin'))).toBeCloseTo(-Number(windowField('xMax')), 6);

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 220, clientY: 210 });
    fireEvent.pointerDown(canvas, { pointerId: 2, clientX: 420, clientY: 210 });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 620, clientY: 210 }); // fingers twice as far apart
    // Zoomed 2x about the fingers' midpoint (420 px -> x = 3.125).
    expect(windowField('xMin')).toBe('-3.4375');
    expect(windowField('xMax')).toBe('6.5625');
  });

  test('AC-96: trace shows x and y on the chosen curve', () => {
    render(<GraphPanel />);
    setFn(1, 'x^2');
    fireEvent.click(screen.getByRole('button', { name: 'Trace' }));
    const canvas = screen.getByRole('img');
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 416, clientY: 10 }); // x = 3
    expect(screen.getByLabelText('Trace')).toHaveTextContent('y1: x = 3, y = 9');
    fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    expect(screen.getByLabelText('Trace')).toHaveTextContent('y1: x = 3.03125, y = 9.1884766');
  });

  test('AC-99: parametric and polar kinds', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Parametric' }));
    expect(screen.getByLabelText('x1(t) =')).toBeInTheDocument();
    expect(screen.getByLabelText('y1(t) =')).toBeInTheDocument();
    expect((screen.getByLabelText('t max') as HTMLInputElement).value).toBe('6.2831853');
    fireEvent.click(screen.getByRole('button', { name: 'Polar' }));
    fireEvent.change(screen.getByLabelText('r1 ='), { target: { value: 'cos(3theta)' } });
    expect(screen.queryByText(/not defined/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('θ min')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Trace' })).not.toBeInTheDocument();
  });

  test('graphs variables and functions from the scientific session; state survives a reload', () => {
    let s = createScientificState();
    s = runScientificLine(s, 'f(x) = x^2 - 4');
    localStorage.setItem(CALC_STORAGE_KEY, serializeScientific(s));
    const first = render(<GraphPanel />);
    setFn(1, 'f(x)');
    analyse('zero');
    expect(results()).toEqual(['y1 zero: x = -2, y = 0', 'y1 zero: x = 2, y = 0']);
    first.unmount();
    expect(localStorage.getItem(GRAPH_STORAGE_KEY)).toContain('f(x)');
    render(<GraphPanel />);
    expect((screen.getByLabelText('y1 =') as HTMLInputElement).value).toBe('f(x)');
  });
});

describe('CalculatorPage graph mode', () => {
  test('Graph is the third mode', () => {
    render(<MemoryRouter><CalculatorPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Graph' }));
    expect(screen.getByLabelText('y1 =')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Graph' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Graphing 2 (M-40)', () => {
  test('AC-229 AC-230 AC-232 implicit curves, inequalities and points are accepted', () => {
    render(<GraphPanel />);
    setFn(1, 'x^2 + y^2 = 9');
    setFn(2, 'y > x^2');
    setFn(3, '[(1, 2), (3, 4)]');
    expect(screen.queryByText(/not defined|Syntax/)).toBeNull();
    const stored = JSON.parse(localStorage.getItem(GRAPH_STORAGE_KEY)!) as { entries: { text: string }[] };
    expect(stored.entries.slice(0, 3).map((e) => e.text)).toEqual(['x^2 + y^2 = 9', 'y > x^2', '[(1, 2), (3, 4)]']);
  });

  test('AC-231 a free name gets a slider; moving it is stored with the graph', () => {
    render(<GraphPanel />);
    setFn(1, 'a*x + b');
    const sliders = within(screen.getByLabelText('Sliders'));
    expect(sliders.getByLabelText('Slider a')).toBeInTheDocument();
    expect(sliders.getByLabelText('Slider b')).toBeInTheDocument();
    fireEvent.change(sliders.getByLabelText('Slider a'), { target: { value: '2.5' } });
    const stored = JSON.parse(localStorage.getItem(GRAPH_STORAGE_KEY)!) as { sliders: { name: string; value: number }[] };
    expect(stored.sliders.find((s) => s.name === 'a')!.value).toBe(2.5);
    setFn(1, 'x');
    expect(screen.queryByLabelText('Sliders')).toBeNull();
  });
});

describe('Graphing 2 part 2 (M-40)', () => {
  test('AC-253 derivative toggle and a tangent at a slider x, with its slope', () => {
    render(<GraphPanel />);
    setFn(1, 'x^2');
    fireEvent.click(screen.getByLabelText('Derivative of y1'));
    fireEvent.change(screen.getByLabelText('Tangent x for y1'), { target: { value: 'c' } });
    expect(within(screen.getByLabelText('Sliders')).getByLabelText('Slider c')).toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem(GRAPH_STORAGE_KEY)!) as { entries: { derivative?: boolean; tangentAt?: string }[] };
    expect(stored.entries[0]).toMatchObject({ derivative: true, tangentAt: 'c' });
    fireEvent.change(screen.getByLabelText('Tangent x for y1'), { target: { value: 'sqrt(-1)' } });
    expect(screen.getByText(/sqrt|Domain|number|complex/i, { selector: 'span' })).toBeInTheDocument();
  });

  test('AC-254 a sequence lists its terms in the table view', () => {
    render(<GraphPanel />);
    setFn(1, 'u(n) = u(n-1) + 2; u(1) = 3');
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    const table = screen.getByLabelText('Sequence terms');
    const firstRow = within(table).getAllByRole('row')[1]!;
    expect(firstRow.textContent).toBe('13');
    fireEvent.change(screen.getByLabelText('Sequence n to'), { target: { value: '5' } });
    fireEvent.blur(screen.getByLabelText('Sequence n to'));
    expect(within(screen.getByLabelText('Sequence terms')).getAllByRole('row')).toHaveLength(6);
  });
});

describe('ODEs on the graph (M-41)', () => {
  test("AC-237 AC-238 a slope field y' = … with a start point and a slider", () => {
    render(<GraphPanel />);
    setFn(1, "y' = a y; (0, 1)");
    setFn(2, 'dy/dx = x - y');
    expect(screen.queryByText(/not defined|Syntax|should look/)).toBeNull();
    const sliders = within(screen.getByLabelText('Sliders'));
    expect(sliders.getByLabelText('Slider a')).toBeInTheDocument();
    expect(sliders.queryByLabelText('Slider y')).toBeNull();
  });

  test('AC-238 a bad start point is named on its line', () => {
    render(<GraphPanel />);
    setFn(1, "y' = x; 1, 2");
    expect(screen.getByText(/starting points like \(0, 1\)/)).toBeInTheDocument();
  });
});

describe('3D graphs (M-42)', () => {
  test('AC-241 AC-243 the 3D kind takes surfaces, parametric surfaces and curves; errors are named', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    fireEvent.change(screen.getByLabelText('3D entry 1'), { target: { value: 'z = sin(x) cos(y)' } });
    fireEvent.change(screen.getByLabelText('3D entry 2'), { target: { value: '(3cos(u)sin(v), 3sin(u)sin(v), 3cos(v))' } });
    fireEvent.change(screen.getByLabelText('3D entry 3'), { target: { value: '(t, u, 1)' } });
    expect(screen.getByRole('alert').textContent).toMatch(/not both/);
    expect(screen.getByLabelText(/3D graph\. Drag/)).toBeInTheDocument();
  });

  test('AC-242 AC-245 ranges, zoom and view are stored; 2D entries are kept', () => {
    render(<GraphPanel />);
    setFn(1, 'x^2');
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    fireEvent.change(screen.getByLabelText('zMax'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply box' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    let g = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
    expect(g.kind).toBe('3d');
    expect(g.space?.range.zMax).toBe(2);
    expect(g.space?.view.zoom).toBeCloseTo(1.25, 9);
    fireEvent.change(screen.getByLabelText('zMin'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply box' }));
    expect(screen.getByRole('alert').textContent).toMatch(/min must be below/);
    fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
    fireEvent.click(screen.getByRole('button', { name: 'y = f(x)' }));
    g = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
    expect(g.entries[0]!.text).toBe('x^2');
    expect(g.space?.view.zoom).toBe(1);
  });

  test('AC-244 a free name in a 3D entry gets a slider', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    fireEvent.change(screen.getByLabelText('3D entry 1'), { target: { value: 'z = a x^2' } });
    expect(within(screen.getByLabelText('Sliders')).getByLabelText('Slider a')).toBeInTheDocument();
  });
});

describe('round 2 item 23 step 5a: a fourth value (AC-267, AC-268, AC-270, AC-272)', () => {
  test('▶ plays a slider: the value moves, ❚❚ stops it, and hiding the tab stops it', () => {
    vi.useFakeTimers();
    try {
      render(<GraphPanel />);
      setFn(1, 'a x');
      const slider = () => screen.getByLabelText('Slider a') as HTMLInputElement;
      expect(slider().value).toBe('1');
      fireEvent.click(screen.getByRole('button', { name: 'Play a' }));
      act(() => {
        vi.advanceTimersByTime(500);
      });
      const moved = Number(slider().value);
      expect(moved).toBeGreaterThan(1);
      fireEvent.click(screen.getByRole('button', { name: 'Pause a' }));
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(Number(slider().value)).toBe(moved);
      fireEvent.click(screen.getByRole('button', { name: 'Play a' }));
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(screen.getByRole('button', { name: 'Play a' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      vi.useRealTimers();
    }
  });

  test('play speed scales the sweep', () => {
    vi.useFakeTimers();
    try {
      render(<GraphPanel />);
      setFn(1, 'a x');
      fireEvent.change(screen.getByLabelText('Play speed'), { target: { value: '4' } });
      fireEvent.click(screen.getByRole('button', { name: 'Play a' }));
      act(() => {
        vi.advanceTimersByTime(200);
      });
      // 4× speed: 20 units per second, so about 4 in 200 ms (less the first frame).
      expect(Number((screen.getByLabelText('Slider a') as HTMLInputElement).value)).toBeGreaterThan(3.5);
    } finally {
      vi.useRealTimers();
    }
  });

  test('3D: colour by a second expression is saved, shows a key, and a bad one is named', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    fireEvent.change(screen.getByLabelText('3D entry 1'), { target: { value: 'z = x y / 5' } });
    fireEvent.change(screen.getByLabelText('Colour 3D entry 1 by'), { target: { value: 'x + y' } });
    expect(within(screen.getByLabelText('Colour key')).getByText(/^[−-]10$/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Colour map 1'), { target: { value: 'wheel' } });
    const g = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
    expect(g.space!.entries[0]).toMatchObject({ color: 'x + y', colorMap: 'wheel' });
    fireEvent.change(screen.getByLabelText('Colour 3D entry 1 by'), { target: { value: 'x +' } });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  test('3D examples: the complex preset fills a blank entry, colours by angle and shows its hint', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    fireEvent.change(screen.getByLabelText('3D examples'), { target: { value: '0' } });
    expect((screen.getByLabelText('3D entry 1') as HTMLInputElement).value).toBe('w = (z^2 - 1)/(z^2 + 1)');
    expect(screen.getByText('Height |w|, colour the angle of w')).toBeInTheDocument();
    expect(within(screen.getByLabelText('Colour key')).getByText('angle of entry 1', { exact: false })).toBeInTheDocument();
    expect(screen.getByText(/colours turn once round each zero and pole/)).toBeInTheDocument();
    // The ripple preset brings its slider, ready to play.
    fireEvent.change(screen.getByLabelText('3D examples'), { target: { value: '2' } });
    expect(screen.getByRole('button', { name: 'Play a' })).toBeInTheDocument();
  });
});

describe('round 2 item 23 step 5b: 4D shapes (AC-274, AC-276 to AC-279)', () => {
  test('the 4D kind takes (x, y, z, w) entries, names errors and saves a versioned 4D graph', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: '4D' }));
    fireEvent.change(screen.getByLabelText('4D entry 1'), { target: { value: '(cos(u), sin(u), cos(v), sin(v))' } });
    fireEvent.change(screen.getByLabelText('4D entry 2'), { target: { value: '(1, 2, 3)' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/\(x, y, z, w\)/);
    expect(screen.getByLabelText(/3D graph\. Drag/)).toBeInTheDocument();
    const g = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
    expect(g.kind).toBe('4d');
    expect(g.hyper!.version).toBe(1);
    expect(g.hyper!.entries[0]!.text).toBe('(cos(u), sin(u), cos(v), sin(v))');
  });

  test('gallery, turn sliders, projection switch and colour by w are saved', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: '4D' }));
    fireEvent.change(screen.getByLabelText('4D gallery'), { target: { value: '0' } });
    expect((screen.getByLabelText('4D entry 1') as HTMLInputElement).value).toBe('tesseract');
    expect(screen.getByText(/cube of cubes/)).toBeInTheDocument();
    expect(within(screen.getByLabelText('Colour key')).getByText(/w of entry 1/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Turn zw'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Stereographic' }));
    fireEvent.click(screen.getByLabelText('Colour by w'));
    const g = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
    expect(g.hyper).toMatchObject({ projection: 'stereographic', colorByW: false, rotation: { xw: 20, yw: 10, zw: 45 } });
    expect(screen.queryByLabelText('Colour key')).toBeNull();
  });

  test('auto-turn moves the w turns; stop and a hidden tab stop it', () => {
    vi.useFakeTimers();
    try {
      render(<GraphPanel />);
      fireEvent.click(screen.getByRole('button', { name: '4D' }));
      fireEvent.click(screen.getByRole('button', { name: '▶ Auto-turn' }));
      act(() => {
        vi.advanceTimersByTime(500);
      });
      const xw = Number((screen.getByLabelText('Turn xw') as HTMLInputElement).value);
      expect(xw).toBeGreaterThan(5);
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(screen.getByRole('button', { name: '▶ Auto-turn' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      vi.useRealTimers();
    }
  });

  test('a free name in a 4D entry gets a slider; switching back to 3D keeps both graphs', () => {
    render(<GraphPanel />);
    fireEvent.click(screen.getByRole('button', { name: '4D' }));
    fireEvent.change(screen.getByLabelText('4D entry 1'), { target: { value: '(cos(u), sin(u), k cos(v), sin(v))' } });
    expect(within(screen.getByLabelText('Sliders')).getByLabelText('Slider k')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    fireEvent.change(screen.getByLabelText('3D entry 1'), { target: { value: 'z = x' } });
    const g = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
    expect(g.hyper!.entries[0]!.text).toContain('k cos(v)');
    expect(g.space!.entries[0]!.text).toBe('z = x');
  });
});
