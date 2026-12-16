import type { RNG } from './shuffleEngine.ts';

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  jitter?: number;
  rng?: RNG;
}

export function backoffDelay(attempt: number, opts: BackoffOptions = {}): number {
  const base = opts.baseMs ?? 1000;
  const max = opts.maxMs ?? 30000;
  const jitter = opts.jitter ?? 1000;
  const rng = opts.rng ?? Math.random;
  const a = attempt < 0 ? 0 : attempt;
  const exp = base * Math.pow(2, a);
  const withJitter = exp + rng() * jitter;
  return Math.min(withJitter, max);
}
