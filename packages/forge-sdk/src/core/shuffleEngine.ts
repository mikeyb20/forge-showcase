export type RNG = () => number;

export interface ShuffleOptions {
  rng?: RNG;
  keepIndex?: number;
}

export function shuffle(length: number, opts: ShuffleOptions = {}): number[] {
  if (length <= 0) return [];
  const rng = opts.rng ?? Math.random;
  const indices: number[] = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = indices[i]!;
    indices[i] = indices[j]!;
    indices[j] = tmp;
  }
  const keep = opts.keepIndex;
  if (typeof keep === 'number' && keep >= 0 && keep < length) {
    const pos = indices.indexOf(keep);
    if (pos > 0) {
      const head = indices[0]!;
      indices[0] = indices[pos]!;
      indices[pos] = head;
    }
  }
  return indices;
}
