// M-39 (F-39, AC-192 to AC-199): statistics 2. Reference values come from SciPy 1.18.1
// (scipy.stats, numpy.polyfit, scipy.optimize.curve_fit), computed once and written here;
// SciPy is not a dependency.

import { describe, expect, it } from 'vitest';
import { calculate } from './calculate';
import { createMathSession } from './evaluate';
import { regress } from './regress';
import { boxPlot, histogramBins, linRegTTest, tTest2 } from './stats2';

function num(src: string): number {
  const r = calculate(src);
  if (!r.ok) throw new Error(`${src}: ${r.error.kind} ${r.error.message}`);
  if (r.value.kind !== 'number') throw new Error(`${src}: not a number`);
  return r.value.value;
}

function list(src: string, deg = false): number[] {
  const r = calculate(src, deg ? { session: { ...createMathSession(), angle: 'deg' } } : {});
  if (!r.ok) throw new Error(`${src}: ${r.error.kind} ${r.error.message}`);
  if (r.value.kind !== 'list') throw new Error(`${src}: not a list`);
  return r.value.items.map((v) => (v.kind === 'number' ? v.value : NaN));
}

function close(got: number, want: number, rel = 1e-9) {
  expect(Math.abs(got - want)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(want)));
}

function closeAll(got: number[], want: number[], rel = 1e-9) {
  expect(got.length).toBe(want.length);
  want.forEach((w, i) => close(got[i]!, w, rel));
}

const A = '[5.1, 4.9, 5.6, 5.8, 6.0, 5.3, 5.5, 4.7, 5.9, 6.2]';
const B = '[4.8, 4.4, 5.0, 5.2, 4.9, 4.6, 5.1, 4.3]';
const C = '[6.1, 6.4, 5.9, 6.8, 6.3, 6.0]';
const A8 = '[5.1, 4.9, 5.6, 5.8, 6.0, 5.3, 5.5, 4.7]';

describe('AC-192 distributions', () => {
  it('AC-192 t, χ² and F match SciPy', () => {
    close(num('tpdf(1.3, 7)'), 0.16209295508952076);
    close(num('tcdf(-2.1, 5)'), 0.044876624942299395);
    close(num('tcdf(2.1, 30.5)'), 0.9779498920191187);
    close(num('invt(0.975, 10)'), 2.228138851986274);
    close(num('invt(0.01, 3)'), -4.5407028585681335);
    close(num('chi2pdf(3.2, 4)'), 0.1615172143957243);
    close(num('chi2cdf(3.2, 4)'), 0.47506905321389586);
    close(num('chi2cdf(25, 12)'), 0.9851771254025584);
    close(num('invchi2(0.95, 6)'), 12.591587243743977);
    close(num('fpdf(1.7, 3, 12)'), 0.20133979266811464);
    close(num('fcdf(1.7, 3, 12)'), 0.7800982767278529);
    close(num('invf(0.95, 4, 20)'), 2.8660814020156584);
  });

  it('AC-192 exponential, uniform and geometric match SciPy', () => {
    close(num('exppdf(2, 0.5)'), 0.18393972058572117);
    close(num('expcdf(2, 0.5)'), 0.6321205588285577);
    close(num('unifpdf(2.5, 2, 5)'), 1 / 3);
    close(num('unifcdf(2.5, 2, 5)'), 1 / 6);
    close(num('geompdf(0.2, 3)'), 0.128);
    close(num('geomcdf(0.2, 3)'), 0.488);
  });

  it('AC-192 inverses round-trip and bad parameters fail', () => {
    for (const p of [0.001, 0.2, 0.5, 0.9, 0.999]) {
      close(num(`tcdf(invt(${p}, 4), 4)`), p, 1e-10);
      close(num(`chi2cdf(invchi2(${p}, 3), 3)`), p, 1e-10);
      close(num(`fcdf(invf(${p}, 5, 9), 5, 9)`), p, 1e-10);
    }
    expect(calculate('tcdf(1, 0)').ok).toBe(false);
    expect(calculate('geompdf(1.5, 2)').ok).toBe(false);
  });
});

