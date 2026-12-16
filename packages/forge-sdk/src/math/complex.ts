// packages/forge-sdk/src/math/complex.ts
// Complex versions of checklist rows 1 to 3 (AC-105), principal branches as in common
// libraries. Inputs and outputs are MathScalar so a result with no imaginary part collapses
// back to a plain number.

import { complex, pow, type Complex, type MathScalar } from './values';

type C = [number, number];

export function parts(v: MathScalar): C {
  return typeof v === 'number' ? [v, 0] : [v.re, v.im];
}

const mk = ([re, im]: C): MathScalar => complex(re, im);

function cmul([a, b]: C, [c, d]: C): C {
  return [a * c - b * d, a * d + b * c];
}

function cdiv([a, b]: C, [c, d]: C): C {
  if (Math.abs(c) >= Math.abs(d)) {
    const r = d / c;
    const den = c + d * r;
    return [(a + b * r) / den, (b - a * r) / den];
  }
  const r = c / d;
  const den = c * r + d;
  return [(a * r + b) / den, (b * r - a) / den];
}

const cadd = ([a, b]: C, [c, d]: C): C => [a + c, b + d];
const csub = ([a, b]: C, [c, d]: C): C => [a - c, b - d];

export function cexp([x, y]: C): C {
  const m = Math.exp(x);
  return y === 0 ? [m, 0] : [m * Math.cos(y), m * Math.sin(y)];
}

export function clog([x, y]: C): C {
  return [Math.log(Math.hypot(x, y)), Math.atan2(y, x)];
}

export function csqrt([x, y]: C): C {
  if (y === 0) return x >= 0 ? [Math.sqrt(x), 0] : [0, Math.sqrt(-x)];
  const r = Math.hypot(x, y);
  const re = Math.sqrt((r + x) / 2);
  const im = Math.sqrt((r - x) / 2);
  return [re, y < 0 ? -im : im];
}

export function csin([x, y]: C): C {
  return [Math.sin(x) * Math.cosh(y), Math.cos(x) * Math.sinh(y)];
}

export function ccos([x, y]: C): C {
  return [Math.cos(x) * Math.cosh(y), -Math.sin(x) * Math.sinh(y)];
}

export function csinh([x, y]: C): C {
  return [Math.sinh(x) * Math.cos(y), Math.cosh(x) * Math.sin(y)];
}

export function ccosh([x, y]: C): C {
  return [Math.cosh(x) * Math.cos(y), Math.sinh(x) * Math.sin(y)];
}

const I: C = [0, 1];
const ONE: C = [1, 0];

export function casin(z: C): C {
  // -i ln(iz + sqrt(1 - z^2))
  const w = clog(cadd(cmul(I, z), csqrt(csub(ONE, cmul(z, z)))));
  return [w[1], -w[0]];
}

export function cacos(z: C): C {
  const s = casin(z);
  return [Math.PI / 2 - s[0], -s[1]];
}

export function catan([x, y]: C): C {
  // atan z = −i atanh(iz): keeps the usual branch on the imaginary axis (atan 3i = π/2 + 0.35i).
  const w = catanh([-y, x]);
  return [w[1], -w[0]];
}

export function casinh(z: C): C {
  return clog(cadd(z, csqrt(cadd(cmul(z, z), ONE))));
}

export function cacosh(z: C): C {
  return clog(cadd(z, cmul(csqrt(cadd(z, ONE)), csqrt(csub(z, ONE)))));
}

export function catanh(z: C): C {
  const w = clog(cdiv(cadd(ONE, z), csub(ONE, z)));
  return [w[0] / 2, w[1] / 2];
}

const DEG = Math.PI / 180;
const scale = ([a, b]: C, k: number): C => [a * k, b * k];

/** Angle in: degrees become radians. Angle out: radians become degrees. */
const angIn = (z: C, deg: boolean): C => (deg ? scale(z, DEG) : z);
const angOut = (z: C, deg: boolean): C => (deg ? scale(z, 1 / DEG) : z);

type CFn = (args: MathScalar[], deg: boolean) => MathScalar;

const c1 = (f: (z: C, deg: boolean) => C): CFn => (args, deg) => mk(f(parts(args[0]!), deg));

/** Complex implementations by function name (rows 1 to 3 plus re, im, arg, conj, polar). */
export const COMPLEX_FUNCTIONS: Readonly<Record<string, CFn>> = {
  sqrt: c1((z) => csqrt(z)),
  cbrt: (args) => pow(args[0]!, 1 / 3, true),
  abs: (args) => {
    const [x, y] = parts(args[0]!);
    return Math.hypot(x, y);
  },
  sign: c1((z) => {
    const r = Math.hypot(z[0], z[1]);
    return r === 0 ? [0, 0] : [z[0] / r, z[1] / r];
  }),
  floor: c1(([x, y]) => [Math.floor(x), Math.floor(y)]),
  ceil: c1(([x, y]) => [Math.ceil(x), Math.ceil(y)]),
  trunc: c1(([x, y]) => [Math.trunc(x), Math.trunc(y)]),
  exp: c1((z) => cexp(z)),
  ln: c1((z) => clog(z)),
  log: (args) => {
    const l = clog(parts(args[0]!));
    const b = args.length > 1 ? clog(parts(args[1]!)) : ([Math.LN10, 0] as C);
    return mk(cdiv(l, b));
  },
  log10: c1((z) => scale(clog(z), 1 / Math.LN10)),
  log2: c1((z) => scale(clog(z), 1 / Math.LN2)),
  sin: c1((z, d) => csin(angIn(z, d))),
  cos: c1((z, d) => ccos(angIn(z, d))),
  tan: c1((z, d) => cdiv(csin(angIn(z, d)), ccos(angIn(z, d)))),
  asin: c1((z, d) => angOut(casin(z), d)),
  acos: c1((z, d) => angOut(cacos(z), d)),
  atan: c1((z, d) => angOut(catan(z), d)),
  sinh: c1((z) => csinh(z)),
  cosh: c1((z) => ccosh(z)),
  tanh: c1((z) => cdiv(csinh(z), ccosh(z))),
  asinh: c1((z) => casinh(z)),
  acosh: c1((z) => cacosh(z)),
  atanh: c1((z) => catanh(z)),
  re: (args) => parts(args[0]!)[0],
  im: (args) => parts(args[0]!)[1],
  conj: c1(([x, y]) => [x, -y]),
  arg: (args, deg) => {
    const [x, y] = parts(args[0]!);
    const a = Math.atan2(y, x);
    return deg ? a / DEG : a;
  },
  polar: (args, deg) => fromPolar(parts(args[0]!)[0], parts(args[1]!)[0], deg),
};

// Aliases share the implementation.
const ALIASES: Record<string, string> = {
  arcsin: 'asin',
  arccos: 'acos',
  arctan: 'atan',
  arsinh: 'asinh',
  arcosh: 'acosh',
  artanh: 'atanh',
};
for (const [alias, name] of Object.entries(ALIASES)) {
  (COMPLEX_FUNCTIONS as Record<string, CFn>)[alias] = COMPLEX_FUNCTIONS[name]!;
}

/** r∠θ: the complex number with modulus r and angle θ (in the given angle mode). */
export function fromPolar(r: number, theta: number, deg: boolean): MathScalar {
  const t = deg ? theta * DEG : theta;
  if (deg && Number.isInteger(theta / 90)) {
    const q = ((((theta % 360) / 90) % 4) + 4) % 4;
    return complex([r, 0, -r, 0][q]!, [0, r, 0, -r][q]!);
  }
  return complex(r * Math.cos(t), r * Math.sin(t));
}

export type { Complex };
