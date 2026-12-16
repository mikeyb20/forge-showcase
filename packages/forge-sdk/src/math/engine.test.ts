import { describe, expect, it } from 'vitest';
import {
  createMathSession,
  evaluateLine,
  evaluateMath,
  withAngle,
  type MathSession,
} from './evaluate';
import { formatReal, formatValue } from './format';
import { parseExpression } from './parser';
import { MATH_FUNCTIONS } from './functions';

function num(src: string, session?: MathSession): number {
  const r = evaluateMath(src, session ? { session } : {});
  if (!r.ok) throw new Error(`"${src}" failed: ${r.error.kind} ${r.error.message}`);
  if (typeof r.value !== 'number') throw new Error(`"${src}" is not real`);
  return r.value;
}

function errKind(src: string, session?: MathSession): string {
  const r = evaluateMath(src, session ? { session } : {});
  if (r.ok) throw new Error(`"${src}" should fail, gave ${formatValue(r.value)}`);
  return r.error.kind;
}

// Run lines in order, returning the final session and each line's display text or error kind.
function runLines(lines: string[], start = createMathSession()): { session: MathSession; out: string[] } {
  let session = start;
  const out: string[] = [];
  for (const line of lines) {
    const r = evaluateLine(session, line);
    session = r.session;
    out.push(r.result.ok ? r.result.value.text : `!${r.result.error.kind}`);
  }
  return { session, out };
}

describe('AC-86 parsing and precedence', () => {
  it('+ - * / with the usual precedence and left associativity', () => {
    expect(num('2+3*4')).toBe(14);
    expect(num('10-3-2')).toBe(5);
    expect(num('8/4/2')).toBe(1);
    expect(num('(2+3)*4')).toBe(20);
  });

  it('^ is right associative and binds tighter than unary minus', () => {
    expect(num('2^3^2')).toBe(512);
    expect(num('-2^2')).toBe(-4);
    expect(num('(-2)^2')).toBe(4);
    expect(num('2^-1')).toBe(0.5);
    expect(num('2*3^2')).toBe(18);
  });

  it('unary minus', () => {
    expect(num('-5+2')).toBe(-3);
    expect(num('3*-2')).toBe(-6);
    expect(num('--3')).toBe(3);
    expect(num('-(2+3)')).toBe(-5);
  });

  it('implicit multiplication: 2x, 3(4+1), 2pi, (1+1)(2+2)', () => {
    const s = runLines(['x = 4']).session;
    expect(num('2x', s)).toBe(8);
    expect(num('3(4+1)')).toBe(15);
    expect(num('2pi')).toBe(2 * Math.PI);
    expect(num('(1+1)(2+2)')).toBe(8);
    expect(num('2x^2', s)).toBe(32); // ^ before the implicit product
    expect(num('x(2)', s)).toBe(8); // a variable before a bracket multiplies
    expect(num('2 sqrt(9)')).toBe(6);
  });

  it('implicit multiplication ranks with * and /, left to right', () => {
    const s = runLines(['x = 4']).session;
    expect(num('1/2x', s)).toBe(2); // (1/2)*x
    expect(num('6/2(1+2)')).toBe(9);
  });

  it('factorial and percent are postfix and bind tightest', () => {
    expect(num('5!')).toBe(120);
    expect(num('-3!')).toBe(-6);
    expect(num('2^3!')).toBe(64);
    expect(num('50%')).toBe(0.5);
    expect(num('200*15%')).toBe(30);
    expect(num('0!')).toBe(1);
  });

  it('numbers: decimals, leading dot, scientific notation, e as a constant', () => {
    expect(num('.5+1.25')).toBe(1.75);
    expect(num('1.5e3')).toBe(1500);
    expect(num('2e-3')).toBe(0.002);
    expect(num('2e')).toBe(2 * Math.E);
    expect(num('e')).toBe(Math.E);
  });

  it('keyboard symbols × ÷ − π and ** for power', () => {
    expect(num('6×7')).toBe(42);
    expect(num('8÷2')).toBe(4);
    expect(num('5−7')).toBe(-2);
    expect(num('π')).toBe(Math.PI);
    expect(num('2**10')).toBe(1024);
  });

  it('parses into the expected tree', () => {
    expect(parseExpression('-2^2')).toEqual({
      type: 'neg',
      arg: { type: 'binary', op: '^', left: { type: 'num', value: 2 }, right: { type: 'num', value: 2 } },
    });
  });

  it('implicit multiplication can be turned off (keypad rules)', () => {
    expect(evaluateMath('2(3)', { implicitMultiplication: false }).ok).toBe(false);
    expect(evaluateMath('2(3)').ok).toBe(true);
  });
});

