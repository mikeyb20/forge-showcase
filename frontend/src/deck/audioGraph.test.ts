import { describe, expect, it, vi } from 'vitest';
import { ensureDeckGraph, isSameOriginSource } from './audioGraph.ts';
import { EQ_BANDS } from './settings.ts';

/** Minimal stand-in for the Web Audio nodes the graph uses. Records connections. */
function makeFakeCtx(opts: { state?: AudioContextState; failSource?: boolean } = {}) {
  const connections: Array<[string, string]> = [];
  const node = (name: string, extra: object = {}) => {
    const n = {
      name,
      connect(to: { name: string }) {
        connections.push([name, to.name]);
        return to;
      },
      ...extra,
    };
    return n;
  };
  const param = (v = 0) => ({ value: v });
  const filters: Array<{ type: string; frequency: { value: number }; gain: { value: number }; Q: { value: number } }> = [];
  const resume = vi.fn(() => Promise.resolve());
  const close = vi.fn(() => Promise.resolve());
  const instances: Array<{ state: AudioContextState } & EventTarget> = [];

  class FakeCtx extends EventTarget {
    state: AudioContextState = opts.state ?? 'suspended';
    sampleRate = 48000;
    destination = node('destination');
    resume = resume;
    close = close;
    constructor() {
      super();
      instances.push(this);
    }
    createAnalyser() {
      return node('analyser', { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 1024 });
    }
    createBiquadFilter() {
      const f = node(`eq${filters.length}`, { type: '', frequency: param(), gain: param(), Q: param() });
      filters.push(f as never);
      return f;
    }
    createMediaElementSource() {
      if (opts.failSource) throw new Error('already connected');
      return node('source');
    }
  }
  return { Ctor: FakeCtx as unknown as new () => AudioContext, connections, filters, resume, close, instances };
}

function audioAt(src: string): HTMLAudioElement {
  const a = document.createElement('audio');
  if (src) a.src = src;
  return a;
}

