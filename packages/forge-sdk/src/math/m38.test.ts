// M-38 (F-39, AC-186 to AC-191): units and physical constants. Conversions are checked
// against mathjs units (test-only, D-44) at random values; constants against the NIST
// CODATA 2022 wallet card (https://pml.nist.gov/cuu/pdf/wallet_2022.pdf) and mathjs.

import { unit as mjUnit } from 'mathjs';
import { describe, expect, it } from 'vitest';
import { calculate, calculatorConstants, calculatorUnits, physicalConstants } from './calculate';
import { createScientificState, parseScientific, runScientificLine, serializeScientific } from './history';
import { runUnitConvert } from './tools';
import { createMathSession } from './evaluate';

function run(src: string) {
  const r = calculate(src);
  if (!r.ok) throw new Error(`${src}: ${r.error.kind} ${r.error.message}`);
  return r;
}
const text = (src: string) => run(src).text;

function fails(src: string, message?: string) {
  const r = calculate(src);
  expect(r.ok, src).toBe(false);
  if (!r.ok && message) expect(r.error.message).toContain(message);
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('AC-186 units on numbers and conversion', () => {
  it('AC-186 numbers carry units and convert with to, → or ->', () => {
    expect(text('5 km')).toBe('5 km');
    expect(text('9.81 m/s^2')).toBe('9.81 m/s^2');
    expect(text('60 mi/h to km/h')).toBe('96.56064 km/h');
    expect(text('60 mph -> km/h')).toBe('96.56064 km/h');
    expect(text('5 km → mi')).toBe('3.10685596119 mi');
    expect(text('1 kWh to J')).toBe('3600000 J');
    expect(text('1 GiB to MB')).toBe('1073.741824 MB');
    expect(text('8 bit to B')).toBe('1 B');
    expect(text('1 cup to mL')).toBe('236.5882365 mL');
    expect(text('x = 2 m; x to cm')).toBe('200 cm');
  });

  it('AC-186 calculate returns {kind: quantity} with unit text that is valid input', () => {
    const r = run('60 mi/h to km/h');
    expect(r.value).toEqual({ kind: 'quantity', value: expect.closeTo(96.56064, 9), unit: 'km/h' });
    for (const src of ['9.81 m/s^2', '_R', '_NA', '_G', '3 m^2 to ft^2']) {
      const t = text(src);
      expect(text(t), `${src} -> ${t}`).toBe(t);
    }
  });

  it('AC-186 a unit binds to the number before it; variables named like units still work', () => {
    expect(text('10 m / 2 s')).toBe('5 m/s');
    expect(text('1 m / 1 m')).toBe('1');
    expect(text('m = 5; m^2')).toBe('25');
  });

  it('AC-186 conversions agree with mathjs at random values', () => {
    const pairs: [string, string, string?, string?][] = [
      ['km', 'mi'], ['ft', 'm'], ['in', 'cm'], ['yd', 'm'],
      ['lb', 'kg'], ['oz', 'g'], ['t', 'kg'],
      ['h', 's'], ['day', 'min'], ['week', 'h'],
      ['gal', 'L'], ['qt', 'mL'], ['cup', 'mL'], ['floz', 'mL'],
      ['mph', 'km/h', 'mi/h'],
      ['kWh', 'J'], ['eV', 'J'],
      ['hp', 'W'], ['atm', 'psi'], ['bar', 'kPa'], ['mmHg', 'Pa'],
      ['acre', 'm^2'], ['ha', 'm^2', 'hectare'], ['lbf', 'N'],
      ['deg', 'rad'], ['KiB', 'B', 'KiB', 'B'],
    ];
    const r = rng(186);
    for (const [from, to, mjFrom = from, mjTo = to] of pairs) {
      const x = Math.round((0.1 + 999 * r()) * 1000) / 1000;
      const ours = run(`${x} ${from} to ${to}`).value;
      const theirs = mjUnit(x, mjFrom).toNumber(mjTo);
      if (ours.kind !== 'quantity') throw new Error(from);
      expect(Math.abs(ours.value - theirs), `${x} ${from} → ${to}`).toBeLessThanOrEqual(1e-9 * Math.abs(theirs));
    }
  });

  it('AC-186 US kitchen units, the knot and the calorie by their definitions', () => {
    // mathjs's tablespoon is the metric 15 mL; ours are the US customary ones (floz/2, floz/6).
    const v = (src: string) => {
      const r = run(src).value;
      return r.kind === 'quantity' ? r.value : NaN;
    };
    expect(v('1 tbsp to floz')).toBeCloseTo(0.5, 12);
    expect(v('1 tsp to floz')).toBeCloseTo(1 / 6, 12);
    expect(v('1 kn to m/s')).toBeCloseTo(1852 / 3600, 12);
    expect(v('1 cal to J')).toBeCloseTo(4.184, 12);
    expect(v('1 kcal to cal')).toBeCloseTo(1000, 9);
  });
});

describe('AC-187 unit arithmetic', () => {
  it('AC-187 × and ÷ combine dimensions, + and − need the same one', () => {
    expect(text('3 ft + 2 in')).toBe('3.16666666667 ft');
    expect(text('1 h + 30 min to min')).toBe('90 min');
    expect(text('2 m * 3 cm')).toBe('0.06 m^2');
    expect(text('100 km/h * 2 h')).toBe('200 km');
    expect(text('50 mph * 2 h')).toBe('100 mi');
    expect(text('5 km / 2')).toBe('2.5 km');
    expect(text('sqrt(16 m^2)')).toBe('4 m');
    expect(text('5 m > 3 ft')).toBe('1');
    fails('5 m + 2 s', "Units don't match: m and s");
    fails('5 m + 2', "Units don't match: m and a plain number");
    fails('ln(5 m)', 'needs a plain number');
  });

  it('AC-187 plain SI base units show as a derived unit when one fits', () => {
    expect(text('20 kg·m/s^2')).toBe('20 N');
    expect(text('5 kg * _g')).toBe('49.03325 N');
    expect(text('1 N·m to J')).toBe('1 J');
  });

  it('AC-187 trig takes an angle with units in either mode', () => {
    expect(text('sin(90 deg)')).toBe('1');
    expect(calculate('sin((pi/2) rad)', { angle: 'deg' })).toMatchObject({ text: '1' });
  });
});

describe('AC-188 temperature', () => {
  it('AC-188 °C, °F and K convert with offsets', () => {
    expect(text('20 °C to °F')).toBe('68 °F');
    expect(text('-40 °F to °C')).toBe('-40 °C');
    expect(text('300 K to °C')).toBe('26.85 °C');
    expect(text('0 °C to K')).toBe('273.15 K');
    expect(text('98.6 degF to degC')).toBe('37 °C'.replace('°C', 'degC'));
  });
  it('AC-188 only a difference of offset temperatures is arithmetic, shown in K', () => {
    expect(text('30 °C - 20 °C')).toBe('10 K');
    fails('20 °C + 5 °C', 'only subtract');
    fails('2 * 20 °C', 'convert it to K first');
  });
  it('AC-188 agrees with mathjs', () => {
    for (const x of [-40, 0, 37, 100, 451]) {
      const ours = run(`${x} °F to °C`).value;
      expect(ours.kind === 'quantity' && ours.value).toBeCloseTo(mjUnit(x, 'degF').toNumber('degC'), 9);
    }
  });
});

describe('AC-189 physical constants (CODATA 2022)', () => {
  // From the NIST wallet card, CODATA 2022 (fetched 2026-12-08).
  const NIST: Record<string, number> = {
    _c: 299792458, _h: 6.62607015e-34, _e: 1.602176634e-19, _kB: 1.380649e-23, _NA: 6.02214076e23,
    _G: 6.6743e-11, _me: 9.1093837139e-31, _mp: 1.67262192595e-27, _eps0: 8.8541878188e-12, _mu0: 1.25663706127e-6,
    _sigma: 5.670374419e-8, _R: 8.314462618,
  };
  it('AC-189 each constant matches the NIST value', () => {
    for (const [name, v] of Object.entries(NIST)) {
      const r = run(name).value;
      if (r.kind !== 'quantity') throw new Error(name);
      expect(Math.abs(r.value - v) / v, name).toBeLessThan(1e-9);
    }
    expect(text('_g')).toBe('9.80665 m/s^2');
    expect(text('_atm to Pa')).toBe('101325 Pa');
  });
  it('AC-189 constants carry their units', () => {
    expect(text('_c')).toBe('299792458 m/s');
    expect(text('_NA')).toBe('6.02214076e23/mol');
    expect(text('_me * _c^2 to MeV')).toBe('0.510998950692 MeV');
  });
  it('AC-189 the exact SI constants agree with mathjs', async () => {
    const mj = await import('mathjs');
    expect(run('_c').value).toMatchObject({ value: mj.speedOfLight.toNumber('m/s') });
    expect(run('_h').value).toMatchObject({ value: mj.planckConstant.toNumber('J s') });
    expect(run('_kB').value).toMatchObject({ value: mj.boltzmann.toNumber('J/K') });
  });
});

describe('AC-190 Units tool', () => {
  it('AC-190 converts and gives the line to put in the input', () => {
    const r = runUnitConvert('60', 'mph', 'km/h', createMathSession());
    expect(r).toEqual({
      ok: true,
      rows: [
        { label: 'Result', value: '96.56064 km/h' },
        { label: 'Line', value: '60 mph to km/h' },
      ],
      data: { line: '60 mph to km/h' },
    });
    const t = runUnitConvert('20', '°C', '°F', createMathSession());
    expect(t.ok && t.rows[0]!.value).toBe('68 °F');
    expect(runUnitConvert('1', 'm', 'kg', createMathSession()).ok).toBe(false);
    expect(runUnitConvert('', 'm', 'km', createMathSession()).ok).toBe(false);
  });
  it('AC-190 every picker unit is a known unit expression', async () => {
    const { units } = await import('./index');
    for (const [cat, list] of Object.entries(units.UNIT_PICKER)) {
      for (const u of list) expect(calculate(`1 ${u}`).ok, `${cat}: ${u}`).toBe(true);
    }
  });
});

describe('AC-191 API, history and lists for the Assistant', () => {
  it('AC-191 calculatorUnits and physicalConstants list names; constants are in calculatorConstants', () => {
    const names = calculatorUnits().map((u) => u.sym);
    for (const n of ['km', 'mi', 'kg', 'lb', '°C', 'kWh', 'GiB', 'psi']) expect(names).toContain(n);
    expect(physicalConstants().map((c) => c.name)).toContain('_G');
    expect(calculatorConstants()).toContain('_hbar');
  });
  it('AC-191 a quantity in a variable survives saving the history', () => {
    let s = createScientificState();
    s = runScientificLine(s, 'd = 42 km');
    const back = parseScientific(serializeScientific(s));
    const r = runScientificLine(back, 'd to mi');
    expect(r.history[r.history.length - 1]!.output).toBe('26.097590074 mi') // 42 / 1.609344;
  });
  it('AC-191 a tampered stored quantity is dropped', () => {
    const bad = JSON.stringify({ v: 1, vars: { d: { kind: 'quantity', si: 1, dim: [1], unit: [{ sym: 'zz', pow: 1 }] } } });
    const s = parseScientific(bad);
    expect(Object.keys(s.session.vars)).not.toContain('d');
  });
  it('AC-191 to is reserved; the old rules hold', () => {
    fails('to = 5', 'built-in name');
    expect(text('x = 4; 1/2x')).toBe('2');
    expect(text('t = 4; 1/2t')).toBe('2');
  });
});
