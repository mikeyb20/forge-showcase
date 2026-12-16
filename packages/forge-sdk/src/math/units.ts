// packages/forge-sdk/src/math/units.ts
// Units and physical constants (M-38, F-39, AC-186 to AC-191). A quantity keeps its value in
// SI base units plus a dimension vector, and remembers the units it was written in for
// display ("60 mi/h to km/h" → 96.56064 km/h). Temperatures with an offset (°C, °F) are
// "affine": they convert, but only a difference of two of them is arithmetic (AC-188).
//
// Constants (AC-189): CODATA 2022, the newest release on NIST's site, read from the NIST
// wallet card https://pml.nist.gov/cuu/pdf/wallet_2022.pdf (2026-12-08). c, h, e, k, N_A are
// exact in the SI; R and σ are computed from them; g_n and atm are exact by definition.

import { MathError } from './errors';

/** Exponents of m, kg, s, A, K, mol, cd, rad, B (byte). */
export type Dim = readonly number[];
export const DIM_NAMES = ['m', 'kg', 's', 'A', 'K', 'mol', 'cd', 'rad', 'B'] as const;
const N_DIM = DIM_NAMES.length;

export interface UnitTerm {
  readonly sym: string;
  readonly pow: number;
}

export interface MathQuantity {
  readonly kind: 'quantity';
  /** The value in SI base units (absolute kelvin for temperatures). */
  readonly si: number;
  readonly dim: Dim;
  /** The units it is shown in, e.g. km·h^-1. */
  readonly unit: readonly UnitTerm[];
  /** °C or °F: shown with an offset; only converts or subtracts. */
  readonly affine?: 'degC' | 'degF';
  /** A bare offset unit "°C", waiting for the number in front of it. */
  readonly bare?: true;
}

interface UnitDef {
  factor: number;
  dim: Dim;
  offset?: number;
  affine?: 'degC' | 'degF';
  /** Shown in place of plain SI base units with this dimension (N for kg·m/s^2). */
  derived?: boolean;
  /** Written out in a product, so mph·h becomes mi. */
  expand?: UnitTerm[];
  category: string;
  label: string;
}

const d = (...pairs: [number, number][]): Dim => {
  const v = new Array<number>(N_DIM).fill(0);
  for (const [i, p] of pairs) v[i] = p;
  return v;
};
const [M, KG, S, A, K, MOL, CD, RAD, B] = [0, 1, 2, 3, 4, 5, 6, 7, 8];

const UNITS: Record<string, UnitDef> = {};
const ORDER: string[] = [];
function def(sym: string, factor: number, dim: Dim, category: string, label: string, extra: Partial<UnitDef> = {}): void {
  UNITS[sym] = { factor, dim, category, label, ...extra };
  ORDER.push(sym);
}

const PREFIXES: [string, number][] = [
  ['p', 1e-12],
  ['n', 1e-9],
  ['u', 1e-6],
  ['m', 1e-3],
  ['c', 1e-2],
  ['k', 1e3],
  ['M', 1e6],
  ['G', 1e9],
  ['T', 1e12],
];
function prefixed(sym: string, which: string, category: string, label: string): void {
  const base = UNITS[sym]!;
  for (const [p, f] of PREFIXES) {
    if (!which.includes(p) || UNITS[p + sym]) continue;
    def(p + sym, base.factor * f, base.dim, category, `${label} × ${f}`);
  }
}

