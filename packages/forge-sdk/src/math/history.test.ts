import { describe, expect, it } from 'vitest';
import {
  CALC_HISTORY_LIMIT,
  clearScientificHistory,
  clearScientificMemory,
  createScientificState,
  insertAtCursor,
  parseCalculatorMode,
  parseScientific,
  runScientificLine,
  scientificVariables,
  serializeScientific,
  setScientificAngle,
  SCIENTIFIC_KEYS,
  type ScientificState,
} from './history';
import { lookupFunction } from './functions';

function run(lines: string[], s: ScientificState = createScientificState()): ScientificState {
  return lines.reduce(runScientificLine, s);
}

describe('scientific history (AC-90)', () => {
  it('records inputs, results, assignments, definitions and errors', () => {
    const s = run(['2+3', 'a = 4', 'f(x) = x^2', 'f(a)', 'sqrt(-1)']);
    expect(s.history.map((e) => [e.input, e.ok, e.output, e.value])).toEqual([
      ['2+3', true, '5', '5'],
      ['a = 4', true, 'a = 4', '4'],
      ['f(x) = x^2', true, 'f(x) = x^2', undefined],
      ['f(a)', true, '16', '16'],
      ['sqrt(-1)', false, 'Domain error: sqrt is undefined there', undefined],
    ]);
    expect(s.history[4]!.errorKind).toBe('Domain');
    expect(s.history.map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it('ignores blank lines', () => {
    const s0 = createScientificState();
    expect(runScientificLine(s0, '   ')).toBe(s0);
  });

  it('keeps the last 200 lines', () => {
    const lines = Array.from({ length: CALC_HISTORY_LIMIT + 25 }, (_, k) => `${k}+1`);
    const s = run(lines);
    expect(s.history).toHaveLength(CALC_HISTORY_LIMIT);
    expect(s.history[0]!.input).toBe('25+1');
    expect(s.history.at(-1)!.output).toBe(String(CALC_HISTORY_LIMIT + 25));
  });

  it('a re-used line can be edited and run again', () => {
    const s = run(['3*4']);
    const edited = s.history[0]!.input.replace('4', '5');
    expect(run([edited], s).history.at(-1)!.output).toBe('15');
  });

  it('survives a reload: serialize then parse keeps vars, functions, ans, angle and history', () => {
    let s = run(['a = 2', 'g(x, y) = a x + y', 'z = 1 + i', 'g(3, 1)']);
    s = setScientificAngle(s, 'deg');
    const back = parseScientific(serializeScientific(s));
    expect(back.session.angle).toBe('deg');
    expect(back.history).toEqual(s.history);
    expect(back.nextId).toBe(s.nextId);
    expect(run(['g(1, 1)', 'ans + z', 'sin(90)'], back).history.slice(-3).map((e) => e.output)).toEqual([
      '3',
      '4 + i',
      '1',
    ]);
  });

  it('bad or foreign stored data falls back to a fresh state', () => {
    for (const raw of [null, '', 'not json', '[]', '{"v":2}', '{"v":1,"history":"x"}']) {
      const s = parseScientific(raw);
      expect(s.history).toEqual([]);
      expect(s.session.vars).toEqual({});
    }
    const partial = parseScientific(
      JSON.stringify({
        v: 1,
        vars: { a: 1, b: 'x', c: { kind: 'complex', re: 1, im: Infinity } },
        fns: ['h(x) = x+1', 'not a def', 42, 'k = 3'],
        history: [{ id: 9, input: '1', ok: true, output: '1' }, { bad: true }],
        nextId: 2,
      }),
    );
    expect(partial.session.vars).toEqual({ a: 1 });
    expect(Object.keys(partial.session.fns)).toEqual(['h']);
    expect(partial.history).toHaveLength(1);
    expect(partial.nextId).toBe(10); // never reuses an id already in the history
  });

  it('clear history keeps memory; clear memory keeps history and angle', () => {
    const s = setScientificAngle(run(['a = 1', '2']), 'deg');
    const h = clearScientificHistory(s);
    expect(h.history).toEqual([]);
    expect(h.session.vars).toEqual({ a: 1 });
    const m = clearScientificMemory(s);
    expect(m.history).toHaveLength(2);
    expect(m.session.vars).toEqual({});
    expect(m.session.ans).toBeUndefined();
    expect(m.session.angle).toBe('deg');
  });
});

describe('variables list, keys, cursor, mode', () => {
  it('lists ans, variables then functions', () => {
    const s = run(['b = 2', 'a = 1', 'f(x) = 2x', '7']);
    expect(scientificVariables(s.session)).toEqual([
      { name: 'ans', text: 'ans = 7', insert: 'ans' },
      { name: 'a', text: 'a = 1', insert: 'a' },
      { name: 'b', text: 'b = 2', insert: 'b' },
      { name: 'f', text: 'f(x) = 2x', insert: 'f(' },
    ]);
  });

  it('every function key names a real function', () => {
    for (const k of SCIENTIFIC_KEYS) {
      const m = /^([a-z]+)\($/.exec(k.insert);
      if (m) expect(lookupFunction(m[1]!), k.label).toBeDefined();
    }
    expect(new Set(SCIENTIFIC_KEYS.map((k) => k.label)).size).toBe(SCIENTIFIC_KEYS.length);
  });

  it('inserts at the cursor, replacing a selection', () => {
    expect(insertAtCursor('2+3', 1, 1, 'sin(')).toEqual({ text: '2sin(+3', cursor: 5 });
    expect(insertAtCursor('2+3', 0, 3, 'pi')).toEqual({ text: 'pi', cursor: 2 });
    expect(insertAtCursor('ab', 99, 99, 'c')).toEqual({ text: 'abc', cursor: 3 });
  });

  it('mode defaults to basic', () => {
    expect(parseCalculatorMode('scientific')).toBe('scientific');
    expect(parseCalculatorMode('nonsense')).toBe('basic');
    expect(parseCalculatorMode(null)).toBe('basic');
  });
});
