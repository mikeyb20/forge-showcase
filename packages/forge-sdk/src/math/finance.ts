// packages/forge-sdk/src/math/finance.ts
// Finance (M-43, F-39 C11, AC-247..252): time value of money in the usual calculator form.
// N payments, I% a yearly nominal rate compounded C/Y times a year, P/Y payments a year,
// payments at the end (begin = false) or the beginning of each period. Cash you pay out is
// negative and cash you receive positive, so a loan has PV > 0 and PMT < 0.
//   PV·(1 + r)^N + PMT·(1 + r·b)·((1 + r)^N − 1)/r + FV = 0,  r = (1 + I%/100/C)^(C/P) − 1

import { MathError } from './errors';

export interface TvmOptions {
  /** Payments a year; default 1. */
  py?: number;
  /** Compounding periods a year; default P/Y. */
  cy?: number;
  /** Payments at the beginning of each period. */
  begin?: boolean;
}

export interface Tvm {
  n: number;
  /** Yearly rate in percent. */
  i: number;
  pv: number;
  pmt: number;
  fv: number;
}

export type TvmField = keyof Tvm;

function opts(o: TvmOptions): { py: number; cy: number; b: number } {
  const py = o.py ?? 1;
  const cy = o.cy ?? py;
  if (!(py > 0) || !Number.isFinite(py)) throw new MathError('Arguments', 'P/Y must be more than 0');
  if (!(cy > 0) || !Number.isFinite(cy)) throw new MathError('Arguments', 'C/Y must be more than 0');
  return { py, cy, b: o.begin ? 1 : 0 };
}

/** The rate per payment period for a yearly I% (as a fraction). */
export function periodRate(iPercent: number, o: TvmOptions = {}): number {
  const { py, cy } = opts(o);
  const r = Math.pow(1 + iPercent / 100 / cy, cy / py) - 1;
  if (!(r > -1)) throw new MathError('Domain', 'The interest rate must be above −100% per period');
  return r;
}

/** The yearly I% for a rate per payment period. */
export function yearlyRate(r: number, o: TvmOptions = {}): number {
  const { py, cy } = opts(o);
  return cy * (Math.pow(1 + r, py / cy) - 1) * 100;
}

// (1 + r·b)·((1 + r)^N − 1)/r, the annuity factor; N·1 at r = 0.
function annuity(r: number, n: number, b: number): number {
  if (Math.abs(r) < 1e-14) return n;
  return ((1 + r * b) * Math.expm1(n * Math.log1p(r))) / r;
}

const growth = (r: number, n: number) => Math.exp(n * Math.log1p(r));

function finite(v: number, what: string): number {
  if (!Number.isFinite(v)) throw new MathError('Domain', `No ${what} solves it`);
  return v;
}

export function tvmFv(n: number, i: number, pv: number, pmt: number, o: TvmOptions = {}): number {
  const r = periodRate(i, o);
  return finite(-(pv * growth(r, n) + pmt * annuity(r, n, opts(o).b)), 'FV');
}

export function tvmPv(n: number, i: number, pmt: number, fv: number, o: TvmOptions = {}): number {
  const r = periodRate(i, o);
  return finite(-(fv + pmt * annuity(r, n, opts(o).b)) / growth(r, n), 'PV');
}

export function tvmPmt(n: number, i: number, pv: number, fv: number, o: TvmOptions = {}): number {
  if (!(n > 0)) throw new MathError('Arguments', 'N must be more than 0');
  const r = periodRate(i, o);
  return finite(-(pv * growth(r, n) + fv) / annuity(r, n, opts(o).b), 'PMT');
}

