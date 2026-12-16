// packages/forge-sdk/src/math/ast.ts
// Syntax tree produced by parser.ts. Plain JSON-friendly objects so a session (and its user
// functions) can be stored and restored.

export type MathCompareOp = '<' | '<=' | '>' | '>=' | '==' | '!=';
/** 'to' converts units: 60 mi/h to km/h (M-38). */
export type MathBinaryOp = '+' | '-' | '*' | '/' | '^' | '∠' | 'to' | MathCompareOp;
export type MathPostfixOp = '!' | '%' | '°';

export type MathNode =
  | { type: 'num'; value: number }
  | { type: 'name'; name: string; pos: number }
  | { type: 'neg'; arg: MathNode }
  | { type: 'binary'; op: MathBinaryOp; left: MathNode; right: MathNode }
  | { type: 'postfix'; op: MathPostfixOp; arg: MathNode }
  | { type: 'call'; name: string; args: MathNode[]; pos: number }
  /** [a, b, c]: a list, or a matrix when every item is a list of the same length (M-33). */
  | { type: 'list'; items: MathNode[]; pos: number }
  /** target[index], counted from 1: L[2], M[1][2] (M-33). */
  | { type: 'index'; target: MathNode; index: MathNode; pos: number };

/** A whole input line: an expression, a variable assignment or a function definition. */
export const MATH_COMPARE_OPS: readonly MathCompareOp[] = ['<', '<=', '>', '>=', '==', '!='];

export type MathStatement =
  | { type: 'expr'; expr: MathNode }
  | { type: 'assign'; name: string; expr: MathNode }
  | { type: 'define'; name: string; params: string[]; body: MathNode };
