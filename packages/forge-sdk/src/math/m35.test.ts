// M-35 (F-39, AC-168 to AC-173): exact answers, expand, simplify and diff. Symbolic answers
// are checked against mathjs (test-only, D-44): mathjs.derivative and mathjs.simplify agree
// with ours at 50 random points, and our text is valid input again (NF-13).

import { derivative as mjDerivative, evaluate as mjEvaluate, simplify as mjSimplify } from 'mathjs';
import { describe, expect, it } from 'vitest';
import { calculate } from './calculate';
import { compileFunction } from './compile';
import { createMathSession, evaluateLine, evaluateMath } from './evaluate';
import { createScientificState, parseScientific, runScientificLine, serializeScientific, setScientificExact } from './history';
import { q, qFromNumber, qFromStored, qToNumber, extractRoot } from './rational';

function exact(src: string, angle: 'rad' | 'deg' = 'rad'): string {
  const r = calculate(src, { exact: true, angle });
  if (!r.ok) throw new Error(`${src}: ${r.error.message}`);
  return r.text;
}

function sym(src: string): string {
  const r = calculate(src);
  if (!r.ok) throw new Error(`${src}: ${r.error.message}`);
  return r.text;
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Our text, parsed again by our engine, against a mathjs expression at random x. */
function agreeAt(ours: string, theirs: (x: number) => number, lo: number, hi: number, seed: number): void {
  const f = compileFunction(ours);
  if (!f.ok) throw new Error(`${ours}: ${f.error.message}`);
  const r = rng(seed);
  let checked = 0;
  for (let k = 0; k < 50; k++) {
    const x = lo + (hi - lo) * r();
    const a = f.value(x);
    const b = theirs(x);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    expect(Math.abs(a - b), `${ours} at ${x}: ${a} vs ${b}`).toBeLessThanOrEqual(1e-8 * Math.max(1, Math.abs(b)));
    checked++;
  }
  expect(checked, ours).toBeGreaterThan(30);
}

describe('rationals', () => {
  it('reduce, read decimals exactly, recover stored fractions, pull roots apart', () => {
    expect(q(6, -4)).toEqual({ n: -3n, d: 2n });
    expect(qFromNumber(0.1)).toEqual({ n: 1n, d: 10n });
    expect(qFromNumber(1.5e-7)).toEqual({ n: 3n, d: 20000000n });
    expect(qFromStored(1 / 3)).toEqual({ n: 1n, d: 3n });
    expect(qFromStored(-22 / 7)).toEqual({ n: -22n, d: 7n });
    expect(qToNumber(q(10n ** 400n + 1n, 10n ** 400n))).toBe(1);
    expect(extractRoot(72n, 2)).toEqual({ outside: 6n, inside: 2n });
    expect(extractRoot(250n, 3)).toEqual({ outside: 5n, inside: 2n });
  });
});

describe('AC-168 Exact / Decimal', () => {
  it('fractions stay fractions', () => {
    expect(exact('1/3 + 1/6')).toBe('1/2');
    expect(exact('0.1 + 0.2')).toBe('3/10');
    expect(exact('-5/10')).toBe('-1/2');
    expect(exact('22/7')).toBe('22/7');
    expect(exact('2^-3')).toBe('1/8');
    expect(exact('(2/3)^3')).toBe('8/27');
    expect(exact('5!/3!')).toBe('20');
    expect(exact('a = 1/3; 3a')).toBe('1');
    expect(calculate('1/3').ok && calculate('1/3')).toMatchObject({ text: '0.333333333333' });
  });

  it('the switch is saved with the calculator and changes what is shown', () => {
    let s = setScientificExact(createScientificState(), true);
    s = runScientificLine(s, '1/4 + 1/4');
    expect(s.history[0]!.output).toBe('1/2');
    const back = parseScientific(serializeScientific(s));
    expect(back.session.exact).toBe(true);
    s = setScientificExact(back, false);
    s = runScientificLine(s, '1/4 + 1/4');
    expect(s.history[1]!.output).toBe('0.5');
    expect(parseScientific(serializeScientific(s)).session.exact).toBeUndefined();
  });

  it('a value the exact form does not cover is shown as a decimal', () => {
    expect(exact('ln(2)')).toBe('0.69314718056');
    expect(exact('sin(1)')).toBe('0.841470984808');
    expect(exact('e^2')).toBe('7.38905609893');
    expect(exact('[1/2, 1/3]')).toBe('[0.5, 0.333333333333]');
    expect(calculate('sqrt(-4)', { exact: true, complex: true })).toMatchObject({ ok: true, text: '2i' });
  });
});

describe('AC-169 roots and π stay exact', () => {
  const cases: [string, string][] = [
    ['sqrt(8)', '2√2'],
    ['sqrt(1/2)', '√2/2'],
    ['1/sqrt(3)', '√3/3'],
    ['sqrt(72) + sqrt(2)', '7√2'],
    ['sqrt(2) sqrt(3)', '√6'],
    ['sqrt(12)/sqrt(3)', '2'],
    ['(1 + sqrt(2))^2', '2√2 + 3'],
    ['cbrt(-8)', '-2'],
    ['8^(2/3)', '4'],
    ['3pi/4', '3π/4'],
    ['pi^2/6', 'π^2/6'],
    ['1/(2pi)', '1/(2π)'],
    ['sin(pi/6)', '1/2'],
    ['cos(pi/4)', '√2/2'],
    ['tan(pi/3)', '√3'],
    ['sin(5pi/4)', '-√2/2'],
    ['cos(2pi/3)', '-1/2'],
    ['sin(-pi/2)', '-1'],
  ];
  it.each(cases)('%s = %s, and the text is valid input with the same value', (src, want) => {
    expect(exact(src)).toBe(want);
    const again = evaluateMath(want);
    const orig = evaluateMath(src);
    expect(again.ok && orig.ok).toBe(true);
    if (again.ok && orig.ok) expect(Math.abs((again.value as number) - (orig.value as number))).toBeLessThan(1e-12);
  });

  it('degrees: sin 30° = 1/2, cos 135° = -√2/2, tan 60° = √3', () => {
    expect(exact('sin(30)', 'deg')).toBe('1/2');
    expect(exact('cos(135)', 'deg')).toBe('-√2/2');
    expect(exact('tan(60)', 'deg')).toBe('√3');
    expect(exact('sin(15)', 'deg')).toBe('0.258819045103'); // needs nested roots: decimal
  });

  it('√ is accepted as input: √2, 2√2, √(x + 1), √x^2 = √(x^2)', () => {
    expect(evaluateMath('√4').ok && evaluateMath('√4')).toMatchObject({ value: 2 });
    expect(evaluateMath('2√9')).toMatchObject({ ok: true, value: 6 });
    expect(evaluateMath('√(16 + 9)')).toMatchObject({ ok: true, value: 5 });
    expect(evaluateMath('√3^2')).toMatchObject({ ok: true, value: 3 });
    expect(evaluateMath('1/√4')).toMatchObject({ ok: true, value: 0.5 });
  });
});

describe('AC-170 expand', () => {
  const cases: [string, string, string][] = [
    ['(x + 1)^3', 'x^3 + 3x^2 + 3x + 1', '(x+1)^3'],
    ['(x - 1)(x + 1)', 'x^2 - 1', '(x-1)*(x+1)'],
    ['(2x - 3)^2', '4x^2 - 12x + 9', '(2*x-3)^2'],
    ['(x + 1)/2', 'x/2 + 1/2', '(x+1)/2'],
    ['-(x - 1)^2', '-x^2 + 2x - 1', '-(x-1)^2'],
    ['(x^2 + x + 1)(x - 1)', 'x^3 - 1', '(x^2+x+1)*(x-1)'],
    ['(x + 1/2)^2', 'x^2 + x + 1/4', '(x+1/2)^2'],
  ];
  it.each(cases)('expand(%s) = %s and agrees with mathjs', (src, want, mj) => {
    const got = sym(`expand(${src})`);
    expect(got).toBe(want);
    agreeAt(got, (x) => mjEvaluate(mj, { x }) as number, -5, 5, 170);
  });

  it('several variables', () => {
    expect(sym('expand((x + y)^2)')).toBe('x^2 + 2x·y + y^2');
    expect(sym('expand((a + b + c)^2)')).toBe('a^2 + 2a·b + 2a·c + b^2 + 2b·c + c^2');
    expect(sym('expand((x + y)(x - y))')).toBe('x^2 - y^2');
  });

  it('stops on huge input instead of hanging (D-64)', () => {
    const t0 = Date.now();
    expect(calculate('expand((x + y + z + w)^40)')).toMatchObject({ ok: false, error: { kind: 'TooLong' } });
    expect(calculate('expand((x + 1)^300)')).toMatchObject({ ok: false, error: { kind: 'TooLong' } });
    expect(calculate('expand((x + y)^30)', { maxSteps: 1000 })).toMatchObject({ ok: false, error: { kind: 'TooLong' } });
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});

describe('AC-171 simplify', () => {
  const cases: [string, string, string][] = [
    ['(x^2 - 1)/(x - 1)', 'x + 1', '(x^2-1)/(x-1)'],
    ['2x + 3x', '5x', '2x+3x'],
    ['(x + 1)^2 - x^2', '2x + 1', '(x+1)^2-x^2'],
    ['x x x', 'x^3', 'x*x*x'],
    ['(x^3 - 8)/(x^2 - 4)', '(x^2 + 2x + 4)/(x + 2)', '(x^3-8)/(x^2-4)'],
    ['sqrt(8) x', '2√2·x', 'sqrt(8)*x'],
    ['x/x + 2', '3', 'x/x+2'],
    ['(6x^2 + 3x)/(3x)', '2x + 1', '(6x^2+3x)/(3x)'],
  ];
  it.each(cases)('simplify(%s) = %s and agrees with mathjs.simplify', (src, want, mj) => {
    const got = sym(`simplify(${src})`);
    expect(got).toBe(want);
    const theirs = mjSimplify(mj);
    agreeAt(got, (x) => theirs.evaluate({ x }) as number, 0.5, 6, 171);
  });

  it('numbers fold to a number; with no free variable the answer is a value', () => {
    expect(calculate('simplify(1/3 + 1/6)')).toMatchObject({ ok: true, value: { kind: 'number', value: 0.5 } });
    expect(calculate('simplify(1/3 + 1/6)', { exact: true })).toMatchObject({ ok: true, text: '1/2' });
  });
});

describe('AC-172 diff', () => {
  const cases: [string, string][] = [
    ['x^3', 'x^3'],
    ['sin(x)^2', 'sin(x)^2'],
    ['e^(2x)', 'e^(2*x)'],
    ['ln(x^2 + 1)', 'log(x^2+1)'],
    ['x^x', 'x^x'],
    ['sqrt(x)', 'sqrt(x)'],
    ['atan(x)', 'atan(x)'],
    ['asin(x)', 'asin(x)'],
    ['acos(x)', 'acos(x)'],
    ['tan(x)', 'tan(x)'],
    ['x/(x + 1)', 'x/(x+1)'],
    ['exp(x) sin(x)', 'exp(x)*sin(x)'],
    ['1/x', '1/x'],
    ['log(x)', 'log10(x)'],
    ['sinh(x) cosh(2x)', 'sinh(x)*cosh(2*x)'],
    ['tanh(x)', 'tanh(x)'],
    ['asinh(x)', 'asinh(x)'],
    ['cos(x^2 + 1)', 'cos(x^2+1)'],
    ['(x^2 + 1)^(3/2)', '(x^2+1)^(3/2)'],
    ['2^x', '2^x'],
  ];
  it.each(cases)('diff(%s, x) agrees with mathjs.derivative', (src, mj) => {
    const got = sym(`diff(${src}, x)`);
    const theirs = mjDerivative(mj, 'x');
    agreeAt(got, (x) => theirs.evaluate({ x }) as number, 0.1, 0.9, 172);
  });

  it('exact, simplified forms', () => {
    expect(sym('diff(x^3, x)')).toBe('3x^2');
    expect(sym('diff(x^4, x, 2)')).toBe('12x^2');
    expect(sym('diff(e^(2x), x)')).toBe('2e^(2x)');
    expect(sym('diff(ln(x^2 + 1), x)')).toBe('2x/(x^2 + 1)');
    expect(sym('diff(sqrt(x), x)')).toBe('1/(2√x)');
    expect(sym('diff(3, x)')).toBe('0');
    expect(sym('diff(x^2 y, y)')).toBe('x^2');
  });

  it('works with variables, user functions and graphs', () => {
    expect(sym('a = 2; diff(a x^3, x)')).toBe('6x^2');
    expect(calculate('f(x) = diff(x^3, x); f(2)')).toMatchObject({ ok: true, value: { kind: 'number', value: 12 } });
    expect(sym('g = diff(x^3, x); simplify(g + 1)')).toBe('3x^2 + 1');
    expect(calculate('g = diff(x^3, x); g + 1')).toMatchObject({ ok: false, error: { kind: 'Arguments' } });
    const plot = compileFunction('diff(sin(x), x)');
    expect(plot.ok && plot.value(0)).toBe(1);
    // Degrees: d/dx sin(x°) = (π/180) cos(x°).
    const d = evaluateLine({ ...createMathSession('deg') }, 'diff(sin(x), x)');
    expect(d.result.ok && d.result.value.text).toBe('π·cos(x)/180');
  });

  it('names what it cannot do', () => {
    expect(calculate('diff(floor(x), x)')).toMatchObject({ ok: false, error: { kind: 'Arguments' } });
    expect(calculate('diff(x^2, 3)')).toMatchObject({ ok: false, error: { kind: 'Arguments' } });
    expect(calculate('expand([1, 2])')).toMatchObject({ ok: false, error: { kind: 'Arguments' } });
    expect(calculate('expand(x, y)')).toMatchObject({ ok: false, error: { kind: 'Arguments' } });
  });
});

describe('AC-173 symbolic answers are input again', () => {
  it('300 generated polynomials and quotients: expand and simplify agree with the input', () => {
    const r = rng(173);
    const atoms = ['x', '(x + 1)', '(x - 2)', '(2x + 3)', '(x^2 + 1)', '3', '1/2'];
    const pick = () => atoms[Math.floor(r() * atoms.length)]!;
    for (let k = 0; k < 300; k++) {
      const a = `${pick()} * ${pick()}`;
      const b = `${pick()}^${1 + Math.floor(r() * 3)}`;
      const src = k % 3 === 0 ? `${a} - ${b}` : k % 3 === 1 ? `${a} * ${b}` : `(${a}) / ${b}`;
      for (const op of ['expand', 'simplify']) {
        const got = sym(`${op}(${src})`);
        const orig = compileFunction(src);
        if (!orig.ok) throw new Error(src);
        agreeAt(got, orig.value, 3, 7, k);
      }
    }
  });
});
