import { describe, expect, it } from 'vitest';
import { deriveSeed, mulberry32, seededShuffle } from './rng.ts';

/** The published reference implementation (Tommy Ettinger), verbatim apart from typing. */
function referenceMulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('mulberry32', () => {
  it('matches the reference implementation', () => {
    for (const seed of [0, 1, 2, 42, 123456789, 0xffffffff]) {
      const ours = mulberry32(seed);
      const ref = referenceMulberry32(seed);
      for (let i = 0; i < 1000; i++) expect(ours()).toBe(ref());
    }
  });

  it('returns floats in [0, 1) with a plausible mean', () => {
    const rand = mulberry32(7);
    let sum = 0;
    for (let i = 0; i < 10_000; i++) {
      const x = rand();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      sum += x;
    }
    expect(sum / 10_000).toBeCloseTo(0.5, 1);
  });
});

describe('seededShuffle', () => {
  const items = Array.from({ length: 50 }, (_, i) => i);

  it('returns a permutation without touching the input', () => {
    const copy = [...items];
    const out = seededShuffle(items, 3);
    expect(items).toEqual(copy);
    expect([...out].sort((a, b) => a - b)).toEqual(items);
    expect(out).not.toEqual(items);
  });

  it('is deterministic per seed and differs between seeds', () => {
    expect(seededShuffle(items, 11)).toEqual(seededShuffle(items, 11));
    expect(seededShuffle(items, 11)).not.toEqual(seededShuffle(items, 12));
  });

  it('handles empty and single-element arrays', () => {
    expect(seededShuffle([], 1)).toEqual([]);
    expect(seededShuffle(['x'], 1)).toEqual(['x']);
  });

  it('draws all 6 orders of 3 items about equally often over many seeds', () => {
    const counts = new Map<string, number>();
    for (let seed = 1; seed <= 6000; seed++) {
      const k = seededShuffle(['a', 'b', 'c'], seed).join('');
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    expect(counts.size).toBe(6);
    // Expected 1000 each; ±15% is > 5 SD (SD ≈ 29), so this only fails on real bias.
    for (const n of counts.values()) expect(Math.abs(n - 1000)).toBeLessThan(150);
  });
});

describe('deriveSeed', () => {
  it('is a deterministic uint32 that depends on both seed and salt', () => {
    const s = deriveSeed(5, 'decoder-labels');
    expect(s).toBe(deriveSeed(5, 'decoder-labels'));
    expect(Number.isInteger(s) && s >= 0 && s <= 0xffffffff).toBe(true);
    expect(deriveSeed(5, 'other')).not.toBe(s);
    expect(deriveSeed(6, 'decoder-labels')).not.toBe(s);
  });
});
