// M-43 (F-39 C11, AC-247 to AC-252, D-74): finance, time value of money. Reference values are
// closed forms or numpy-financial 1.1.0 (pmt, fv, pv, nper, rate, npv, irr, ipmt, ppmt), hard-coded.

import { describe, expect, it } from 'vitest';
import { calculate } from './calculate';
import { createMathSession, evaluateMath } from './evaluate';
import {
  amortize,
  balanceAfter,
  effectiveRate,
  irr,
  nominalRate,
  npv,
  solveTvm,
  sumInterest,
  sumPrincipal,
  tvmFv,
  tvmI,
  tvmN,
  tvmPmt,
  tvmPv,
} from './finance';
import { runAmortization, runCashFlow, runTvm } from './tools';

const session = createMathSession();
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(b));

function num(text: string): number {
  const r = evaluateMath(text, { session });
  if (!r.ok) throw new Error(`${text}: ${r.error.message}`);
  return r.value as number;
}

function err(text: string): string {
  const r = evaluateMath(text, { session });
  return r.ok ? '' : r.error.message;
}

describe('AC-247 TVM solves the fifth', () => {
  it('AC-247 PMT: a 25-year mortgage, monthly', () => {
    expect(rel(tvmPmt(300, 5, 250000, 0, { py: 12 }), -1461.4751037699502)).toBeLessThan(1e-9);
  });
  it('AC-247 C/Y differs from P/Y: Canadian mortgage, semi-annual compounding', () => {
    expect(rel(tvmPmt(300, 5, 250000, 0, { py: 12, cy: 2 }), -1454.012462592539)).toBeLessThan(1e-9);
  });
  it('AC-247 FV end and begin', () => {
    expect(rel(tvmFv(120, 6, -1000, -200, { py: 12 }), 34595.266095323896)).toBeLessThan(1e-9);
    expect(rel(tvmFv(120, 6, -1000, -200, { py: 12, begin: true }), 34759.14544213035)).toBeLessThan(1e-9);
  });
  it('AC-247 PV, N and I%', () => {
    expect(rel(tvmPv(20, 7, -5000, 0), 52970.07122758082)).toBeLessThan(1e-9);
    expect(rel(tvmN(4, 20000, -500, 0, { py: 12 }), 43.00176382989783)).toBeLessThan(1e-9);
    expect(rel(tvmI(60, 20000, -400, 0, { py: 12 }), 7.420095794554585)).toBeLessThan(1e-9);
  });
  it('AC-247 zero interest and round trips', () => {
    expect(tvmPmt(10, 0, 1000, 0)).toBeCloseTo(-100, 12);
    expect(tvmN(0, 1000, -100, 0)).toBeCloseTo(10, 12);
    const o = { py: 12, cy: 4, begin: true };
    const pmt = tvmPmt(48, 3.9, 30000, -5000, o);
    expect(rel(tvmI(48, 30000, pmt, -5000, o), 3.9)).toBeLessThan(1e-9);
    expect(rel(tvmN(3.9, 30000, pmt, -5000, o), 48)).toBeLessThan(1e-9);
    expect(rel(tvmPv(48, 3.9, pmt, -5000, o), 30000)).toBeLessThan(1e-9);
    expect(solveTvm({ n: 48, i: 3.9, pv: 30000, pmt, fv: null }, o).value).toBeCloseTo(-5000, 6);
  });
});

describe('AC-248 one-line TVM functions', () => {
  it('AC-248 tvmpmt, tvmfv, tvmpv, tvmn, tvmi from a typed line', () => {
    expect(rel(num('tvmpmt(300, 5, 250000, 0, 12, 2)'), -1454.012462592539)).toBeLessThan(1e-9);
    expect(rel(num('tvmfv(120, 6, -1000, -200, 12, 12, 1)'), 34759.14544213035)).toBeLessThan(1e-9);
    expect(rel(num('tvmpv(20, 7, -5000, 0)'), 52970.07122758082)).toBeLessThan(1e-9);
    expect(rel(num('tvmn(4, 20000, -500, 0, 12)'), 43.00176382989783)).toBeLessThan(1e-9);
    expect(rel(num('tvmi(60, 20000, -400, 0, 12)'), 7.420095794554585)).toBeLessThan(1e-9);
  });
  it('AC-248 the same answer as the Tools form', () => {
    const r = runTvm({ n: '300', i: '5', pv: '250000', pmt: '', fv: '0' }, '12', '2', false, session);
    expect(r.ok && r.data?.value).toBe(num('tvmpmt(300, 5, 250000, 0, 12, 2)'));
    const c = calculate('tvmpmt(300, 5, 250000, 0, 12)');
    expect(c.ok && c.text).toBe('-1461.47510377');
  });
});

