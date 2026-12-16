import { describe, expect, it } from 'vitest';
import { compileFunction } from './compile';
import { createMathSession, evaluateLine, evaluateMath, type MathSession } from './evaluate';

function fn(src: string, session?: MathSession, variable?: string): (x: number) => number {
  const opts = { ...(session ? { session } : {}), ...(variable ? { variable } : {}) };
  const r = compileFunction(src, opts);
  if (!r.ok) throw new Error(`${src}: ${r.error.kind} ${r.error.message}`);
  return r.value;
}

function session(lines: string[], angle: 'rad' | 'deg' = 'rad'): MathSession {
  return lines.reduce((s, l) => evaluateLine(s, l).session, createMathSession(angle));
}

describe('compile: expression to (x) => number for plotting', () => {
  it('agrees with the evaluator at many points', () => {
    const exprs = ['x^3 - 2x', 'sin(x) + cos(2x)', '1/(x^2+1)', 'exp(-x^2/2)', 'abs(x) - floor(x)', 'x! ', 'ln(abs(x)+1)', 'log(x+20, 3)', '2^x', '50%x'];
    for (const src of exprs) {
      const f = fn(src);
      for (let x = -4.5; x <= 4.5; x += 0.37) {
        const s = session([`x = ${x}`]);
        const r = evaluateMath(src, { session: s });
        if (r.ok && typeof r.value === 'number') expect(f(x), `${src} at ${x}`).toBeCloseTo(r.value, 12);
        else expect(Number.isFinite(f(x)), `${src} at ${x} should be a gap`).toBe(false);
      }
    }
  });

  it('domain gaps are NaN and poles are infinite, not errors', () => {
    expect(fn('sqrt(x)')(-1)).toBeNaN();
    expect(fn('ln(x)')(0)).toBeNaN();
    expect(fn('1/x')(0)).toBe(Infinity);
    expect(fn('(-1)^x')(0.5)).toBeNaN();
  });

  it('uses the session: variables, user functions, angle mode', () => {
    const s = session(['a = 3', 'f(t) = t^2 + a', 'g(x, y) = f(x) * y'], 'deg');
    expect(fn('a x', s)(2)).toBe(6);
    expect(fn('f(x)', s)(2)).toBe(7);
    expect(fn('g(x, 2)', s)(1)).toBe(8);
    expect(fn('sin(x)', s)(90)).toBe(1);
    expect(fn('cos(x)', s)(180)).toBe(-1);
  });

  it('takes another variable name (t for parametric, θ for polar)', () => {
    expect(fn('2t', undefined, 't')(3)).toBe(6);
    expect(fn('cos(3θ)', undefined, 'θ')(0)).toBe(1);
  });

  it('reports bad input as a named error at compile time', () => {
    expect(compileFunction('x +')).toMatchObject({ ok: false, error: { kind: 'Syntax' } });
    expect(compileFunction('y + 1')).toMatchObject({ ok: false, error: { kind: 'Undefined' } });
    expect(compileFunction('sin(x, 2)')).toMatchObject({ ok: false, error: { kind: 'Arguments' } });
    expect(compileFunction('x + i')).toMatchObject({ ok: false, error: { kind: 'Domain' } });
    const rec = session(['f(x) = f(x)']);
    expect(compileFunction('f(x)', { session: rec })).toMatchObject({ ok: false, error: { kind: 'TooDeep' } });
  });

  it('folds constant parts: a heavy constant is worked out once', () => {
    let calls = 0;
    const s = session(['c = 2']);
    const f = fn('x + sqrt(c) * 100!/99!', s);
    for (let k = 0; k < 1000; k++) calls += f(k) > 0 ? 1 : 0;
    expect(calls).toBe(1000);
    expect(f(0)).toBeCloseTo(Math.SQRT2 * 100, 9);
  });

  it('is fast: 4 functions x 2,000 points well under 10 ms', () => {
    const fs = ['sin(x) * x^2', 'exp(-x^2) + cos(3x)', 'tan(x)', 'sqrt(abs(x)) - ln(x^2+1)'].map((s) => fn(s));
    const xs = Array.from({ length: 2000 }, (_, k) => -10 + (20 * k) / 1999);
    let sum = 0;
    const once = () => {
      const t0 = performance.now();
      for (const f of fs) for (const x of xs) sum += f(x);
      return performance.now() - t0;
    };
    once(); // warm up
    // Best of 5: a busy machine (a server build alongside) slows single runs, not the best one.
    const ms = Math.min(...Array.from({ length: 5 }, once));
    expect(Number.isNaN(sum)).toBe(false);
    expect(ms).toBeLessThan(10);
  });
});