describe('AC-87 functions, rows 1 to 4', () => {
  it('row 1 arithmetic', () => {
    expect(num('sqrt(16)')).toBe(4);
    expect(num('cbrt(-27)')).toBe(-3);
    expect(num('root(32, 5)')).toBe(2);
    expect(num('root(-8, 3)')).toBe(-2);
    expect(num('nthRoot(27, 3)')).toBe(3);
    expect(num('abs(-3.5)')).toBe(3.5);
    expect(num('sign(-2)')).toBe(-1);
    expect(num('sign(0)')).toBe(0);
    expect(num('floor(-2.5)')).toBe(-3);
    expect(num('ceil(-2.5)')).toBe(-2);
    expect(num('round(2.5)')).toBe(3);
    expect(num('round(-2.5)')).toBe(-3); // half away from zero
    expect(num('round(1.005, 2)')).toBe(1.01);
    expect(num('round(pi, 4)')).toBe(3.1416);
    expect(num('trunc(-2.7)')).toBe(-2);
    expect(num('factorial(6)')).toBe(720);
    expect(num('gamma(5)')).toBe(24);
    expect(num('0.5!')).toBeCloseTo(Math.sqrt(Math.PI) / 2, 14);
  });

  it('row 2 exponentials and logs (log is base 10, ln is natural)', () => {
    expect(num('exp(0)')).toBe(1);
    expect(num('e^1')).toBe(Math.E);
    expect(num('10^3')).toBe(1000);
    expect(num('ln(e)')).toBe(1);
    expect(num('log(1000)')).toBe(3);
    expect(num('log10(0.01)')).toBe(-2);
    expect(num('log(8, 2)')).toBe(3);
    expect(num('log2(1024)')).toBe(10);
    expect(num('log(81, 3)')).toBeCloseTo(4, 14);
  });

  it('row 3 trigonometry in radians (default)', () => {
    expect(num('sin(pi/2)')).toBe(1);
    expect(num('cos(0)')).toBe(1);
    expect(num('tan(pi/4)')).toBeCloseTo(1, 15);
    expect(num('asin(1)')).toBe(Math.PI / 2);
    expect(num('acos(-1)')).toBe(Math.PI);
    expect(num('atan(1)')).toBe(Math.PI / 4);
    expect(num('atan2(1, 1)')).toBe(Math.PI / 4);
    expect(num('sinh(0)')).toBe(0);
    expect(num('cosh(0)')).toBe(1);
    expect(num('tanh(0)')).toBe(0);
    expect(num('asinh(sinh(2))')).toBeCloseTo(2, 14);
    expect(num('acosh(1)')).toBe(0);
    expect(num('atanh(0.5)')).toBeCloseTo(0.5493061443340548, 15);
  });

  it('row 3 trigonometry in degrees, exact at quarter turns', () => {
    const deg = createMathSession('deg');
    expect(num('sin(90)', deg)).toBe(1);
    expect(num('sin(180)', deg)).toBe(0);
    expect(num('cos(90)', deg)).toBe(0);
    expect(num('cos(-180)', deg)).toBe(-1);
    expect(num('sin(-90)', deg)).toBe(-1);
    expect(num('sin(450)', deg)).toBe(1);
    expect(num('tan(45)', deg)).toBeCloseTo(1, 15);
    expect(num('tan(180)', deg)).toBe(0);
    expect(formatReal(num('sin(30)', deg))).toBe('0.5');
    expect(num('asin(1)', deg)).toBe(90);
    expect(num('acos(0)', deg)).toBe(90);
    expect(num('atan(1)', deg)).toBe(45);
    expect(num('atan2(-1, 0)', deg)).toBe(-90);
    expect(num('sinh(1)', deg)).toBe(Math.sinh(1)); // hyperbolics ignore angle mode
    expect(errKind('tan(90)', deg)).toBe('Domain');
    expect(errKind('tan(-270)', deg)).toBe('Domain');
  });

  it('angle mode can be switched per session or per call', () => {
    const rad = createMathSession();
    expect(num('sin(90)', withAngle(rad, 'deg'))).toBe(1);
    const r = evaluateMath('cos(180)', { angle: 'deg' });
    expect(r).toEqual({ ok: true, value: -1 });
  });

  it('row 4 constants', () => {
    expect(num('pi')).toBe(Math.PI);
    expect(num('e')).toBe(Math.E);
    const r = evaluateMath('i^2');
    expect(r).toEqual({ ok: true, value: -1 });
    const z = evaluateMath('(1+2i)(3-i)');
    expect(z.ok && formatValue(z.value)).toBe('5 + 5i');
  });

  it('every listed function is in the table', () => {
    const rows = [
      'sqrt cbrt root nthRoot abs sign floor ceil round factorial',
      'exp ln log log10',
      'sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh',
    ];
    for (const name of rows.join(' ').split(' ')) expect(MATH_FUNCTIONS[name], name).toBeDefined();
  });
});