describe('AC-249 cash flows', () => {
  it('AC-249 npv and irr', () => {
    expect(rel(npv(8, -10000, [3000, 4200, 6800]), 1776.6600619824198)).toBeLessThan(1e-9);
    expect(rel(irr(-10000, [3000, 4200, 6800]), 16.340560068898903)).toBeLessThan(1e-9);
    expect(rel(num('irr(-100, [39, 59, 55, 20])'), 28.0948421159962)).toBeLessThan(1e-9);
    expect(rel(num('npv(8, -10000, [3000, 4200, 6800])'), 1776.6600619824198)).toBeLessThan(1e-9);
  });
  it('AC-249 irr with no sign change is a named error', () => {
    expect(err('irr(100, [1, 2])')).toMatch(/paid out .* and money received/);
    expect(err('npv(-150, 1, [1])')).toMatch(/above −100%/);
  });
});

describe('AC-250 amortization and rate conversion', () => {
  it('AC-250 the first year of a 36-month loan (numpy-financial ipmt, ppmt, fv)', () => {
    const pmt = tvmPmt(36, 6, 10000, 0, { py: 12 });
    expect(rel(pmt, -304.21937451555715)).toBeLessThan(1e-9);
    expect(rel(sumInterest(1, 12, 6, 10000, pmt, { py: 12 }), -514.6935434504296)).toBeLessThan(1e-9);
    expect(rel(sumPrincipal(1, 12, 6, 10000, pmt, { py: 12 }), -3135.9389507362566)).toBeLessThan(1e-9);
    expect(rel(balanceAfter(12, 6, 10000, pmt, { py: 12 }), 6864.061049263808)).toBeLessThan(1e-9);
    const rows = amortize(6, 10000, pmt, 1, 36, { py: 12 });
    expect(rows[0]!.interest).toBeCloseTo(-50, 9);
    expect(Math.abs(rows[35]!.balance)).toBeLessThan(1e-8);
    for (const r of rows) expect(r.interest + r.principal).toBeCloseTo(pmt, 9);
  });
  it('AC-250 begin mode: the first payment is all principal', () => {
    const rows = amortize(6, 10000, -300, 1, 2, { py: 12, begin: true });
    expect(rows[0]).toMatchObject({ interest: 0, principal: -300, balance: 9700 });
    expect(rows[1]!.interest).toBeCloseTo(-48.5, 9);
  });
  it('AC-250 bal, sumint, sumprn, eff and nom one line', () => {
    expect(rel(num('bal(12, 6, 10000, tvmpmt(36, 6, 10000, 0, 12), 12)'), 6864.061049263808)).toBeLessThan(1e-9);
    expect(rel(num('sumint(1, 12, 6, 10000, tvmpmt(36, 6, 10000, 0, 12), 12)'), -514.6935434504296)).toBeLessThan(1e-9);
    expect(rel(num('sumprn(1, 12, 6, 10000, tvmpmt(36, 6, 10000, 0, 12), 12)'), -3135.9389507362566)).toBeLessThan(1e-9);
    expect(rel(effectiveRate(5, 2), 5.0625)).toBeLessThan(1e-12);
    expect(rel(num('eff(12, 12)'), (Math.pow(1.01, 12) - 1) * 100)).toBeLessThan(1e-12);
    expect(rel(nominalRate(effectiveRate(7.3, 365), 365), 7.3)).toBeLessThan(1e-12);
    expect(rel(num('nom(5.0625, 2)'), 5)).toBeLessThan(1e-12);
  });
});

describe('AC-251 Tools → Finance runners', () => {
  it('AC-251 TVM fills the blank field', () => {
    const r = runTvm({ n: '', i: '4', pv: '20000', pmt: '-500', fv: '0' }, '12', '', false, session);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data!.field).toBe('n');
    expect(r.rows.map((x) => x.label)).toEqual(['N (solved)', 'I%', 'PV', 'PMT', 'FV']);
    expect(r.rows[0]!.value).toBe('43.0017638299');
  });
  it('AC-251 cash flows and the amortization table', () => {
    const c = runCashFlow('8', '-10000', '3000, 4200, 6800', session);
    expect(c.ok && Object.fromEntries(c.rows.map((x) => [x.label, x.value]))).toEqual({ NPV: '1776.66006198', 'IRR %': '16.3405600689' });
    const a = runAmortization('6', '10000', 'tvmpmt(36, 6, 10000, 0, 12)', '1', '12', '12', '', false, session);
    expect(a.ok && a.data?.rows.length).toBe(12);
    expect(a.ok && a.rows[2]).toEqual({ label: 'Balance after 12', value: '6864.06104926' });
  });
});

describe('AC-252 named errors', () => {
  it('AC-252 impossible inputs', () => {
    expect(err('tvmi(10, 1000, 100, 100)')).toMatch(/No interest rate solves it/);
    expect(err('tvmn(5, 1000, 100, 0)')).toMatch(/No N solves it|No positive N/);
    expect(err('tvmpmt(0, 5, 1000, 0)')).toMatch(/N must be more than 0/);
    expect(err('tvmpmt(10, 5, 1000, 0, 0)')).toMatch(/P\/Y must be more than 0/);
    const r = runTvm({ n: '', i: '', pv: '1', pmt: '1', fv: '1' }, '', '', false, session);
    expect(r.ok ? '' : r.error).toMatch(/exactly one/);
  });
});
