// packages/forge-sdk/src/math/index.ts
// Forge's own math engine (D-44, F-22). Public surface re-exported from the SDK root.

export * from './ast';
export * from './errors';
export { tokenize as tokenizeMath, type MathToken, type MathTokenType } from './lexer';
export { parseExpression, parseStatement, type MathParseOptions } from './parser';
export * from './values';
export {
  MATH_FUNCTIONS,
  MATH_CONSTANTS,
  factorial,
  gamma,
  nthRoot,
  isReservedName,
  lookupFunction,
  lookupConstant,
  callReal,
  type AngleMode,
  type MathFunctionDef,
} from './functions';
export * from './evaluate';
export * from './compile';
export * from './format';
export * from './history';
export * from './plot';
export * from './analyse';
export * from './graphState';
export * from './complex';
export * from './numtools';
export * from './prob';
export * from './matrix';
export * from './stats';
export * from './regress';
export * from './solve';
export * from './calculus';
export * from './tools';
export * from './plotView';
export * from './collections';
export * from './calculate';
// Symbolic layer (M-35): namespaced, because its add/mul/pow work on expressions, not values.
export * as cas from './cas';
export * as rational from './rational';
// Units and constants (M-38): namespaced, because qMul/qDiv clash with the rational names.
export * as units from './units';
export * from './stats2';
export * from './graph2';
export * from './ode';
export * from './graph3d';
export * from './graph4d';
export * from './finance';
export * from './handoff';