// Length
const LEN = d([M, 1]);
def('m', 1, LEN, 'Length', 'metre');
prefixed('m', 'pnumck', 'Length', 'metre');
def('in', 0.0254, LEN, 'Length', 'inch');
def('ft', 0.3048, LEN, 'Length', 'foot');
def('yd', 0.9144, LEN, 'Length', 'yard');
def('mi', 1609.344, LEN, 'Length', 'mile');
def('nmi', 1852, LEN, 'Length', 'nautical mile');
def('au', 149597870700, LEN, 'Length', 'astronomical unit');
def('ly', 9460730472580800, LEN, 'Length', 'light-year');
// Mass
const MASS = d([KG, 1]);
def('g', 1e-3, MASS, 'Mass', 'gram');
prefixed('g', 'umk', 'Mass', 'gram');
def('t', 1000, MASS, 'Mass', 'tonne');
def('lb', 0.45359237, MASS, 'Mass', 'pound');
def('oz', 0.028349523125, MASS, 'Mass', 'ounce');
// Time
const TIME = d([S, 1]);
def('s', 1, TIME, 'Time', 'second');
prefixed('s', 'pnum', 'Time', 'second');
def('min', 60, TIME, 'Time', 'minute');
def('h', 3600, TIME, 'Time', 'hour');
def('day', 86400, TIME, 'Time', 'day');
def('week', 604800, TIME, 'Time', 'week');
def('year', 31557600, TIME, 'Time', 'year (365.25 days)');
// Base units
def('A', 1, d([A, 1]), 'Electric', 'ampere');
prefixed('A', 'umk', 'Electric', 'ampere');
def('K', 1, d([K, 1]), 'Temperature', 'kelvin');
def('°C', 1, d([K, 1]), 'Temperature', 'degree Celsius', { offset: 273.15, affine: 'degC' });
def('degC', 1, d([K, 1]), 'Temperature', 'degree Celsius', { offset: 273.15, affine: 'degC' });
def('°F', 5 / 9, d([K, 1]), 'Temperature', 'degree Fahrenheit', { offset: (459.67 * 5) / 9, affine: 'degF' });
def('degF', 5 / 9, d([K, 1]), 'Temperature', 'degree Fahrenheit', { offset: (459.67 * 5) / 9, affine: 'degF' });
def('mol', 1, d([MOL, 1]), 'Amount', 'mole');
prefixed('mol', 'umk', 'Amount', 'mole');
def('cd', 1, d([CD, 1]), 'Light', 'candela');
// Angle
def('rad', 1, d([RAD, 1]), 'Angle', 'radian');
def('deg', Math.PI / 180, d([RAD, 1]), 'Angle', 'degree');
// Area and volume
def('ha', 1e4, d([M, 2]), 'Area', 'hectare');
def('acre', 4046.8564224, d([M, 2]), 'Area', 'acre');
const VOL = d([M, 3]);
def('L', 1e-3, VOL, 'Volume', 'litre');
prefixed('L', 'umc', 'Volume', 'litre');
def('gal', 3.785411784e-3, VOL, 'Volume', 'US gallon');
def('qt', 3.785411784e-3 / 4, VOL, 'Volume', 'US quart');
def('cup', 3.785411784e-3 / 16, VOL, 'Volume', 'US cup');
def('floz', 3.785411784e-3 / 128, VOL, 'Volume', 'US fluid ounce');
def('tbsp', 3.785411784e-3 / 256, VOL, 'Volume', 'US tablespoon');
def('tsp', 3.785411784e-3 / 768, VOL, 'Volume', 'US teaspoon');
// Speed
def('mph', 1609.344 / 3600, d([M, 1], [S, -1]), 'Speed', 'mile per hour', { expand: [{ sym: 'mi', pow: 1 }, { sym: 'h', pow: -1 }] });
def('kn', 1852 / 3600, d([M, 1], [S, -1]), 'Speed', 'knot', { expand: [{ sym: 'nmi', pow: 1 }, { sym: 'h', pow: -1 }] });
// Derived SI
const FORCE = d([KG, 1], [M, 1], [S, -2]);
const ENERGY = d([KG, 1], [M, 2], [S, -2]);
const POWER = d([KG, 1], [M, 2], [S, -3]);
const PRESSURE = d([KG, 1], [M, -1], [S, -2]);
def('N', 1, FORCE, 'Force', 'newton', { derived: true });
prefixed('N', 'mk', 'Force', 'newton');
def('lbf', 4.4482216152605, FORCE, 'Force', 'pound-force');
def('J', 1, ENERGY, 'Energy', 'joule', { derived: true });
prefixed('J', 'kMG', 'Energy', 'joule');
def('cal', 4.184, ENERGY, 'Energy', 'calorie');
prefixed('cal', 'k', 'Energy', 'calorie');
def('Wh', 3600, ENERGY, 'Energy', 'watt-hour');
prefixed('Wh', 'kMG', 'Energy', 'watt-hour');
def('eV', 1.602176634e-19, ENERGY, 'Energy', 'electronvolt');
prefixed('eV', 'kMG', 'Energy', 'electronvolt');
def('W', 1, POWER, 'Power', 'watt', { derived: true });
prefixed('W', 'mkMG', 'Power', 'watt');
def('hp', 745.69987158227022, POWER, 'Power', 'horsepower');
def('Pa', 1, PRESSURE, 'Pressure', 'pascal', { derived: true });
prefixed('Pa', 'kMG', 'Pressure', 'pascal');
def('hPa', 100, PRESSURE, 'Pressure', 'hectopascal');
def('bar', 1e5, PRESSURE, 'Pressure', 'bar');
prefixed('bar', 'm', 'Pressure', 'bar');
def('atm', 101325, PRESSURE, 'Pressure', 'standard atmosphere');
def('psi', 6894.757293168361, PRESSURE, 'Pressure', 'pound per square inch');
def('mmHg', 133.322387415, PRESSURE, 'Pressure', 'millimetre of mercury');
def('Hz', 1, d([S, -1]), 'Frequency', 'hertz');
prefixed('Hz', 'kMG', 'Frequency', 'hertz');
def('C', 1, d([A, 1], [S, 1]), 'Electric', 'coulomb', { derived: true });
prefixed('C', 'num', 'Electric', 'coulomb');
def('V', 1, d([KG, 1], [M, 2], [S, -3], [A, -1]), 'Electric', 'volt', { derived: true });
prefixed('V', 'mkM', 'Electric', 'volt');
def('Ω', 1, d([KG, 1], [M, 2], [S, -3], [A, -2]), 'Electric', 'ohm', { derived: true });
def('ohm', 1, d([KG, 1], [M, 2], [S, -3], [A, -2]), 'Electric', 'ohm');
prefixed('ohm', 'kM', 'Electric', 'ohm');
def('F', 1, d([KG, -1], [M, -2], [S, 4], [A, 2]), 'Electric', 'farad', { derived: true });
prefixed('F', 'pnum', 'Electric', 'farad');
// Data: KB…TB are powers of 1000, KiB…TiB powers of 1024.
def('B', 1, d([B, 1]), 'Data', 'byte');
def('bit', 1 / 8, d([B, 1]), 'Data', 'bit');
['K', 'M', 'G', 'T', 'P'].forEach((p, k) => {
  def(`${p}B`, 1000 ** (k + 1), d([B, 1]), 'Data', `${p}B`);
  def(`${p}iB`, 1024 ** (k + 1), d([B, 1]), 'Data', `${p}iB`);
});
UNITS['kB'] = { ...UNITS['KB']!, label: 'kilobyte' };

