// packages/forge-sdk/src/math/prob.ts
// Probability (AC-107): normal, binomial and Poisson pdf and cdf, and the inverse normal.
// Argument order follows the usual calculator names: binompdf(n, p, k), poissonpdf(λ, k).

import { nCr } from './numtools';

const SQRT_PI = Math.sqrt(Math.PI);
const SQRT2 = Math.SQRT2;

/** erf by its all-positive series (no cancellation) for |x| < 2; erfc beyond. */
export function erf(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (Math.abs(x) >= 2) return x > 0 ? 1 - erfc(x) : erfc(-x) - 1;
  // erf(x) = 2/√π · e^(−x²) · Σ 2^n x^(2n+1) / (1·3·…·(2n+1))
  const x2 = x * x;
  let term = x;
  let sum = x;
  for (let n = 1; n < 200; n++) {
    term *= (2 * x2) / (2 * n + 1);
    sum += term;
    if (Math.abs(term) < Math.abs(sum) * 1e-17) break;
  }
  return (2 / SQRT_PI) * Math.exp(-x2) * sum;
}

/** Complementary error function, accurate in the far tail (continued fraction for x ≥ 2). */
export function erfc(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (x < 2) return 1 - erf(x);
  if (x > 27) return 0;
  // Lentz's method on erfc(x) = e^(−x²)/√π · 1/(x + (1/2)/(x + 1/(x + (3/2)/(x + …))))
  const tiny = 1e-300;
  let f = x;
  let C = x;
  let D = 0;
  for (let n = 1; n < 500; n++) {
    const a = n / 2;
    D = x + a * D;
    D = D === 0 ? tiny : 1 / D;
    C = x + a / C;
    if (C === 0) C = tiny;
    const delta = C * D;
    f *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.exp(-x * x) / (SQRT_PI * f);
}

function checkSigma(s: number): boolean {
  return Number.isFinite(s) && s > 0;
}

export function normpdf(x: number, mu = 0, sigma = 1): number {
  if (!checkSigma(sigma)) return NaN;
  const z = (x - mu) / sigma;
  return Math.exp(-0.5 * z * z) / (sigma * Math.sqrt(2 * Math.PI));
}

/** P(X ≤ x) for X ~ N(μ, σ²). */
export function normcdf(x: number, mu = 0, sigma = 1): number {
  if (!checkSigma(sigma)) return NaN;
  const z = (x - mu) / sigma;
  return 0.5 * erfc(-z / SQRT2);
}

/** The x with P(X ≤ x) = p: Acklam's approximation and two Halley steps (≈1e-15). */
export function invnorm(p: number, mu = 0, sigma = 1): number {
  if (!(p > 0 && p < 1) || !checkSigma(sigma)) return NaN;
  // Work in the lower tail, where the cdf has full relative accuracy: 1 − p is exact for p ≥ ½.
  return mu + sigma * (p > 0.5 ? -lowerInvnorm(1 - p) : lowerInvnorm(p));
}

function lowerInvnorm(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  let z: number;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    z = (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else if (p <= 1 - lo) {
    const q = p - 0.5;
    const r = q * q;
    z = ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    z = -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  // Halley refinement against the accurate cdf.
  for (let k = 0; k < 2; k++) {
    const e = normcdf(z) - p;
    const u = e * Math.sqrt(2 * Math.PI) * Math.exp((z * z) / 2);
    z = z - u / (1 + (z * u) / 2);
  }
  return z;
}

/** log Γ(x) for x > 0 (Lanczos), for large-n binomial and Poisson terms. */
export function lgamma(x: number): number {
  if (!(x > 0)) return NaN;
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  const g = 7;
  const coef = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  const z = x - 1;
  let s = coef[0]!;
  for (let i = 1; i < coef.length; i++) s += coef[i]! / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(s);
}

const wholeIn = (k: number, lo: number, hi: number) => Number.isInteger(k) && k >= lo && k <= hi;

/** P(X = k) for X ~ Binomial(n, p). */
export function binompdf(n: number, p: number, k: number): number {
  if (!wholeIn(n, 0, 1e9) || !(p >= 0 && p <= 1) || !Number.isInteger(k)) return NaN;
  if (k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  if (n <= 1000) {
    const c = nCr(n, k);
    if (Number.isFinite(c) && c < 2 ** 53) return c * Math.pow(p, k) * Math.pow(1 - p, n - k);
  }
  return Math.exp(lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1) + k * Math.log(p) + (n - k) * Math.log1p(-p));
}

/** P(X ≤ k) for X ~ Binomial(n, p). */
export function binomcdf(n: number, p: number, k: number): number {
  if (!wholeIn(n, 0, 1e6) || !(p >= 0 && p <= 1) || !Number.isInteger(k)) return NaN;
  if (k < 0) return 0;
  if (k >= n) return 1;
  let s = 0;
  for (let i = 0; i <= k; i++) s += binompdf(n, p, i);
  return Math.min(1, s);
}

/** P(X = k) for X ~ Poisson(λ). */
export function poissonpdf(lambda: number, k: number): number {
  if (!(lambda > 0) || !Number.isFinite(lambda) || !Number.isInteger(k)) return NaN;
  if (k < 0) return 0;
  if (k <= 170 && lambda < 500) {
    let f = 1;
    for (let i = 2; i <= k; i++) f *= i;
    return (Math.exp(-lambda) * Math.pow(lambda, k)) / f;
  }
  return Math.exp(k * Math.log(lambda) - lambda - lgamma(k + 1));
}

/** P(X ≤ k) for X ~ Poisson(λ). */
export function poissoncdf(lambda: number, k: number): number {
  if (!(lambda > 0) || !Number.isFinite(lambda) || !Number.isInteger(k) || k > 1e6) return NaN;
  if (k < 0) return 0;
  let s = 0;
  for (let i = 0; i <= k; i++) s += poissonpdf(lambda, i);
  return Math.min(1, s);
}
