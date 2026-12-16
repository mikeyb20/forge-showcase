// packages/forge-sdk/src/math/parser.ts
// Pratt parser (AC-86). Precedence, lowest to highest:
//   + -            left
//   * / implicit   left      (2x, 3(4+1), 2pi; same rank as *, so 1/2x = (1/2)x)
//   unary -        prefix    (-2^2 = -(2^2))
//   ^              right     (2^3^2 = 2^9; the exponent may carry its own sign: 2^-1)
//   ! % °          postfix   (5! , 50%, 30° = 30 degrees in either angle mode)
//   ∠              between + and *: r∠θ is the complex number in polar form (AC-105)
//   < <= > >= == != lowest, left: 1 when true, 0 when false (M-33, AC-161)
//   [ ]            [1, 2, 3] is a list, [[1, 2], [3, 4]] a matrix; L[2] indexes from 1
// No unary plus, so "1++2" stays a syntax error, as it was on the keypad.

import { MATH_COMPARE_OPS, type MathBinaryOp, type MathNode, type MathStatement } from './ast';
import { MathError } from './errors';
import { tokenize, type MathToken } from './lexer';
import { isUnitName } from './units';

export interface MathParseOptions {
  /** Allow "2x", "3(4+1)", "(1)(2)". Default true. The keypad turns it off. */
  implicitMultiplication?: boolean;
}

const MAX_DEPTH = 200;

const BP_TO = 2; // 60 mi/h to km/h: lowest of all (M-38)
const BP_COMPARE = 5;
const BP_ADD = 10;
const BP_ANGLE = 15; // r∠θ: below * so 2*3∠45 is (2*3)∠45, above + so 1 + 2∠45 adds
const BP_MUL = 20;
const BP_NEG = 25;
const BP_POW = 30;
const BP_POSTFIX = 40;

function bindingPower(op: string): number {
  if (op === '^') return BP_POW;
  if (op === '*' || op === '/') return BP_MUL;
  if (op === '∠') return BP_ANGLE;
  if (op === 'to') return BP_TO;
  if ((MATH_COMPARE_OPS as readonly string[]).includes(op)) return BP_COMPARE;
  return BP_ADD;
}

function describe(t: MathToken): string {
  if (t.type === 'end') return 'end of line';
  return `"${t.text}"`;
}

class Parser {
  private i = 0;
  private depth = 0;
  private readonly toks: MathToken[];
  private readonly implicit: boolean;

  constructor(toks: MathToken[], implicit: boolean) {
    this.toks = toks;
    this.implicit = implicit;
  }

  peek(offset = 0): MathToken {
    return this.toks[Math.min(this.i + offset, this.toks.length - 1)]!;
  }

  next(): MathToken {
    const t = this.peek();
    if (this.i < this.toks.length - 1) this.i++;
    return t;
  }

  expect(type: MathToken['type'], what: string): MathToken {
    const t = this.peek();
    if (t.type !== type) throw new MathError('Syntax', `Expected ${what}, found ${describe(t)}`, t.pos);
    return this.next();
  }

  parseExpr(minBp: number): MathNode {
    if (++this.depth > MAX_DEPTH) {
      throw new MathError('TooDeep', 'Expression is nested too deeply', this.peek().pos);
    }
    let left = this.nud();
    for (;;) {
      const t = this.peek();
      if (t.type === 'op' && t.text === '√') {
        // 2√2 is 2 times √2.
        if (!this.implicit || BP_MUL <= minBp) break;
        const right = this.parseExpr(BP_MUL);
        left = { type: 'binary', op: '*', left, right };
        continue;
      }
      if (t.type === 'name' && t.text === 'to') {
        // "to" between two expressions converts units; it never multiplies.
        if (BP_TO <= minBp) break;
        this.next();
        const right = this.parseExpr(BP_TO);
        left = { type: 'binary', op: 'to', left, right };
        continue;
      }
      if (t.type === 'op') {
        if (t.text === '!' || t.text === '%' || t.text === '°') {
          if (BP_POSTFIX <= minBp) break;
          this.next();
          left = { type: 'postfix', op: t.text, arg: left };
          continue;
        }
        const lbp = bindingPower(t.text);
        if (lbp <= minBp) break;
        this.next();
        const rbp = t.text === '^' ? lbp - 1 : lbp; // right-assoc for ^
        const right = this.parseExpr(rbp);
        left = { type: 'binary', op: t.text as MathBinaryOp, left, right };
        continue;
      }
      // "L[2]" indexes; after a plain number, "2[1, 2]" is 2 times the list.
      if (t.type === 'lbracket' && !(this.implicit && left.type === 'num')) {
        if (BP_POSTFIX <= minBp) break;
        this.next();
        const index = this.parseExpr(0);
        this.expect('rbracket', '"]"');
        left = { type: 'index', target: left, index, pos: t.pos };
        continue;
      }
      if (this.implicit && (t.type === 'name' || t.type === 'lparen' || t.type === 'lbracket')) {
        if (BP_MUL <= minBp) break;
        const right = this.parseExpr(BP_MUL);
        left = { type: 'binary', op: '*', left, right };
        continue;
      }
      break;
    }
    this.depth--;
    return left;
  }