// --- constants (AC-189) ---

const C0 = 299792458;
const H = 6.62607015e-34;
const QE = 1.602176634e-19;
const KB_ = 1.380649e-23;
const NA = 6.02214076e23;

interface ConstantDef {
  si: number;
  unit: string;
  label: string;
  exact: boolean;
}

export const PHYSICAL_CONSTANTS: Readonly<Record<string, ConstantDef>> = {
  _c: { si: C0, unit: 'm/s', label: 'speed of light in vacuum', exact: true },
  _h: { si: H, unit: 'J·s', label: 'Planck constant', exact: true },
  _hbar: { si: H / (2 * Math.PI), unit: 'J·s', label: 'reduced Planck constant', exact: true },
  _G: { si: 6.6743e-11, unit: 'm^3/(kg·s^2)', label: 'Newtonian constant of gravitation (CODATA 2022)', exact: false },
  _g: { si: 9.80665, unit: 'm/s^2', label: 'standard acceleration of gravity', exact: true },
  _NA: { si: NA, unit: '1/mol', label: 'Avogadro constant', exact: true },
  _kB: { si: KB_, unit: 'J/K', label: 'Boltzmann constant', exact: true },
  _R: { si: NA * KB_, unit: 'J/(mol·K)', label: 'molar gas constant', exact: true },
  _e: { si: QE, unit: 'C', label: 'elementary charge', exact: true },
  _me: { si: 9.1093837139e-31, unit: 'kg', label: 'electron mass (CODATA 2022)', exact: false },
  _mp: { si: 1.67262192595e-27, unit: 'kg', label: 'proton mass (CODATA 2022)', exact: false },
  _eps0: { si: 8.8541878188e-12, unit: 'F/m', label: 'vacuum electric permittivity (CODATA 2022)', exact: false },
  _mu0: { si: 1.25663706127e-6, unit: 'N/A^2', label: 'vacuum magnetic permeability (CODATA 2022)', exact: false },
  _sigma: {
    si: (2 * Math.PI ** 5 * KB_ ** 4) / (15 * H ** 3 * C0 ** 2),
    unit: 'W/(m^2·K^4)',
    label: 'Stefan–Boltzmann constant',
    exact: true,
  },
  _atm: { si: 101325, unit: 'Pa', label: 'standard atmosphere', exact: true },
};

