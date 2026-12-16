// packages/forge-sdk/src/math/matrix.ts
// Matrices up to 10 × 10 (AC-102): add, subtract, multiply, scalar multiply, transpose,
// determinant, inverse, row-reduced echelon form, and solving Ax = b. Plain row-major
// number[][]; every function returns a new matrix and throws MathError on bad shapes.
// Elimination uses partial pivoting; a pivot below PIVOT_TOL × the matrix scale counts as 0.

import { MathError } from './errors';

export type Matrix = number[][];

export const MATRIX_MAX = 10;
const PIVOT_TOL = 1e-12;

function rows(m: Matrix): number {
  return m.length;
}
function cols(m: Matrix): number {
  return m[0]?.length ?? 0;
}

/** Throws unless m is a non-empty rectangular matrix of finite numbers, at most 10 × 10. */
export function checkMatrix(m: Matrix, name = 'Matrix'): void {
  const r = rows(m);
  const c = cols(m);
  if (r === 0 || c === 0) throw new MathError('Arguments', `${name} is empty`);
  if (r > MATRIX_MAX || c > MATRIX_MAX) throw new MathError('Arguments', `${name} is larger than ${MATRIX_MAX} × ${MATRIX_MAX}`);
  for (const row of m) {
    if (row.length !== c) throw new MathError('Arguments', `${name} rows have different lengths`);
    for (const v of row) if (!Number.isFinite(v)) throw new MathError('Domain', `${name} has an entry that is not a number`);
  }
}

export function zeros(r: number, c: number): Matrix {
  return Array.from({ length: r }, () => new Array<number>(c).fill(0));
}

export function identity(n: number): Matrix {
  const m = zeros(n, n);
  for (let i = 0; i < n; i++) m[i]![i] = 1;
  return m;
}

function sameShape(a: Matrix, b: Matrix, op: string): void {
  checkMatrix(a, 'A');
  checkMatrix(b, 'B');
  if (rows(a) !== rows(b) || cols(a) !== cols(b)) {
    throw new MathError('Arguments', `${op} needs matrices of the same size (${shape(a)} and ${shape(b)})`);
  }
}

/** "2 × 3" */
export function shape(m: Matrix): string {
  return `${rows(m)} × ${cols(m)}`;
}

export function matAdd(a: Matrix, b: Matrix): Matrix {
  sameShape(a, b, 'Adding');
  return a.map((row, i) => row.map((v, j) => v + b[i]![j]!));
}

export function matSub(a: Matrix, b: Matrix): Matrix {
  sameShape(a, b, 'Subtracting');
  return a.map((row, i) => row.map((v, j) => v - b[i]![j]!));
}

export function matScale(a: Matrix, k: number): Matrix {
  checkMatrix(a, 'A');
  if (!Number.isFinite(k)) throw new MathError('Domain', 'The scalar is not a number');
  return a.map((row) => row.map((v) => v * k));
}

export function matMul(a: Matrix, b: Matrix): Matrix {
  checkMatrix(a, 'A');
  checkMatrix(b, 'B');
  if (cols(a) !== rows(b)) {
    throw new MathError('Arguments', `A has ${cols(a)} columns but B has ${rows(b)} rows`);
  }
  const out = zeros(rows(a), cols(b));
  for (let i = 0; i < rows(a); i++) {
    for (let k = 0; k < cols(a); k++) {
      const aik = a[i]![k]!;
      if (aik === 0) continue;
      const bk = b[k]!;
      const oi = out[i]!;
      for (let j = 0; j < cols(b); j++) oi[j]! += aik * bk[j]!;
    }
  }
  return out;
}

export function transpose(a: Matrix): Matrix {
  checkMatrix(a, 'A');
  return Array.from({ length: cols(a) }, (_, j) => a.map((row) => row[j]!));
}

function square(a: Matrix, what: string): number {
  checkMatrix(a, 'A');
  if (rows(a) !== cols(a)) throw new MathError('Arguments', `${what} needs a square matrix (A is ${shape(a)})`);
  return rows(a);
}