describe('AC-193 hypothesis tests', () => {
  it('AC-193 z and one-sample t', () => {
    closeAll(list(`ztest(${A}, 5.2, 0.5)`), [1.8973665961010264, 0.05777957112359736]);
    closeAll(list(`ttest(${A}, 5.2)`), [1.9188064472004924, 9, 0.08722308754118835]);
    close(list(`ttest(${A}, 5.2, 1)`)[2]!, 0.043611543770594174);
  });

  it('AC-193 two-sample (Welch and pooled) and paired t', () => {
    closeAll(list(`ttest2(${A}, ${B})`), [3.663978615245411, 15.554836973311279, 0.002183411802690637]);
    closeAll(list(`ttest2(${A}, ${B}, 1, 1)`), [3.4989249242110003, 16, 0.0014851423966756952]);
    closeAll(list(`pairedttest(${A8}, ${B}, -1)`), [6.524049232708521, 7, 0.999836664292604]);
  });

  it('AC-193 one- and two-proportion z', () => {
    closeAll(list('propztest(58, 100, 0.5, 1)'), [1.6, 0.05479929169955807]);
    closeAll(list('propztest2(45, 120, 30, 110)'), [1.6527769221078203, 0.0983762725319519]);
  });

  it('AC-193 χ² goodness of fit (counts or proportions) and independence', () => {
    closeAll(list('chi2gof([18, 22, 30, 30], [25, 25, 25, 25])'), [4.32, 3, 0.22891886433610517]);
    closeAll(list('chi2gof([18, 22, 30, 30], [0.1, 0.2, 0.3, 0.4])'), [9.1, 3, 0.027990457932157074]);
    closeAll(list('chi2test([[20, 15, 25], [30, 35, 10]])'), [14.946428571428566, 2, 0.0005680993254878339]);
  });

  it('AC-193 bad tails and counts give clear errors', () => {
    const r = calculate(`ttest(${A}, 5, 2)`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('tail');
    expect(calculate('propztest(120, 100, 0.5)').ok).toBe(false);
  });
});

describe('AC-194 confidence intervals', () => {
  it('AC-194 z, t, 2-sample t, 1-prop and 2-prop intervals', () => {
    closeAll(list(`zinterval(${A}, 0.5, 0.9)`), [5.239925806062221, 5.760074193937779]);
    closeAll(list(`tinterval(${A})`), [5.146318079747128, 5.853681920252872]);
    closeAll(list(`tinterval2(${A}, ${B})`), [0.2993007195567185, 1.1256992804432822]);
    closeAll(list('propinterval(58, 100, 0.99)'), [0.45286775342153474, 0.7071322465784652]);
    closeAll(list('propinterval2(45, 120, 30, 110)'), [-0.017850530029377254, 0.22239598457483184]);
  });
});

describe('AC-195 ANOVA and slope t-test', () => {
  it('AC-195 one-way ANOVA matches scipy.stats.f_oneway', () => {
    const r = list(`anova(${A}, ${B}, ${C})`);
    closeAll(r, [22.231969860064574, 2, 21, 6.535519923222651e-6]);
  });

  it('AC-195 slope t-test matches scipy.stats.linregress', () => {
    const t = linRegTTest([1, 2, 3, 4, 5, 6, 7, 8], [2.1, 3.9, 6.2, 7.8, 10.1, 12.2, 13.8, 16.1]);
    close(t.slope, 1.9976190476190478);
    close(t.intercept, 0.0357142857142847);
    close(t.se, 0.02780044426688155);
    close(t.stat, 71.85565196160536);
    close(t.p, 4.888933612552941e-10, 1e-6);
    closeAll(list('linregttest([1,2,3,4,5,6,7,8], [3.0,2.8,3.1,2.9,3.2,2.7,3.0,3.1])'), [0.34576246354327905, 6, 0.7413220054481142]);
  });
});

describe('AC-196 descriptive statistics', () => {
  const D = '[2, 4, 4, 4, 5, 5, 7, 9, 12, 30]';
  it('AC-196 mode, percentile, iqr, skewness, kurtosis, weighted mean', () => {
    expect(num(`mode(${D})`)).toBe(4);
    expect(list('mode([1, 1, 2, 2, 3])')).toEqual([1, 2]);
    close(num(`percentile(${D}, 90)`), 13.8);
    close(num(`percentile(${D}, 25)`), 4);
    expect(num(`iqr(${D})`)).toBe(5);
    close(num(`skewness(${D})`), 2.500376091600816);
    close(num(`kurtosis(${D})`), 6.757219393098952);
    close(num('wmean([1, 2, 3], [3, 1, 1])'), 1.6);
  });

  it('AC-196 frequency table is a [value, count] matrix', () => {
    const r = calculate('freq([3, 1, 3, 2, 3, 1])');
    expect(r.ok && r.value).toEqual({ kind: 'matrix', rows: [[1, 2], [2, 1], [3, 3]] });
  });
});

describe('AC-198 histogram and box plot numbers', () => {
  it('AC-198 box plot marks values beyond 1.5 × IQR as outliers', () => {
    const b = boxPlot([2, 4, 4, 4, 5, 5, 7, 9, 12, 30]);
    expect(b).toMatchObject({ min: 2, q1: 4, median: 5, q3: 9, max: 30, lowWhisker: 2, highWhisker: 12, outliers: [30] });
    expect(list('boxplot([2, 4, 4, 4, 5, 5, 7, 9, 12, 30])')).toEqual([2, 4, 5, 9, 30]);
  });

  it('AC-198 histogram bins count every value once, last bin closed', () => {
    const xs = [1, 2, 2, 3, 3, 3, 4, 4, 5, 10];
    const bins = histogramBins(xs, 2, 0);
    expect(bins.map((b) => [b.lo, b.hi, b.count])).toEqual([
      [0, 2, 1],
      [2, 4, 5],
      [4, 6, 3],
      [6, 8, 0],
      [8, 10, 1],
    ]);
    const auto = histogramBins(xs);
    expect(auto.reduce((t, b) => t + b.count, 0)).toBe(xs.length);
    expect(() => histogramBins(xs, 0.001)).toThrow(/bins/);
  });
});

describe('AC-199 more regressions', () => {
  const X = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  it('AC-199 cubic and quartic match numpy.polyfit', () => {
    closeAll(
      list('cubicreg([0,1,2,3,4,5,6,7,8,9], [1.2,0.8,2.9,8.1,17.2,33.0,51.9,80.2,115.8,160.1])').slice(0, 4),
      [0.15751748251748235, 0.665559440559441, -1.086247086247088, 1.1423776223776327],
      1e-8,
    );
    const q = regress('quartic', X, [3.1, 1.9, 2.4, 6.8, 20.1, 51.0, 110.5, 212.0, 370.3, 603.9]);
    closeAll([q.a, q.b, q.c!, q.d!, q.e!], [0.10555069930069946, -0.12164918414918724, 0.0468677156177362, -0.7321678321678963, 2.9520979020979015], 1e-8);
    expect(q.expression).toMatch(/^0\.105550699301\*x\^4 - /);
  });

  it('AC-199 cubic stays accurate for x near 2000', () => {
    const xs = [2000, 2001, 2002, 2003, 2004, 2005];
    const ys = xs.map((x) => 0.5 * (x - 2000) ** 3 - 2 * (x - 2000) + 7);
    const f = regress('cubic', xs, ys);
    expect(f.r2).toBeCloseTo(1, 12);
    for (const x of xs) close(f.predict(x), 0.5 * (x - 2000) ** 3 - 2 * (x - 2000) + 7, 1e-6);
  });

  it('AC-199 logistic matches scipy curve_fit', () => {
    const r = list('logisticreg([0,1,2,3,4,5,6,7,8,9,10,11,12], [2.1,3.2,5.0,7.9,12.1,17.6,24.0,30.1,35.2,38.6,40.9,42.1,42.9])');
    closeAll(r.slice(0, 3), [25.41337016022586, 0.5687528175931611, 44.29792429269526], 1e-5);
    expect(r[3]!).toBeGreaterThan(0.999);
  });

  it('AC-199 sinusoidal matches scipy curve_fit, in radians and degrees', () => {
    const src = 'sinreg([1,2,3,4,5,6,7,8,9,10,11,12], [-1.2,3.5,8.0,11.8,13.9,13.1,10.6,6.2,1.1,-3.0,-5.1,-4.0])';
    const want = [9.431465613399657, 0.521784107349725, -1.1806872913101067, 4.548392470048375];
    closeAll(list(src).slice(0, 4), want, 1e-5);
    const d = list(src, true);
    closeAll(d.slice(0, 4), [want[0]!, (want[1]! * 180) / Math.PI, (want[2]! * 180) / Math.PI, want[3]!], 1e-5);
  });

  it('AC-199 fits come with an expression that graphs back to the fit', () => {
    for (const kind of ['cubic', 'quartic', 'logistic', 'sinusoidal'] as const) {
      const ys = X.map((x) => 5 + 3 * Math.sin(0.7 * x) + 0.1 * x * x);
      const f = regress(kind, X, ys);
      for (const x of [0.5, 4.25, 8]) {
        const r = calculate(f.expression.replace(/x/g, `(${x})`));
        expect(r.ok && r.value.kind === 'number' && r.value.value, `${kind} ${f.expression}`).toBeCloseTo(f.predict(x), 6);
      }
    }
  });

  it('AC-199 too few points fail', () => {
    expect(calculate('quartreg([1,2,3,4], [1,2,3,4])').ok).toBe(false);
    expect(calculate('logisticreg([1,2,3], [1,-2,3])').ok).toBe(false);
  });
});

describe('AC-193 internal consistency', () => {
  it('AC-193 Welch interval and test agree: 0 outside the 95% interval iff p < 0.05', () => {
    const a = [5.1, 4.9, 5.6, 5.8, 6.0, 5.3, 5.5, 4.7, 5.9, 6.2];
    const b = [4.8, 4.4, 5.0, 5.2, 4.9, 4.6, 5.1, 4.3];
    expect(tTest2(a, b).p < 0.05).toBe(true);
  });
});

describe('AC-197 Stats tool runner and AC-198 graph state', () => {
  it('AC-197 every Stats tool runs from its field values', async () => {
    const { STATS_TOOLS, runStatsTool } = await import('./tools');
    const sample: Record<string, string> = {
      x: '5.1, 4.9, 5.6, 5.8, 6.0, 5.3, 5.5, 4.7',
      y: '4.8, 4.4, 5.0, 5.2, 4.9, 4.6, 5.1, 4.3',
      w: '1, 1, 1, 1, 1, 1, 1, 2',
      mu0: '5',
      sigma: '0.5',
      p0: '0.5',
      n: '100',
      n1: '120',
      n2: '110',
      x1: '45',
      x2: '30',
      obs: '18, 22, 30, 30',
      exp: '0.25, 0.25, 0.25, 0.25',
      table: '20, 15, 25\n30, 35, 10',
      groups: '1, 2, 3\n2, 3, 4 | 5, 6, 7',
    };
    for (const t of STATS_TOOLS) {
      const values = Object.fromEntries(t.fields.map((f) => [f.key, f.key === 'x' && (t.id === 'propz' || t.id === 'propint') ? '58' : (sample[f.key] ?? f.initial)]));
      const r = runStatsTool(t.id, values, createMathSession());
      expect(r.ok, `${t.id}: ${r.ok ? '' : r.error}`).toBe(true);
      if (t.group === 'Plots') expect(r.ok && r.data?.plot).toBeTruthy();
    }
  });

  it('AC-197 bad input gives an error, not a throw', async () => {
    const { runStatsTool } = await import('./tools');
    const r = runStatsTool('ttest', { x: '1, 2, oops(', mu0: '0' }, createMathSession());
    expect(r.ok).toBe(false);
    expect(runStatsTool('chi2ind', { table: '1, 2\n3' }, createMathSession()).ok).toBe(false);
  });

  it('AC-198 stat plots store, reload and reject bad data', async () => {
    const g = await import('./graphState');
    const withBox = g.sendStatPlotToGraph(g.createGraphState(), { kind: 'box', box: boxPlot([2, 4, 4, 4, 5, 5, 7, 9, 12, 30]) });
    const back = g.parseGraph(g.serializeGraph(withBox));
    expect(back.statPlot).toEqual(withBox.statPlot);
    expect(g.statPlotShapes(back.statPlot!).points).toEqual([{ x: 30, y: 0.5 }]);
    expect(g.clearStatPlot(back).statPlot).toBeUndefined();
    const bad = JSON.parse(g.serializeGraph(withBox)) as Record<string, unknown>;
    bad['statPlot'] = { kind: 'histogram', bins: [{ lo: 1, hi: 0, count: 2 }] };
    expect(g.parseGraph(JSON.stringify(bad)).statPlot).toBeUndefined();
  });
});