// --- building and displaying quantities ---

const ZERO_DIM: Dim = new Array<number>(N_DIM).fill(0);

export function isDimensionless(dim: Dim): boolean {
  return dim.every((x) => x === 0);
}

const sameDim = (a: Dim, b: Dim) => a.every((x, i) => Math.abs(x - b[i]!) < 1e-12);

function dimOf(unit: readonly UnitTerm[]): Dim {
  const out = new Array<number>(N_DIM).fill(0);
  for (const t of unit) UNITS[t.sym]!.dim.forEach((x, i) => (out[i] = out[i]! + x * t.pow));
  return out;
}

function factorOf(unit: readonly UnitTerm[]): number {
  return unit.reduce((f, t) => f * UNITS[t.sym]!.factor ** t.pow, 1);
}

/** A unit name (not a constant): the parser binds "2 s" as one term. */
export function isUnitName(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(UNITS, name);
}

/** The unit named `name` as a quantity of 1 of it, or undefined. */
export function unitQuantity(name: string): MathQuantity | undefined {
  const u = Object.prototype.hasOwnProperty.call(UNITS, name) ? UNITS[name] : undefined;
  if (u) {
    if (u.affine) return { kind: 'quantity', si: 1, dim: u.dim, unit: [{ sym: name, pow: 1 }], affine: u.affine, bare: true };
    return { kind: 'quantity', si: u.factor, dim: u.dim, unit: [{ sym: name, pow: 1 }] };
  }
  const c = Object.prototype.hasOwnProperty.call(PHYSICAL_CONSTANTS, name) ? PHYSICAL_CONSTANTS[name] : undefined;
  if (c) {
    const unit = parseUnitText(c.unit);
    return { kind: 'quantity', si: c.si, dim: dimOf(unit), unit };
  }
  return undefined;
}

/** "J/(mol·K)" → terms. Only the shapes written in PHYSICAL_CONSTANTS. */
function parseUnitText(text: string): UnitTerm[] {
  const [num, den = ''] = text.split('/');
  const terms: UnitTerm[] = [];
  const read = (part: string, sign: number) => {
    for (const f of part.replace(/[()]/g, '').split('·')) {
      if (f === '' || f === '1') continue;
      const [sym, p = '1'] = f.split('^');
      terms.push({ sym: sym!, pow: sign * Number(p) });
    }
  };
  read(num!, 1);
  read(den, -1);
  return terms;
}

