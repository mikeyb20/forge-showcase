import { describe, expect, it } from 'vitest';
import {
  evaluate,
  applyUnary,
  formatNumber,
  applyKey,
  initialCalcState,
  type CalcState,
} from './calculator';
import { evaluateMath } from '../math/evaluate';

// Helper: assert an ok result's value.
function val(expr: string): number {
  const r = evaluate(expr);
  if (!r.ok) throw new Error(`expected ok, got error ${r.error} for "${expr}"`);
  return r.value;
}

describe('evaluate', () => {
  it('respects operator precedence', () => {
    expect(val('2+3*4')).toBe(14);
    expect(val('2*3+4')).toBe(10);
  });

  it('parentheses override precedence', () => {
    expect(val('(2+3)*4')).toBe(20);
    expect(val('2*(3+4)')).toBe(14);
  });

  it('handles unary minus', () => {
    expect(val('-5+2')).toBe(-3);
    expect(val('3*-2')).toBe(-6);
    expect(val('-(2+3)')).toBe(-5);
  });

  it('is left-associative for same precedence', () => {
    expect(val('10-3-2')).toBe(5);
    expect(val('8/4/2')).toBe(1);
  });

  it('handles decimals (via formatNumber)', () => {
    expect(formatNumber(val('0.1+0.2'))).toBe('0.3');
    expect(val('1.5*2')).toBe(3);
  });

  it('reports divide by zero', () => {
    expect(evaluate('1/0')).toEqual({ ok: false, error: 'DivideByZero' });
    expect(evaluate('5/(3-3)')).toEqual({ ok: false, error: 'DivideByZero' });
  });

  it('reports syntax errors', () => {
    for (const bad of ['', '   ', '1++2', '(1+2', '1+2)', 'abc', '1..2', '*5', '2+']) {
      expect(evaluate(bad)).toEqual({ ok: false, error: 'SyntaxError' });
    }
  });

  it('reports overflow for non-finite results', () => {
    // A 310-digit literal (1e309) exceeds Number.MAX_VALUE -> Infinity -> Overflow.
    expect(evaluate('1' + '0'.repeat(309))).toEqual({ ok: false, error: 'Overflow' });
  });
});

describe('applyUnary', () => {
  it('neg / pct / sq', () => {
    expect(applyUnary('neg', 5)).toEqual({ ok: true, value: -5 });
    expect(applyUnary('pct', 50)).toEqual({ ok: true, value: 0.5 });
    expect(applyUnary('sq', 4)).toEqual({ ok: true, value: 16 });
  });

  it('inv and inv(0)', () => {
    expect(applyUnary('inv', 4)).toEqual({ ok: true, value: 0.25 });
    expect(applyUnary('inv', 0)).toEqual({ ok: false, error: 'DivideByZero' });
  });

  it('sqrt and sqrt(negative)', () => {
    expect(applyUnary('sqrt', 9)).toEqual({ ok: true, value: 3 });
    expect(applyUnary('sqrt', -1)).toEqual({ ok: false, error: 'SyntaxError' });
  });

  it('reports overflow when a result is non-finite', () => {
    expect(applyUnary('sq', 1e200)).toEqual({ ok: false, error: 'Overflow' });
  });
});

describe('formatNumber', () => {
  it('integers, trailing-zero strip, and FP dust', () => {
    expect(formatNumber(14)).toBe('14');
    expect(formatNumber(1.5)).toBe('1.5');
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
  });
});

describe('applyKey reducer', () => {
  // Drive a sequence of keys from the initial state.
  function run(keys: Parameters<typeof applyKey>[1][]): CalcState {
    return keys.reduce((s, k) => applyKey(s, k), initialCalcState);
  }

  it('builds an expression from digits', () => {
    const s = run([
      { type: 'digit', value: '1' },
      { type: 'digit', value: '2' },
    ]);
    expect(s.expr).toBe('12');
    expect(s.display).toBe('12');
  });

  it('digit after equals starts fresh', () => {
    const s = run([
      { type: 'digit', value: '5' },
      { type: 'equals' },
      { type: 'digit', value: '7' },
    ]);
    expect(s.expr).toBe('7');
    expect(s.justEvaluated).toBe(false);
  });

  it('op chains off the previous result and replaces a trailing operator', () => {
    const chained = run([
      { type: 'digit', value: '5' },
      { type: 'equals' },
      { type: 'op', value: '+' },
    ]);
    expect(chained.expr).toBe('5+');

    const replaced = run([
      { type: 'digit', value: '2' },
      { type: 'op', value: '+' },
      { type: 'op', value: '*' },
    ]);
    expect(replaced.expr).toBe('2*');
  });

  it('guards a second dot and supports a leading dot', () => {
    const twoDots = run([
      { type: 'digit', value: '1' },
      { type: 'dot' },
      { type: 'dot' },
    ]);
    expect(twoDots.expr).toBe('1.');

    const leading = run([{ type: 'dot' }]);
    expect(leading.expr).toBe('0.');
  });

  it('equals computes and equals on error sets a label', () => {
    const good = run([
      { type: 'digit', value: '6' },
      { type: 'op', value: '/' },
      { type: 'digit', value: '2' },
      { type: 'equals' },
    ]);
    expect(good.display).toBe('3');
    expect(good.justEvaluated).toBe(true);

    const bad = run([
      { type: 'digit', value: '1' },
      { type: 'op', value: '/' },
      { type: 'digit', value: '0' },
      { type: 'equals' },
    ]);
    expect(bad.error).toBe(true);
    expect(bad.display).toBe('Cannot divide by 0');
  });

  it('backspace trims, clear resets, back-after-equals clears', () => {
    const trimmed = run([
      { type: 'digit', value: '1' },
      { type: 'digit', value: '2' },
      { type: 'back' },
    ]);
    expect(trimmed.expr).toBe('1');

    const cleared = run([
      { type: 'digit', value: '9' },
      { type: 'clear' },
    ]);
    expect(cleared).toEqual(initialCalcState);

    const afterEq = run([
      { type: 'digit', value: '9' },
      { type: 'equals' },
      { type: 'back' },
    ]);
    expect(afterEq).toEqual(initialCalcState);
  });

  it('applies a unary op to the current value', () => {
    const s = run([
      { type: 'digit', value: '9' },
      { type: 'unary', value: 'sqrt' },
    ]);
    expect(s.display).toBe('3');
    expect(s.justEvaluated).toBe(true);
  });
});

describe('AC-91 the keypad has no second evaluator', () => {
  it('keypad answers equal the math engine with implicit multiplication off', () => {
    for (const expr of ['2+3*4', '(1+2)/3', '-5+2', '7/2', '0.1+0.2']) {
      const k = evaluate(expr);
      const m = evaluateMath(expr, { implicitMultiplication: false });
      expect(k.ok).toBe(m.ok);
      if (k.ok && m.ok) expect(String(k.value)).toBe(String(m.value));
    }
  });
});
