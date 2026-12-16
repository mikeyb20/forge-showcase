// packages/forge-sdk/src/math/lexer.ts
// Turns a line of text into tokens. Accepts the usual ASCII operators plus the symbols a
// keypad or phone keyboard produces (× ÷ − π θ).

import { MathError } from './errors';

export type MathTokenType =
  | 'num'
  | 'name'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'lbracket'
  | 'rbracket'
  | 'comma'
  | 'eq'
  | 'end';

export interface MathToken {
  type: MathTokenType;
  /** Operator for 'op' ('+','-','*','/','^','!','%', and '<','<=','>','>=','==','!='); name text for 'name'. */
  text: string;
  value: number;
  pos: number;
}

const OP_ALIASES: Record<string, string> = {
  '+': '+',
  '-': '-',
  '−': '-',
  '*': '*',
  '×': '*',
  '·': '*',
  '/': '/',
  '÷': '/',
  '^': '^',
  '!': '!',
  '%': '%',
  '°': '°',
  '∠': '∠',
  '<': '<',
  '>': '>',
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '√': '√',
};

// Two-character comparisons (M-33, AC-161), read before their one-character prefixes.
const TWO_CHAR_OPS: Record<string, string> = { '<=': '<=', '>=': '>=', '==': '==', '!=': '!=', '->': 'to' };

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= '0' && c <= '9';
}

// ASCII letters, Greek letters (π, θ) and '_'. Digits are allowed after the first char.
// A plain range check rather than a Unicode property regex, which older Hermes lacks.
function isNameStart(c: string | undefined): boolean {
  if (c === undefined) return false;
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || (c >= '\u0391' && c <= '\u03c9');
}

function isNamePart(c: string | undefined): boolean {
  return isNameStart(c) || isDigit(c);
}

function tok(type: MathTokenType, text: string, pos: number, value = 0): MathToken {
  return { type, text, value, pos };
}

// An exponent marker 'e' / 'E' only belongs to the number when digits follow it
// (optionally after a sign); otherwise "2e" is 2 times the constant e.
function exponentLength(src: string, i: number): number {
  const c = src[i];
  if (c !== 'e' && c !== 'E') return 0;
  let j = i + 1;
  if (src[j] === '+' || src[j] === '-') j++;
  if (!isDigit(src[j])) return 0;
  while (isDigit(src[j])) j++;
  return j - i;
}

const BASES: Record<string, { base: number; digits: RegExp }> = {
  x: { base: 16, digits: /[0-9a-fA-F]/ },
  o: { base: 8, digits: /[0-7]/ },
  b: { base: 2, digits: /[01]/ },
};

// 0x1F, 0o17, 0b101 (AC-106). Only when a valid digit follows, so "0x" alone stays 0 times x.
function readBaseLiteral(src: string, start: number): { token: MathToken; next: number } | null {
  if (src[start] !== '0') return null;
  const spec = BASES[(src[start + 1] ?? '').toLowerCase()];
  if (!spec || !spec.digits.test(src[start + 2] ?? '')) return null;
  let i = start + 2;
  while (i < src.length && spec.digits.test(src[i]!)) i++;
  const text = src.slice(start, i);
  const value = parseInt(text.slice(2), spec.base);
  if (!Number.isSafeInteger(value)) throw new MathError('Overflow', 'Number too large', start);
  return { token: tok('num', text, start, value), next: i };
}

function readNumber(src: string, start: number): { token: MathToken; next: number } {
  const based = readBaseLiteral(src, start);
  if (based) return based;
  let i = start;
  while (isDigit(src[i])) i++;
  if (src[i] === '.') {
    i++;
    while (isDigit(src[i])) i++;
  }
  const mantissa = src.slice(start, i);
  if (mantissa === '.') throw new MathError('Syntax', 'A lone "." is not a number', start);
  if (src[i] === '.') throw new MathError('Syntax', 'A number has two decimal points', i);
  i += exponentLength(src, i);
  const text = src.slice(start, i);
  const value = Number(text);
  if (!Number.isFinite(value)) throw new MathError('Overflow', 'Number too large', start);
  return { token: tok('num', text, start, value), next: i };
}

/** Tokenize one line. Throws MathError('Syntax') on a character it cannot read. */
export function tokenize(src: string): MathToken[] {
  const out: MathToken[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t') {
      i++;
    } else if (isDigit(c) || c === '.') {
      const r = readNumber(src, i);
      out.push(r.token);
      i = r.next;
    } else if (c === '°' && (src[i + 1] === 'C' || src[i + 1] === 'F') && !isNamePart(src[i + 2])) {
      out.push(tok('name', `°${src[i + 1]}`, i)); // °C, °F units (M-38); 30° stays degrees
      i += 2;
    } else if (c === '→') {
      out.push(tok('op', 'to', i)); // unit conversion (M-38)
      i++;
    } else if (c === '\u221e') {
      out.push(tok('name', '∞', i)); // infinity, for limit(…, x, ∞)
      i++;
    } else if (isNameStart(c)) {
      const start = i;
      while (isNamePart(src[i])) i++;
      out.push(tok('name', src.slice(start, i), start));
    } else if (TWO_CHAR_OPS[src.slice(i, i + 2)] !== undefined) {
      out.push(tok('op', TWO_CHAR_OPS[src.slice(i, i + 2)]!, i));
      i += 2;
    } else if (c === '*' && src[i + 1] === '*') {
      out.push(tok('op', '^', i)); // '**' is accepted as power
      i += 2;
    } else if (OP_ALIASES[c] !== undefined) {
      out.push(tok('op', OP_ALIASES[c], i));
      i++;
    } else if (c === '(') {
      out.push(tok('lparen', c, i++));
    } else if (c === ')') {
      out.push(tok('rparen', c, i++));
    } else if (c === '[') {
      out.push(tok('lbracket', c, i++));
    } else if (c === ']') {
      out.push(tok('rbracket', c, i++));
    } else if (c === ',') {
      out.push(tok('comma', c, i++));
    } else if (c === '=') {
      out.push(tok('eq', c, i++));
    } else {
      throw new MathError('Syntax', `Unexpected "${c}"`, i);
    }
  }
  out.push(tok('end', '', src.length));
  return out;
}
