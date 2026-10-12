/**
 * Small deterministic random-number helpers for counterbalancing and phrase sampling.
 *
 * Every random choice in the study protocol must be reproducible from the participant number
 * alone, so the experimenter (and the analysis) can regenerate any participant's plan.
 * `Math.random` is therefore never used in `src/study`.
 */

/**
 * mulberry32: a fast 32-bit PRNG (Tommy Ettinger, public domain) with a full 2^32 period.
 * Returns a generator of floats in [0, 1). Only the low 32 bits of `seed` are used.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates shuffle driven by mulberry32(seed). Returns a new array; the input is untouched. */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * Derives an independent seed from `seed` and a purpose label, so different random choices for
 * the same participant (phrase order, blind labels, ...) do not share one stream.
 * FNV-1a hash of the label, xor-ed with the seed, then the murmur3 32-bit finaliser.
 */
export function deriveSeed(seed: number, salt: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < salt.length; i++) {
    h ^= salt.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h = (h ^ seed) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
