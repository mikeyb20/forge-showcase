import { describe, it, expect } from 'vitest';
import { base64ToUint8Array } from './base64.ts';

describe('base64ToUint8Array', () => {
  it('returns an empty Uint8Array for an empty string', () => {
    const out = base64ToUint8Array('');
    expect(out).toBeInstanceOf(Uint8Array);
    expect(out.length).toBe(0);
  });

  it('decodes "hello" round-trip from btoa', () => {
    const out = base64ToUint8Array(btoa('hello'));
    expect(Array.from(out)).toEqual([104, 101, 108, 108, 111]);
  });

  it('round-trips 1024 random bytes byte-for-byte', () => {
    const original = new Uint8Array(1024);
    for (let i = 0; i < original.length; i++) {
      original[i] = Math.floor(Math.random() * 256);
    }
    let binary = '';
    for (let i = 0; i < original.length; i++) {
      binary += String.fromCharCode(original[i]!);
    }
    const b64 = btoa(binary);
    const out = base64ToUint8Array(b64);
    expect(out.length).toBe(original.length);
    for (let i = 0; i < original.length; i++) {
      expect(out[i]).toBe(original[i]);
    }
  });
});