export function tvmN(i: number, pv: number, pmt: number, fv: number, o: TvmOptions = {}): number {
  const r = periodRate(i, o);
  const { b } = opts(o);
  if (Math.abs(r) < 1e-14) {
    if (pmt === 0) throw new MathError('Domain', 'No N solves it: with no interest and no payment nothing changes');
    const n = -(pv + fv) / pmt;
    if (!(n > 0)) throw new MathError('Domain', 'No positive N solves it');
    return n;
  }
  const a = pmt * (1 + r * b);
  const ratio = (a - fv * r) / (a + pv * r);
  if (!(ratio > 0)) throw new MathError('Domain', 'No N solves it; check the signs (money paid out is negative)');
  const n = Math.log(ratio) / Math.log1p(r);
  if (!(n > 0) || !Number.isFinite(n)) throw new MathError('Domain', 'No positive N solves it; check the signs (money paid out is negative)');
  return n;
}

/**
 * The root of f nearest 0 on (−1, 100): scan r = e^s − 1 finely, then bisect the bracket.
 * Null when f never changes sign there.
 */
function rateRoot(f: (r: number) => number): number | null {
  const lo = Math.log(1e-6);
  const hi = Math.log(101);
  const steps = 4000;
  let best: number | null = null;
  let prevR = -1 + 1e-6;
  let prevF = f(prevR);
  for (let k = 0; k <= steps; k++) {
    const r = Math.exp(lo + ((hi - lo) * k) / steps) - 1;
    const v = f(r);
    if (v === 0) {
      if (best === null || Math.abs(r) < Math.abs(best)) best = r;
    } else if (Number.isFinite(v) && Number.isFinite(prevF) && Math.sign(v) !== Math.sign(prevF) && prevF !== 0) {
      let a = prevR;
      let b = r;
      let fa = prevF;
      for (let it = 0; it < 200; it++) {
        const m = (a + b) / 2;
        const fm = f(m);
        if (fm === 0 || b - a < 1e-16 * Math.max(1, Math.abs(m))) {
          a = b = m;
          break;
        }
        if (Math.sign(fm) === Math.sign(fa)) {
          a = m;
          fa = fm;
        } else b = m;
      }
      const root = (a + b) / 2;
      if (best === null || Math.abs(root) < Math.abs(best)) best = root;
    }
    prevR = r;
    prevF = v;
  }
  return best;
}

export function tvmI(n: number, pv: number, pmt: number, fv: number, o: TvmOptions = {}): number {
  if (!(n > 0)) throw new MathError('Arguments', 'N must be more than 0');
  const { b } = opts(o);
  // Scaled so the tolerance does not depend on the amounts.
  const scale = Math.max(Math.abs(pv), Math.abs(pmt) * n, Math.abs(fv), 1);
  const r = rateRoot((x) => (pv * growth(x, n) + pmt * annuity(x, n, b) + fv) / scale / growth(x, n));
  if (r === null) throw new MathError('Domain', 'No interest rate solves it; check the signs (money paid out is negative)');
  return yearlyRate(r, o);
}

/** Solve the one field of five that is missing (null). */
export function solveTvm(known: { [K in TvmField]: number | null }, o: TvmOptions = {}): { field: TvmField; value: number } {
  const missing = (Object.keys(known) as TvmField[]).filter((k) => known[k] === null);
  if (missing.length !== 1) throw new MathError('Arguments', 'Leave exactly one of N, I%, PV, PMT and FV blank');
  const field = missing[0]!;
  const { n, i, pv, pmt, fv } = known as { [K in TvmField]: number };
  const value =
    field === 'n' ? tvmN(i, pv, pmt, fv, o)
    : field === 'i' ? tvmI(n, pv, pmt, fv, o)
    : field === 'pv' ? tvmPv(n, i, pmt, fv, o)
    : field === 'pmt' ? tvmPmt(n, i, pv, fv, o)
    : tvmFv(n, i, pv, pmt, o);
  return { field, value };
}

// --- cash flows ---

/** Net present value at a rate in percent per period: cf0 + Σ cf_k / (1 + r)^k. */
export function npv(ratePercent: number, cf0: number, flows: readonly number[]): number {
  const r = ratePercent / 100;
  if (!(r > -1)) throw new MathError('Domain', 'The rate must be above −100%');
  let total = cf0;
  flows.forEach((c, k) => (total += c / growth(r, k + 1)));
  return total;
}

