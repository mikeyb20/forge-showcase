/// <reference types="node" />
// NF-13: Forge's math engine agrees with mathjs (test-only dependency, D-44) to a relative
// error of 1e-10 on 400+ generated and hand-picked expressions, and mathjs never ships.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate as mathjsEvaluate } from 'mathjs';
import { describe, expect, it } from 'vitest';
import { createMathSession, evaluateMath, type MathSession } from './evaluate';

const REL_TOL = 1e-10;
// Below this both sides are zero for display purposes (12 significant digits of an O(1) value).
const ABS_FLOOR = 1e-13;

type Pair = { ours: string; theirs: string };

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= REL_TOL * Math.max(Math.abs(a), Math.abs(b)) + ABS_FLOOR;
}

function theirsValue(expr: string): number | null {
  try {
    const v: unknown = mathjsEvaluate(expr);
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

function oursValue(expr: string, session?: MathSession): number | null {
  const r = evaluateMath(expr, session ? { session } : {});
  return r.ok && typeof r.value === 'number' ? r.value : null;
}

// Compare one pair; returns 'skip' when either side has no finite real result.
function compare(p: Pair, session?: MathSession): 'ok' | 'skip' | string {
  const ours = oursValue(p.ours, session);
  const theirs = theirsValue(p.theirs);
  if (ours === null || theirs === null) return 'skip';
  return close(ours, theirs) ? 'ok' : `${p.ours} = ${ours}, mathjs ${p.theirs} = ${theirs}`;
}

// --- hand-picked: rows 1 to 4, mathjs spelling on the right where it differs ---

const same = (s: string): Pair => ({ ours: s, theirs: s });

const HAND: Pair[] = [
  ...[
    '2+3*4', '(2+3)*4', '10-3-2', '8/4/2', '2^3^2', '-2^2', '(-2)^2', '2^-1', '2^0.5', '-3^-2',
    '7/3', '1/7*7', '0.1+0.2', '1e10/3', '3.5e-4*2', '2*3^2', '--3', '1-(-1)', '(1.5)^(2.5)',
    '2pi', '3(4+1)', '(1+1)(2+2)', '2 sqrt(9)', '4!', '10!', '20!', '3!^2', '-3!', '170!/169!',
    'sqrt(2)', 'sqrt(1e-10)', 'cbrt(27)', 'cbrt(-2)', 'abs(-7.25)', 'sign(-0.5)', 'sign(3)',
    'floor(2.7)', 'floor(-2.7)', 'ceil(2.1)', 'ceil(-2.1)', 'round(2.5)', 'round(-2.5)',
    'round(1.2345, 2)', 'round(-1.2345, 3)', 'round(pi, 6)', 'exp(1)', 'exp(-2.5)', 'exp(10)',
    'e^2', '10^-3', 'log10(1234)', 'log10(0.5)', 'log(1024, 2)', 'log(100, 7)', 'log2(10)',
    'sin(1)', 'cos(1)', 'tan(1)', 'sin(-0.3)', 'cos(100)', 'tan(1.5)', 'asin(0.3)', 'acos(-0.7)',
    'atan(5)', 'atan2(3, -4)', 'atan2(-1, -1)', 'sinh(2)', 'cosh(-1.5)', 'tanh(0.7)',
    'asinh(3)', 'acosh(2.5)', 'atanh(-0.4)', 'pi', 'e', 'pi^2', 'e^pi', 'sin(pi/6)', 'cos(pi/3)',
    'sqrt(2)^2', 'sin(2)^2+cos(2)^2', 'cosh(1)^2-sinh(1)^2', 'abs(-pi)*2',
  ].map(same),
  { ours: 'ln(2)', theirs: 'log(2)' },
  { ours: 'exp(ln(5))', theirs: 'exp(log(5))' },
  { ours: 'ln(e^3)', theirs: 'log(e^3)' },
  { ours: 'ln(0.001)', theirs: 'log(0.001)' },
  { ours: 'log(1000)', theirs: 'log10(1000)' },
  { ours: 'log(0.02)', theirs: 'log10(0.02)' },
  { ours: 'root(32, 5)', theirs: 'nthRoot(32, 5)' },
  { ours: 'root(-125, 3)', theirs: 'nthRoot(-125, 3)' },
  { ours: 'root(10, 4)', theirs: 'nthRoot(10, 4)' },
  { ours: 'nthRoot(7, 3)', theirs: 'nthRoot(7, 3)' },
  { ours: 'trunc(-4.8)', theirs: 'fix(-4.8)' },
  { ours: '50%', theirs: '50/100' },
  { ours: '200*15%', theirs: '200*15/100' },
  { ours: '0.5!', theirs: 'gamma(1.5)' },
  { ours: '3.7!', theirs: 'gamma(4.7)' },
  { ours: 'gamma(0.25)', theirs: 'gamma(0.25)' },
  { ours: 'gamma(-1.5)', theirs: 'gamma(-1.5)' },
  { ours: 'gamma(30.5)', theirs: 'gamma(30.5)' },
  { ours: 'factorial(12)', theirs: 'factorial(12)' },
  { ours: '6×7÷3', theirs: '6*7/3' },
  { ours: '5−2', theirs: '5-2' },
  { ours: 'π/2', theirs: 'pi/2' },
  { ours: '2**10', theirs: '2^10' },
];

// Degree mode: mathjs gets the conversion written out.
const DEGREE: Pair[] = [
  ...[30, 45, 60, 1, -20, 123.4, 359, 725, -1000, 0.5].flatMap((d) => [
    { ours: `sin(${d})`, theirs: `sin(${d} * pi / 180)` },
    { ours: `cos(${d})`, theirs: `cos(${d} * pi / 180)` },
    { ours: `tan(${d})`, theirs: `tan(${d} * pi / 180)` },
  ]),
  ...[0.1, 0.5, -0.9, 0.99].flatMap((x) => [
    { ours: `asin(${x})`, theirs: `asin(${x}) * 180 / pi` },
    { ours: `acos(${x})`, theirs: `acos(${x}) * 180 / pi` },
    { ours: `atan(${x * 10})`, theirs: `atan(${x * 10}) * 180 / pi` },
  ]),
  { ours: 'atan2(2, -3)', theirs: 'atan2(2, -3) * 180 / pi' },
];

// --- generated: random nested expressions from a seeded generator ---

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Wrap = (a: Pair, r: () => number) => Pair;

const both = (f: (s: string) => string): Wrap => (a) => ({ ours: f(a.ours), theirs: f(a.theirs) });
const split = (fo: (s: string) => string, ft: (s: string) => string): Wrap => (a) => ({
  ours: fo(a.ours),
  theirs: ft(a.theirs),
});

const UNARY: Wrap[] = [
  both((s) => `sqrt(abs(${s}))`),
  both((s) => `cbrt(${s})`),
  both((s) => `exp(${s} / 4)`),
  split((s) => `ln(abs(${s}) + 1)`, (s) => `log(abs(${s}) + 1)`),
  split((s) => `log(abs(${s}) + 1)`, (s) => `log10(abs(${s}) + 1)`),
  both((s) => `log(abs(${s}) + 2, 3)`),
  both((s) => `sin(${s})`),
  both((s) => `cos(${s})`),
  both((s) => `tan(${s} / 3)`),
  both((s) => `asin(sin(${s}))`),
  both((s) => `acos(cos(${s}))`),
  both((s) => `atan(${s})`),
  both((s) => `sinh(${s} / 4)`),
  both((s) => `cosh(${s} / 4)`),
  both((s) => `tanh(${s})`),
  both((s) => `asinh(${s})`),
  both((s) => `acosh(abs(${s}) + 1)`),
  both((s) => `atanh(tanh(${s} / 4))`),
  both((s) => `abs(${s})`),
  both((s) => `sign(${s})`),
  both((s) => `round(${s}, 3)`),
  both((s) => `(${s})^2`),
  both((s) => `-(${s})`),
  split((s) => `(${s})%`, (s) => `(${s}) / 100`),
  both((s) => `3(${s})`),
  split((s) => `root(abs(${s}), 3)`, (s) => `nthRoot(abs(${s}), 3)`),
  split((s) => `root(${s}, 5)`, (s) => `nthRoot(${s}, 5)`),
  both((s) => `atan2(${s}, 2)`),
  both((s) => `gamma(abs(${s}) / 2 + 0.3)`),
];

const BINARY = ['+', '-', '*', '/'] as const;

function literal(r: () => number): Pair {
  const pick = r();
  let s: string;
  if (pick < 0.15) s = r() < 0.5 ? 'pi' : 'e';
  else if (pick < 0.5) s = String(Math.floor(r() * 19) - 9);
  else s = (r() * 20 - 10).toFixed(Math.floor(r() * 3) + 1);
  return same(s.startsWith('-') ? `(${s})` : s);
}

function generate(r: () => number, depth: number): Pair {
  if (depth === 0 || r() < 0.2) return literal(r);
  const k = r();
  if (k < 0.45) {
    const op = BINARY[Math.floor(r() * BINARY.length)]!;
    const a = generate(r, depth - 1);
    const b = generate(r, depth - 1);
    return { ours: `(${a.ours}) ${op} (${b.ours})`, theirs: `(${a.theirs}) ${op} (${b.theirs})` };
  }
  if (k < 0.55) {
    const a = generate(r, depth - 1);
    const p = (r() * 6 - 3).toFixed(1);
    return { ours: `(abs(${a.ours}) + 0.5)^(${p})`, theirs: `(abs(${a.theirs}) + 0.5)^(${p})` };
  }
  if (k < 0.6) {
    const n = Math.floor(r() * 15);
    return same(`${n}!`);
  }
  const wrap = UNARY[Math.floor(r() * UNARY.length)]!;
  return wrap(generate(r, depth - 1), r);
}

function generated(count: number, seed: number): Pair[] {
  const r = rng(seed);
  return Array.from({ length: count }, () => generate(r, 1 + Math.floor(r() * 4)));
}

function run(pairs: Pair[], session?: MathSession): { compared: number; failures: string[]; skipped: string[] } {
  let compared = 0;
  const failures: string[] = [];
  const skipped: string[] = [];
  for (const p of pairs) {
    const c = compare(p, session);
    if (c === 'skip') {
      skipped.push(p.ours);
      continue;
    }
    compared++;
    if (c !== 'ok') failures.push(c);
  }
  return { compared, failures, skipped };
}

describe('NF-13 cross-check against mathjs', () => {
  it('hand-picked expressions, rows 1 to 4', () => {
    const { compared, failures, skipped } = run(HAND);
    expect(failures).toEqual([]);
    expect(skipped).toEqual([]); // none may be skipped
    expect(compared).toBe(HAND.length);
  });

  it('degree mode', () => {
    const { compared, failures, skipped } = run(DEGREE, createMathSession('deg'));
    expect(failures).toEqual([]);
    expect(skipped).toEqual([]);
    expect(compared).toBe(DEGREE.length);
  });

  it('500 generated expressions (seeded), at least 400 compared', () => {
    const pairs = generated(500, 20261208);
    const { compared, failures } = run(pairs);
    expect(failures).toEqual([]);
    expect(compared).toBeGreaterThanOrEqual(400);
  });

  it('a second seed, to widen the net', () => {
    const { compared, failures } = run(generated(500, 4242));
    expect(failures).toEqual([]);
    expect(compared).toBeGreaterThanOrEqual(400);
  });

  it('errors agree where mathjs also refuses or overflows', () => {
    // mathjs returns Infinity / complex where Forge names an error; both must not give a real.
    for (const [ours, theirs] of [
      ['1/0', '1/0'],
      ['10^400', '10^400'],
      ['sqrt(-4)', 'sqrt(-4)'],
      ['ln(-1)', 'log(-1)'],
    ] as const) {
      expect(oursValue(ours), ours).toBeNull();
      expect(theirsValue(theirs), theirs).toBeNull();
    }
  });
});

describe('mathjs is a test-only dependency (D-44)', () => {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const DIRS = ['packages/forge-sdk/src', 'packages/forge-sdk-react/src', 'frontend/src', 'mobile/src', 'mobile/app'];
  const IMPORT = /(from\s+['"]mathjs['"/])|(require\(\s*['"]mathjs)|(import\(\s*['"]mathjs)/;

  function walk(dir: string, out: string[]): void {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (n === 'node_modules') continue;
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(ts|tsx|js|jsx)$/.test(n) && !/\.test\.(ts|tsx)$/.test(n)) out.push(p);
    }
  }

  it('no non-test source file imports mathjs', () => {
    const files: string[] = [];
    for (const d of DIRS) walk(join(ROOT, d), files);
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.filter((f) => IMPORT.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('mathjs is only a devDependency of the SDK', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'packages/forge-sdk/package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.['mathjs']).toBeUndefined();
    expect(pkg.devDependencies?.['mathjs']).toBe('15.3.0');
    for (const ws of ['frontend', 'mobile', 'packages/forge-sdk-react']) {
      const p = JSON.parse(readFileSync(join(ROOT, ws, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      expect(p.dependencies?.['mathjs'], ws).toBeUndefined();
    }
  });
});