/** Same symbol: add powers. A plain unit of one base dimension already present: convert. */
function mergeTerms(input: readonly UnitTerm[]): UnitTerm[] {
  const terms =
    input.length > 1 ? input.flatMap((t) => UNITS[t.sym]!.expand?.map((e) => ({ sym: e.sym, pow: e.pow * t.pow })) ?? [t]) : input;
  const out: UnitTerm[] = [];
  for (const t of terms) {
    let sym = t.sym;
    const u = UNITS[sym]!;
    const single = u.dim.filter((x) => x !== 0).length === 1 && u.dim.some((x) => x === 1);
    if (single && !out.some((o) => o.sym === sym)) {
      const twin = out.find((o) => {
        const v = UNITS[o.sym]!;
        return sameDim(v.dim, u.dim);
      });
      if (twin) sym = twin.sym;
    }
    const at = out.findIndex((o) => o.sym === sym);
    if (at >= 0) out[at] = { sym, pow: out[at]!.pow + t.pow };
    else out.push({ sym, pow: t.pow });
  }
  return out.filter((t) => Math.abs(t.pow) > 1e-12);
}

const SI_BASE = new Set(['m', 'kg', 's', 'A', 'K', 'mol', 'cd']);

/** kg·m/s^2 → N when the display is all SI base units and a derived unit fits exactly. */
function preferDerived(unit: UnitTerm[], dim: Dim): UnitTerm[] {
  if (unit.length < 2 || !unit.every((t) => SI_BASE.has(t.sym))) return unit;
  for (const sym of ORDER) {
    const u = UNITS[sym]!;
    if (u.derived && u.factor === 1 && sameDim(u.dim, dim)) return [{ sym, pow: 1 }];
  }
  return unit;
}

function make(si: number, dim: Dim, unit: readonly UnitTerm[]): MathQuantity | number {
  if (isDimensionless(dim)) return si;
  const merged = preferDerived(mergeTerms(unit), dim);
  return { kind: 'quantity', si, dim, unit: merged.length > 0 ? merged : siUnit(dim) };
}

/** Plain SI base units for a dimension, e.g. kg·m^2/s^2. */
function siUnit(dim: Dim): UnitTerm[] {
  const names = ['m', 'kg', 's', 'A', 'K', 'mol', 'cd', 'rad', 'B'];
  return dim.flatMap((p, i) => (p === 0 ? [] : [{ sym: names[i]!, pow: p }]));
}

// --- arithmetic (AC-187, AC-188) ---

export function isQuantity(v: unknown): v is MathQuantity {
  return typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === 'quantity';
}

function describeDim(q: MathQuantity | number): string {
  return typeof q === 'number' ? 'a plain number' : unitText(q.unit);
}

function noAffine(q: MathQuantity, what: string): void {
  if (q.affine) {
    throw new MathError('Arguments', `${what} a temperature in ${unitText(q.unit)}: convert it to K first (… to K)`);
  }
}

/** n °C written as a number times a bare offset unit. */
function placeAffine(n: number, u: MathQuantity): MathQuantity {
  const ud = UNITS[u.unit[0]!.sym]!;
  return { kind: 'quantity', si: n * ud.factor + ud.offset!, dim: u.dim, unit: u.unit, affine: u.affine! };
}

export function qMul(a: MathQuantity | number, b: MathQuantity | number): MathQuantity | number {
  if (typeof a === 'number' && isQuantity(b) && b.bare) return placeAffine(a, b);
  if (typeof b === 'number' && isQuantity(a) && a.bare) return placeAffine(b, a);
  if (isQuantity(a)) noAffine(a, 'Cannot multiply');
  if (isQuantity(b)) noAffine(b, 'Cannot multiply');
  if (typeof a === 'number' && typeof b === 'number') return a * b;
  if (typeof a === 'number') return { ...(b as MathQuantity), si: a * (b as MathQuantity).si };
  if (typeof b === 'number') return { ...a, si: a.si * b };
  return make(a.si * b.si, a.dim.map((x, i) => x + b.dim[i]!), [...a.unit, ...b.unit]);
}