/** Internal rate of return in percent per period: the rate nearest 0 with NPV = 0. */
export function irr(cf0: number, flows: readonly number[]): number {
  const all = [cf0, ...flows];
  if (!all.some((c) => c > 0) || !all.some((c) => c < 0)) throw new MathError('Domain', 'IRR needs both money paid out (negative) and money received (positive)');
  const scale = Math.max(...all.map(Math.abs));
  const r = rateRoot((x) => npv(x * 100, cf0, flows) / scale);
  if (r === null) throw new MathError('Domain', 'No rate makes the NPV zero');
  return r * 100;
}

// --- rates ---

/** Effective yearly rate (%) for a nominal rate (%) compounded c times a year. */
export function effectiveRate(nominalPercent: number, c: number): number {
  if (!(c > 0)) throw new MathError('Arguments', 'The compounding count must be more than 0');
  return Math.expm1(c * Math.log1p(nominalPercent / 100 / c)) * 100;
}

/** Nominal yearly rate (%) compounded c times a year for an effective rate (%). */
export function nominalRate(effectivePercent: number, c: number): number {
  if (!(c > 0)) throw new MathError('Arguments', 'The compounding count must be more than 0');
  return c * Math.expm1(Math.log1p(effectivePercent / 100) / c) * 100;
}

// --- amortization ---

export interface AmortRow {
  k: number;
  /** Interest in the payment (same sign as the payment). */
  interest: number;
  principal: number;
  /** Balance after the payment. */
  balance: number;
}

export const AMORT_MAX_ROWS = 1200;

/**
 * The payments k = 1..to of a loan (PV, PMT at yearly I%); rows from..to are returned. With
 * payments at the beginning the first payment has no interest.
 */
export function amortize(i: number, pv: number, pmt: number, from: number, to: number, o: TvmOptions = {}): AmortRow[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) throw new MathError('Arguments', 'Payments run from a whole number 1 or more to one at least as big');
  if (to > AMORT_MAX_ROWS * 10) throw new MathError('Arguments', `At most ${AMORT_MAX_ROWS * 10} payments`);
  if (to - from + 1 > AMORT_MAX_ROWS) throw new MathError('Arguments', `At most ${AMORT_MAX_ROWS} rows at once`);
  const r = periodRate(i, o);
  const { b } = opts(o);
  const rows: AmortRow[] = [];
  let bal = pv;
  for (let k = 1; k <= to; k++) {
    const interest = b === 1 && k === 1 ? 0 : -bal * r;
    const principal = pmt - interest;
    bal += principal;
    if (k >= from) rows.push({ k, interest, principal, balance: bal });
  }
  return rows;
}

export function balanceAfter(k: number, i: number, pv: number, pmt: number, o: TvmOptions = {}): number {
  if (k === 0) return pv;
  return amortize(i, pv, pmt, k, k, o)[0]!.balance;
}

export function sumInterest(k1: number, k2: number, i: number, pv: number, pmt: number, o: TvmOptions = {}): number {
  return amortTotals(k1, k2, i, pv, pmt, o).interest;
}

export function sumPrincipal(k1: number, k2: number, i: number, pv: number, pmt: number, o: TvmOptions = {}): number {
  return amortTotals(k1, k2, i, pv, pmt, o).principal;
}

function amortTotals(k1: number, k2: number, i: number, pv: number, pmt: number, o: TvmOptions) {
  // sumint(5, 3, …) would skip the loop and answer 0; give amortize's error instead.
  if (!Number.isInteger(k1) || !Number.isInteger(k2) || k1 < 1 || k2 < k1) {
    throw new MathError('Arguments', 'Payments run from a whole number 1 or more to one at least as big');
  }
  // Large ranges in steps of AMORT_MAX_ROWS rows.
  let interest = 0;
  let principal = 0;
  for (let a = k1; a <= k2; a += AMORT_MAX_ROWS) {
    for (const row of amortize(i, pv, pmt, a, Math.min(k2, a + AMORT_MAX_ROWS - 1), o)) {
      interest += row.interest;
      principal += row.principal;
    }
  }
  return { interest, principal };
}