describe('AC-88 variables, user functions and ans', () => {
  it('stores variables and uses them later', () => {
    const { out } = runLines(['a = 5', 'b = a^2', 'a + b']);
    expect(out).toEqual(['5', '25', '30']);
  });

  it('defines user functions with one or more parameters', () => {
    const { out } = runLines(['f(x) = x^2 + 1', 'f(3)', 'g(x, y) = x*y + f(y)', 'g(2, 3)', 'f(f(1))']);
    expect(out).toEqual(['f(x) = x^2 + 1', '10', 'g(x, y) = x*y + f(y)', '16', '5']);
  });

  it('a parameter shadows a variable of the same name', () => {
    const { out } = runLines(['x = 100', 'f(x) = 2x', 'f(3)', 'x']);
    expect(out).toEqual(['100', 'f(x) = 2x', '6', '100']);
  });

  it('ans holds the last result', () => {
    const { out, session } = runLines(['2+3', 'ans*2', 'ans - 1']);
    expect(out).toEqual(['5', '10', '9']);
    expect(session.ans).toBe(9);
    expect(runLines(['ans']).out).toEqual(['!Undefined']);
  });

  it('an assignment also sets ans; a definition does not', () => {
    const { out } = runLines(['7', 'k = 3', 'ans', 'h(t) = t', 'ans']);
    expect(out).toEqual(['7', '3', '3', 'h(t) = t', '3']);
  });

  it('redefining a name replaces it; built-in names cannot be assigned', () => {
    expect(runLines(['f = 2', 'f(x) = x', 'f(5)']).out).toEqual(['2', 'f(x) = x', '5']);
    expect(runLines(['f(x) = x', 'f = 2', 'f(5)']).out).toEqual(['f(x) = x', '2', '10']);
    expect(runLines(['pi = 3']).out).toEqual(['!Syntax']);
    expect(runLines(['sin(x) = x']).out).toEqual(['!Syntax']);
    expect(runLines(['ans = 1']).out).toEqual(['!Syntax']);
    expect(runLines(['f(e) = e']).out).toEqual(['!Syntax']);
  });

  it('the session is immutable: an old session is untouched by later lines', () => {
    const s0 = createMathSession();
    const r = evaluateLine(s0, 'a = 1');
    expect(s0.vars).toEqual({});
    expect(r.session.vars).toEqual({ a: 1 });
  });

  it('a session survives JSON (for saving on the device)', () => {
    const { session } = runLines(['a = 2', 'f(x) = a x^2', 'z = 1 + 2i']);
    const restored = JSON.parse(JSON.stringify(session)) as MathSession;
    expect(runLines(['f(3)', 'z*2'], restored).out).toEqual(['18', '2 + 4i']);
  });

  it('object-prototype names are not variables or functions', () => {
    expect(errKind('toString')).toBe('Undefined');
    expect(errKind('constructor(2)')).toBe('Undefined');
    expect(runLines(['hasOwnProperty = 3', 'hasOwnProperty + 1']).out).toEqual(['3', '4']);
  });
});

