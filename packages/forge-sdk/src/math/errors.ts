// packages/forge-sdk/src/math/errors.ts
// Named math errors (AC-89). The engine throws MathError internally and the public entry
// points (evaluate.ts) catch it and return a result, so callers never see an exception.

export type MathErrorKind =
  | 'Syntax'
  | 'Domain'
  | 'DivideByZero'
  | 'Overflow'
  | 'Undefined'
  | 'Arguments'
  | 'TooDeep'
  | 'TooLong';

export class MathError extends Error {
  readonly kind: MathErrorKind;
  /** Character offset in the source line, when the error points at one. */
  readonly pos: number | undefined;

  constructor(kind: MathErrorKind, message: string, pos?: number) {
    super(message);
    this.name = 'MathError';
    this.kind = kind;
    this.pos = pos;
  }
}

/** Plain, serialisable form of a MathError, as returned in results. */
export interface MathErrorInfo {
  kind: MathErrorKind;
  message: string;
  pos?: number;
}

export function toErrorInfo(e: MathError): MathErrorInfo {
  return e.pos === undefined
    ? { kind: e.kind, message: e.message }
    : { kind: e.kind, message: e.message, pos: e.pos };
}

const LABELS: Record<MathErrorKind, string> = {
  Syntax: 'Syntax error',
  Domain: 'Domain error',
  DivideByZero: 'Divide by zero',
  Overflow: 'Overflow',
  Undefined: 'Undefined name',
  Arguments: 'Wrong arguments',
  TooDeep: 'Too deep',
  TooLong: 'Too long',
};

/** Short user-facing name of an error kind, e.g. "Domain error". */
export function mathErrorLabel(kind: MathErrorKind): string {
  return LABELS[kind];
}
