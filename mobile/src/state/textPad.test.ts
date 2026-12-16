import { describe, expect, it } from 'vitest';
import { clipPadRight, markdownTailGuard, padForClip } from './textPad.ts';

const PAD = '\u00a0';
const GUARD = ' \u00a0';

describe('padForClip', () => {
  it('appends a single no-break space slot to short labels', () => {
    expect(padForClip('Cancel')).toBe(`Cancel${PAD}`);
    expect(padForClip('Edit').length).toBe(5);
  });

  it('scales padding with label length (one slot per ~10 chars)', () => {
    expect(padForClip('Have an invite? Sign up')).toBe(`Have an invite? Sign up${PAD.repeat(3)}`);
  });

  it('leaves empty strings untouched', () => {
    expect(padForClip('')).toBe('');
  });
});

describe('clipPadRight', () => {
  it('returns 0 for empty text', () => {
    expect(clipPadRight('')).toBe(0);
  });

  it('applies a floor for very short text (overflow exists even when tiny)', () => {
    expect(clipPadRight('hi')).toBe(20);
    expect(clipPadRight('tiny')).toBe(20);
  });

  it('scales with length between the floor and cap', () => {
    expect(clipPadRight('CLIPTEST one two three END')).toBe(Math.round(26 * 4)); // 104
  });

  it('caps long (wrapping) messages so they do not gain a huge gutter', () => {
    const long = 'x'.repeat(80);
    expect(clipPadRight(long)).toBe(110);
  });
});

describe('markdownTailGuard', () => {
  it("appends a space+NBSP to a textgroup's final run", () => {
    // last child (index 2 of 3) under a textgroup -> guarded
    expect(markdownTailGuard('gamma', 'textgroup', 2, 3)).toBe(`gamma${GUARD}`);
    // sole child of a textgroup is also its tail
    expect(markdownTailGuard('plain line no inline', 'textgroup', 0, 1)).toBe(
      `plain line no inline${GUARD}`,
    );
  });

  it('leaves non-final runs of a textgroup untouched', () => {
    expect(markdownTailGuard('start ', 'textgroup', 0, 3)).toBe('start ');
  });

  it('leaves runs inside non-textgroup parents untouched (e.g. link/heading text)', () => {
    // a link's inner text is its last child but must NOT gain a trailing gap
    expect(markdownTailGuard('link text here', 'link', 0, 1)).toBe('link text here');
    expect(markdownTailGuard('words', undefined, 0, 1)).toBe('words');
  });

  it('tolerates a missing sibling count', () => {
    expect(markdownTailGuard('x', 'textgroup', 0, undefined)).toBe('x');
  });
});