describe('AC-89 named errors, nothing crashes, earlier lines stay', () => {
  it('syntax errors', () => {
    for (const bad of ['', '1++2', '(1+2', '1+2)', '*5', '2+', '1..2', '.', '2 3', '1,2', '3 = 4', 'f(2) = 3', '$']) {
      expect(errKind(bad), bad).toBe('Syntax');
    }
  });

  it('domain errors', () => {
    for (const bad of ['sqrt(-1)', 'ln(0)', 'log(-5)', 'asin(2)', 'acosh(0.5)', 'atanh(1)', '(-8)^(1/3)', '(-1)!', 'root(-16, 4)', 'log(5, 1)', 'round(2.5, 0.5)', 'gcd(i, 2)']) {
      expect(errKind(bad), bad).toBe('Domain');
    }
  });

  it('divide by zero', () => {
    for (const bad of ['1/0', '0/0', '5/(3-3)', '0^-1', '1/(0i)']) expect(errKind(bad), bad).toBe('DivideByZero');
  });

  it('overflow', () => {
    for (const bad of ['10^400', 'exp(1000)', '171!', '1e308*10', '1' + '0'.repeat(400), 'sinh(1000)']) {
      expect(errKind(bad), bad).toBe('Overflow');
    }
  });

  it('undefined names, wrong argument counts, runaway recursion and nesting', () => {
    expect(errKind('foo + 1')).toBe('Undefined');
    expect(errKind('bar(2)')).toBe('Undefined');
    expect(errKind('sin')).toBe('Syntax');
    expect(errKind('sin(1, 2)')).toBe('Arguments');
    expect(errKind('root(8)')).toBe('Arguments');
    expect(errKind('sin()')).toBe('Arguments');
    expect(runLines(['f(x) = x', 'f(1, 2)']).out[1]).toBe('!Arguments');
    expect(runLines(['f(x) = f(x)', 'f(1)']).out[1]).toBe('!TooDeep');
    expect(runLines(['f(x) = g(x)', 'g(x) = f(x)', 'g(1)']).out[2]).toBe('!TooDeep');
    expect(errKind('('.repeat(500) + '1' + ')'.repeat(500))).toBe('TooDeep');
    expect(errKind('-'.repeat(5000) + '1')).toBe('TooDeep');
  });

  it('errors carry a message and, where useful, a position', () => {
    const r = evaluateMath('1 + foo');
    expect(r).toEqual({ ok: false, error: { kind: 'Undefined', message: 'foo is not defined', pos: 4 } });
  });

  it('a failed line keeps the session and earlier results', () => {
    const { session, out } = runLines(['a = 3', 'a/0', 'b = sqrt(-1)', 'a + 1']);
    expect(out).toEqual(['3', '!DivideByZero', '!Domain', '4']);
    expect(session.vars).toEqual({ a: 3 });
    expect(session.ans).toBe(4);
  });
});

describe('format: 12 significant digits, output re-parses', () => {
  it('rounds float dust and strips zeros', () => {
    expect(formatReal(0.1 + 0.2)).toBe('0.3');
    expect(formatReal(1 / 3)).toBe('0.333333333333');
    expect(formatReal(2 / 3)).toBe('0.666666666667');
    expect(formatReal(-0)).toBe('0');
    expect(formatReal(123456789012)).toBe('123456789012');
    expect(formatReal(100)).toBe('100');
  });

  it('switches to e-notation for very large and very small values', () => {
    expect(formatReal(1234567890123)).toBe('1.23456789012e12');
    expect(formatReal(1.5e20)).toBe('1.5e20');
    expect(formatReal(2.5e-7)).toBe('2.5e-7');
    expect(formatReal(0.000001)).toBe('0.000001');
    expect(formatReal(Infinity)).toBe('Infinity');
  });

  it('complex values', () => {
    expect(formatValue({ kind: 'complex', re: 3, im: -4 })).toBe('3 - 4i');
    expect(formatValue({ kind: 'complex', re: 0, im: 1 })).toBe('i');
    expect(formatValue({ kind: 'complex', re: 0, im: -2 })).toBe('-2i');
    expect(formatValue({ kind: 'complex', re: 2, im: 1e-20 })).toBe('2');
  });

  it('formatted results evaluate back to the same display', () => {
    for (const src of ['1/3', '1e20/7', '2.5e-7*3', '(1+2i)/(3-4i)', '-sqrt(2)', '12345678901234']) {
      const r = evaluateMath(src);
      if (!r.ok) throw new Error(src);
      const text = formatValue(r.value);
      const again = evaluateMath(text);
      if (!again.ok) throw new Error(`${text} did not re-parse`);
      expect(formatValue(again.value), src).toBe(text);
    }
  });
});