export function qDiv(a: MathQuantity | number, b: MathQuantity | number): MathQuantity | number {
  const bs = typeof b === 'number' ? b : b.si;
  if (bs === 0) throw new MathError('DivideByZero', 'Cannot divide by 0');
  if (isQuantity(b)) {
    noAffine(b, 'Cannot divide by');
    return qMul(a, { kind: 'quantity', si: 1 / b.si, dim: b.dim.map((x) => -x), unit: b.unit.map((t) => ({ sym: t.sym, pow: -t.pow })) });
  }
  if (isQuantity(a)) noAffine(a, 'Cannot divide');
  return qMul(a, 1 / bs);
}

export function qPow(a: MathQuantity, n: number): MathQuantity | number {
  noAffine(a, 'Cannot raise');
  const dim = a.dim.map((x) => x * n);
  if (!dim.every((x) => Math.abs(x - Math.round(x)) < 1e-9)) {
    throw new MathError('Arguments', `${unitText(a.unit)} to the power ${n} has no unit`);
  }
  return make(
    a.si ** n,
    dim.map((x) => Math.round(x)),
    a.unit.map((t) => ({ sym: t.sym, pow: t.pow * n })),
  );
}

export function qAddSub(a: MathQuantity | number, b: MathQuantity | number, sign: 1 | -1): MathQuantity | number {
  const da = typeof a === 'number' ? ZERO_DIM : a.dim;
  const db = typeof b === 'number' ? ZERO_DIM : b.dim;
  if (!sameDim(da, db)) throw new MathError('Arguments', `Units don't match: ${describeDim(a)} and ${describeDim(b)}`);
  const qa = a as MathQuantity;
  const qb = b as MathQuantity;
  if (qa.affine || qb.affine) {
    // Only °C − °C (or °F, K) has a meaning: a difference, shown in K.
    if (sign === -1 && !qa.bare && !qb.bare) return { kind: 'quantity', si: qa.si - qb.si, dim: qa.dim, unit: [{ sym: 'K', pow: 1 }] };
    throw new MathError('Arguments', 'Temperatures with an offset only subtract (a difference) or convert; use K to add');
  }
  return make(qa.si + sign * qb.si, qa.dim, qa.unit);
}

export function qNeg(a: MathQuantity): MathQuantity {
  noAffine(a, 'Cannot negate');
  return { ...a, si: -a.si };
}