  private nud(): MathNode {
    const t = this.next();
    switch (t.type) {
      case 'num':
        return this.numberTerm(t.value);
      case 'name':
        if (this.peek().type === 'lparen') return this.call(t);
        return { type: 'name', name: t.text, pos: t.pos };
      case 'lparen': {
        const e = this.parseExpr(0);
        this.expect('rparen', '")"');
        return e;
      }
      case 'lbracket':
        return this.list(t);
      case 'op':
        // -40 °F is minus-forty degrees, not minus (40 °F): the sign joins a number with a unit.
        if (t.text === '-' && this.peek().type === 'num' && this.unitFollows(1)) return this.numberTerm(-this.next().value);
        if (t.text === '-') return { type: 'neg', arg: this.parseExpr(BP_NEG) };
        // √2, √(x + 1): the square root of what follows; √x^2 = √(x^2), like -x^2 (M-35).
        if (t.text === '√') return { type: 'call', name: 'sqrt', args: [this.parseExpr(BP_POW - 1)], pos: t.pos };
        throw new MathError('Syntax', `Unexpected ${describe(t)}`, t.pos);
      default:
        throw new MathError('Syntax', `Unexpected ${describe(t)}`, t.pos);
    }
  }

  /** A unit name at peek(offset) that binds to the number before it (M-38). */
  private unitFollows(offset: number): boolean {
    const u = this.peek(offset);
    // Not t (tonne): t is the parametric graph variable, so 1/2t stays t/2.
    return this.implicit && u.type === 'name' && u.text !== 't' && isUnitName(u.text) && this.peek(offset + 1).type !== 'lparen';
  }

  /**
   * A number and a unit right after it are one term (M-38): 10 m / 2 s = 5 m/s, and 2 m^2
   * is 2·(m^2). Only for unit names, so 1/2x is still x/2.
   */
  private numberTerm(value: number): MathNode {
    const n: MathNode = { type: 'num', value };
    if (!this.unitFollows(0)) return n;
    const u = this.next();
    let unit: MathNode = { type: 'name', name: u.text, pos: u.pos };
    const p = this.peek();
    if (p.type === 'op' && p.text === '^') {
      this.next();
      unit = { type: 'binary', op: '^', left: unit, right: this.parseExpr(BP_POW - 1) };
    }
    return { type: 'binary', op: '*', left: n, right: unit };
  }

  private list(open: MathToken): MathNode {
    const items: MathNode[] = [];
    if (this.peek().type !== 'rbracket') {
      items.push(this.parseExpr(0));
      while (this.peek().type === 'comma') {
        this.next();
        items.push(this.parseExpr(0));
      }
    }
    this.expect('rbracket', '"]"');
    return { type: 'list', items, pos: open.pos };
  }

  private call(nameTok: MathToken): MathNode {
    this.next(); // '('
    const args: MathNode[] = [];
    if (this.peek().type !== 'rparen') {
      args.push(this.parseExpr(0));
      while (this.peek().type === 'comma') {
        this.next();
        args.push(this.parseExpr(0));
      }
    }
    this.expect('rparen', '")"');
    return { type: 'call', name: nameTok.text, args, pos: nameTok.pos };
  }

  finish(): void {
    const t = this.peek();
    if (t.type === 'eq') {
      throw new MathError('Syntax', 'Only a name or f(x) can go left of "="', t.pos);
    }
    if (t.type !== 'end') throw new MathError('Syntax', `Unexpected ${describe(t)}`, t.pos);
  }

  /** If the line starts "name(a, b) =", return the parameter names; else null. */
  definitionParams(): string[] | null {
    if (this.peek(0).type !== 'name' || this.peek(1).type !== 'lparen') return null;
    const params: string[] = [];
    let k = 2;
    for (;;) {
      const p = this.peek(k);
      if (p.type !== 'name') return null;
      params.push(p.text);
      const sep = this.peek(k + 1);
      k += 2;
      if (sep.type === 'rparen') break;
      if (sep.type !== 'comma') return null;
    }
    if (this.peek(k).type !== 'eq') return null;
    this.i += k + 1;
    return params;
  }
}

/** Parse an expression (no "="). Throws MathError. */
export function parseExpression(src: string, opts: MathParseOptions = {}): MathNode {
  const p = new Parser(tokenize(src), opts.implicitMultiplication ?? true);
  if (p.peek().type === 'end') throw new MathError('Syntax', 'Nothing to calculate', 0);
  const e = p.parseExpr(0);
  p.finish();
  return e;
}

/** Parse a line: "expr", "a = expr" or "f(x, y) = expr" (AC-88). Throws MathError. */
export function parseStatement(src: string, opts: MathParseOptions = {}): MathStatement {
  const p = new Parser(tokenize(src), opts.implicitMultiplication ?? true);
  if (p.peek().type === 'end') throw new MathError('Syntax', 'Nothing to calculate', 0);
  const first = p.peek();
  if (first.type === 'name' && p.peek(1).type === 'eq') {
    p.next();
    p.next();
    const expr = p.parseExpr(0);
    p.finish();
    return { type: 'assign', name: first.text, expr };
  }
  const params = p.definitionParams();
  if (params !== null) {
    if (new Set(params).size !== params.length) {
      throw new MathError('Syntax', 'A parameter name is used twice', first.pos);
    }
    const body = p.parseExpr(0);
    p.finish();
    return { type: 'define', name: first.text, params, body };
  }
  const expr = p.parseExpr(0);
  p.finish();
  return { type: 'expr', expr };
}