function scale(a: Matrix): number {
  let s = 0;
  for (const row of a) for (const v of row) s = Math.max(s, Math.abs(v));
  return s || 1;
}

/** Determinant by LU decomposition with partial pivoting. */
export function det(a: Matrix): number {
  const n = square(a, 'The determinant');
  const m = a.map((row) => row.slice());
  let d = 1;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    const pivot = m[p]![c]!;
    if (pivot === 0) return 0;
    if (p !== c) {
      [m[p], m[c]] = [m[c]!, m[p]!];
      d = -d;
    }
    d *= pivot;
    const mc = m[c]!;
    for (let r = c + 1; r < n; r++) {
      const mr = m[r]!;
      const f = mr[c]! / pivot;
      if (f === 0) continue;
      for (let j = c; j < n; j++) mr[j]! -= f * mc[j]!;
    }
  }
  return d;
}

/**
 * Gauss-Jordan on [a | b] in place. Returns the pivot column of each pivot row. Entries that
 * end up below the tolerance are set to exactly 0, so rref shows clean zeros.
 */
function gaussJordan(m: Matrix, nCols: number, tol: number): number[] {
  const n = rows(m);
  const width = cols(m);
  const pivots: number[] = [];
  let r = 0;
  for (let c = 0; c < nCols && r < n; c++) {
    let p = r;
    for (let i = r + 1; i < n; i++) if (Math.abs(m[i]![c]!) > Math.abs(m[p]![c]!)) p = i;
    if (Math.abs(m[p]![c]!) <= tol) {
      for (let i = r; i < n; i++) m[i]![c] = 0;
      continue;
    }
    [m[p], m[r]] = [m[r]!, m[p]!];
    const mr = m[r]!;
    const pv = mr[c]!;
    for (let j = 0; j < width; j++) mr[j]! /= pv;
    mr[c] = 1;
    for (let i = 0; i < n; i++) {
      if (i === r) continue;
      const mi = m[i]!;
      const f = mi[c]!;
      if (f === 0) continue;
      for (let j = 0; j < width; j++) mi[j]! -= f * mr[j]!;
      mi[c] = 0;
    }
    pivots.push(c);
    r++;
  }
  for (const row of m) for (let j = 0; j < width; j++) if (Math.abs(row[j]!) <= tol) row[j] = 0;
  return pivots;
}

/** Reduced row echelon form. */
export function rref(a: Matrix): Matrix {
  checkMatrix(a, 'A');
  const m = a.map((row) => row.slice());
  gaussJordan(m, cols(m), PIVOT_TOL * scale(a));
  return m;
}

/** Inverse; a Domain error when the matrix is singular. */
export function inverse(a: Matrix): Matrix {
  const n = square(a, 'The inverse');
  const m = a.map((row, i) => [...row, ...identity(n)[i]!]);
  const pivots = gaussJordan(m, n, PIVOT_TOL * scale(a));
  if (pivots.length < n) throw new MathError('Domain', 'The matrix is singular (no inverse)');
  return m.map((row) => row.slice(n));
}

/** x with Ax = b (b is one column, as a list). Domain error when there is no single answer. */
export function solveLinear(a: Matrix, b: number[]): number[] {
  const n = square(a, 'Solving Ax = b');
  if (b.length !== n) throw new MathError('Arguments', `b needs ${n} values, one per row of A`);
  if (!b.every(Number.isFinite)) throw new MathError('Domain', 'b has an entry that is not a number');
  const m = a.map((row, i) => [...row, b[i]!]);
  const pivots = gaussJordan(m, n, PIVOT_TOL * scale(a));
  if (pivots.length < n) {
    const inconsistent = m.some((row) => row.slice(0, n).every((v) => v === 0) && row[n] !== 0);
    throw new MathError('Domain', inconsistent ? 'The system has no solution' : 'The system has infinitely many solutions');
  }
  return m.map((row) => row[n]!);
}