export function qCompare(a: MathQuantity | number, b: MathQuantity | number): number {
  const da = typeof a === 'number' ? ZERO_DIM : a.dim;
  const db = typeof b === 'number' ? ZERO_DIM : b.dim;
  if (!sameDim(da, db)) throw new MathError('Arguments', `Units don't match: ${describeDim(a)} and ${describeDim(b)}`);
  const x = typeof a === 'number' ? a : a.si;
  const y = typeof b === 'number' ? b : b.si;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** value to target (AC-186): the same amount shown in the target's units. */
export function convert(a: MathQuantity | number, target: MathQuantity | number): MathQuantity {
  if (!isQuantity(target)) throw new MathError('Arguments', 'Convert to a unit: … to km/h');
  if (!isQuantity(a)) throw new MathError('Arguments', `Units don't match: a plain number and ${unitText(target.unit)}`);
  if (!sameDim(a.dim, target.dim)) {
    throw new MathError('Arguments', `Units don't match: ${unitText(a.unit)} and ${unitText(target.unit)}`);
  }
  if (a.bare) throw new MathError('Arguments', `Put a number before ${unitText(a.unit)}`);
  if (target.affine) return { kind: 'quantity', si: a.si, dim: a.dim, unit: target.unit, affine: target.affine };
  return { kind: 'quantity', si: a.si, dim: a.dim, unit: target.unit };
}

/** The number shown with the units. */
export function displayValue(q: MathQuantity): number {
  if (q.bare) return 1;
  if (q.affine) {
    const u = UNITS[q.unit[0]!.sym]!;
    return (q.si - u.offset!) / u.factor;
  }
  return q.si / factorOf(q.unit);
}

function termText(t: UnitTerm, pow: number): string {
  return pow === 1 ? t.sym : `${t.sym}^${Number(pow.toPrecision(12))}`;
}

/** Units as valid input: "km/h", "m/s^2", "J/(mol·K)", "1/mol". */
export function unitText(unit: readonly UnitTerm[]): string {
  const num = unit.filter((t) => t.pow > 0).map((t) => termText(t, t.pow));
  const den = unit.filter((t) => t.pow < 0).map((t) => termText(t, -t.pow));
  const top = num.length > 0 ? num.join('·') : '1';
  if (den.length === 0) return top;
  return `${top}/${den.length === 1 ? den[0] : `(${den.join('·')})`}`;
}

/** "96.56064 km/h"; "6.02214076e23/mol" when there is no unit on top. Valid input again. */
export function formatQuantity(q: MathQuantity, formatNumber: (n: number) => string): string {
  const n = formatNumber(displayValue(q));
  const u = unitText(q.unit);
  if (u.startsWith('1/')) return `${n}${u.slice(1)}`;
  // A negative or exponent number is fine before a name: "-3 m", "1.5e20 m".
  return `${n} ${u}`;
}

// --- for the Units tool and the Assistant (AC-190, AC-191) ---

export interface UnitInfo {
  sym: string;
  label: string;
  category: string;
}

/** Every unit name, grouped by category in a fixed order. Prefixed forms are included. */
export function calculatorUnits(): UnitInfo[] {
  return ORDER.map((sym) => ({ sym, label: UNITS[sym]!.label, category: UNITS[sym]!.category }));
}

/** The common units of each category, for pickers (no prefixed variants except the usual). */
export const UNIT_PICKER: Readonly<Record<string, readonly string[]>> = {
  Length: ['mm', 'cm', 'm', 'km', 'in', 'ft', 'yd', 'mi', 'nmi'],
  Mass: ['mg', 'g', 'kg', 't', 'oz', 'lb'],
  Time: ['ms', 's', 'min', 'h', 'day', 'week', 'year'],
  Temperature: ['°C', '°F', 'K'],
  Speed: ['m/s', 'km/h', 'mph', 'kn', 'ft/s'],
  Area: ['cm^2', 'm^2', 'km^2', 'ha', 'acre', 'ft^2', 'mi^2'],
  Volume: ['mL', 'L', 'm^3', 'tsp', 'tbsp', 'floz', 'cup', 'qt', 'gal'],
  Energy: ['J', 'kJ', 'cal', 'kcal', 'Wh', 'kWh', 'eV'],
  Power: ['W', 'kW', 'hp'],
  Pressure: ['Pa', 'kPa', 'hPa', 'bar', 'atm', 'psi', 'mmHg'],
  Data: ['bit', 'B', 'KB', 'MB', 'GB', 'TB', 'KiB', 'MiB', 'GiB', 'TiB'],
  Angle: ['deg', 'rad'],
};

export function physicalConstants(): { name: string; label: string; unit: string; exact: boolean }[] {
  return Object.entries(PHYSICAL_CONSTANTS).map(([name, c]) => ({ name, label: c.label, unit: c.unit, exact: c.exact }));
}

/** A quantity whose only dimension is angle, as a plain number in the angle mode. */
export function angleOrNull(q: MathQuantity, deg: boolean): number | null {
  const onlyAngle = q.dim.every((x, i) => (i === RAD ? x === 1 : x === 0));
  if (!onlyAngle) return null;
  return deg ? (q.si * 180) / Math.PI : q.si;
}