describe('ensureDeckGraph', () => {
  it('wires source → 7 filters → analyser → speakers with the saved EQ', () => {
    const fake = makeFakeCtx();
    const audio = audioAt('/api/v1/media/1/stream');
    const g = ensureDeckGraph(audio, { eq: [6, 0, 0, 0, 0, 0, -3], smoothing: 0.5 }, fake.Ctor);
    expect(g).not.toBeNull();
    expect(fake.filters).toHaveLength(EQ_BANDS.length);
    expect(fake.filters[0]!.type).toBe('lowshelf');
    expect(fake.filters[6]!.type).toBe('highshelf');
    expect(fake.filters[3]!.type).toBe('peaking');
    expect(fake.filters.map((f) => f.frequency.value)).toEqual([...EQ_BANDS]);
    expect(fake.filters[0]!.gain.value).toBe(6);
    expect(fake.filters[6]!.gain.value).toBe(-3);
    expect(fake.connections).toEqual([
      ['eq0', 'eq1'],
      ['eq1', 'eq2'],
      ['eq2', 'eq3'],
      ['eq3', 'eq4'],
      ['eq4', 'eq5'],
      ['eq5', 'eq6'],
      ['eq6', 'analyser'],
      ['analyser', 'destination'],
      ['source', 'eq0'],
    ]);
    expect(g!.analyser.smoothingTimeConstant).toBe(0.5);
    expect(g!.sampleRate).toBe(48000);
  });

  it('attaches once per element', () => {
    const fake = makeFakeCtx();
    const audio = audioAt('');
    const first = ensureDeckGraph(audio, { eq: [0, 0, 0, 0, 0, 0, 0], smoothing: 0.7 }, fake.Ctor);
    const second = ensureDeckGraph(audio, { eq: [0, 0, 0, 0, 0, 0, 0], smoothing: 0.7 }, fake.Ctor);
    expect(second).toBe(first);
    expect(fake.instances).toHaveLength(1);
  });

  it('resumes a suspended context on the next user gesture, never from the play event', () => {
    const fake = makeFakeCtx();
    const audio = audioAt('');
    ensureDeckGraph(audio, { eq: [0, 0, 0, 0, 0, 0, 0], smoothing: 0.7 }, fake.Ctor);
    expect(fake.resume).toHaveBeenCalledTimes(1); // the attaching call may itself be a gesture
    audio.dispatchEvent(new Event('play'));
    expect(fake.resume).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new Event('pointerdown'));
    expect(fake.resume).toHaveBeenCalledTimes(2);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    expect(fake.resume).toHaveBeenCalledTimes(3); // still suspended: keep trying on gestures

    // Once running, the listener goes away.
    const ctx = fake.instances[0]!;
    ctx.state = 'running';
    ctx.dispatchEvent(new Event('statechange'));
    document.dispatchEvent(new Event('pointerdown'));
    expect(fake.resume).toHaveBeenCalledTimes(3);

    // Suspended again later (device taken, interruption): re-armed.
    ctx.state = 'suspended';
    ctx.dispatchEvent(new Event('statechange'));
    document.dispatchEvent(new Event('pointerdown'));
    expect(fake.resume).toHaveBeenCalledTimes(4);
  });

  it('clamps EQ and smoothing updates', () => {
    const fake = makeFakeCtx({ state: 'running' });
    const g = ensureDeckGraph(audioAt(''), { eq: [0, 0, 0, 0, 0, 0, 0], smoothing: 0.7 }, fake.Ctor)!;
    g.setBand(2, 40);
    expect(fake.filters[2]!.gain.value).toBe(12);
    g.setEq([1, 2, 3]);
    expect(fake.filters.map((f) => f.gain.value)).toEqual([1, 2, 3, 0, 0, 0, 0]);
    g.setSmoothing(5);
    expect(g.analyser.smoothingTimeConstant).toBe(0.95);
    expect(fake.resume).not.toHaveBeenCalled(); // already running
  });

  it('leaves playback alone when it cannot attach', () => {
    expect(ensureDeckGraph(null, { eq: [], smoothing: 0 })).toBeNull();
    expect(ensureDeckGraph(audioAt(''), { eq: [], smoothing: 0 }, null)).toBeNull();

    const crossOrigin = makeFakeCtx();
    expect(
      ensureDeckGraph(audioAt('https://elsewhere.example/a.mp3'), { eq: [], smoothing: 0 }, crossOrigin.Ctor),
    ).toBeNull();
    expect(crossOrigin.filters).toHaveLength(0);

    const taken = makeFakeCtx({ failSource: true });
    const audio = audioAt('');
    expect(ensureDeckGraph(audio, { eq: [], smoothing: 0 }, taken.Ctor)).toBeNull();
    expect(taken.close).toHaveBeenCalled();
    // Nothing was cached for the element: a later attach builds a fresh graph.
    const later = makeFakeCtx();
    expect(ensureDeckGraph(audio, { eq: [], smoothing: 0 }, later.Ctor)).not.toBeNull();
    expect(later.instances).toHaveLength(1);
  });
});

describe('isSameOriginSource', () => {
  it('accepts relative, same-origin, blob and empty sources', () => {
    const origin = 'http://localhost:3000';
    expect(isSameOriginSource(audioAt(''), origin)).toBe(true);
    expect(isSameOriginSource({ currentSrc: '', src: '/api/v1/media/2/stream' } as HTMLMediaElement, origin)).toBe(true);
    expect(isSameOriginSource({ currentSrc: 'http://localhost:3000/x', src: '' } as HTMLMediaElement, origin)).toBe(true);
    expect(isSameOriginSource({ currentSrc: 'blob:http://localhost:3000/abc', src: '' } as HTMLMediaElement, origin)).toBe(true);
    expect(isSameOriginSource({ currentSrc: 'http://localhost:8080/x', src: '' } as HTMLMediaElement, origin)).toBe(false);
  });
});
