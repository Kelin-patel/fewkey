/**
 * Text-entry performance metrics.
 *
 * References
 *  - Wobbrock (2007), "Measures of text entry performance": WPM = (|T| − 1) / S × 60 × 1/5.
 *  - Soukoreff & MacKenzie (2001, 2003): MSD error rate = MSD(P, T) / max(|P|, |T|).
 *  - KSPC = selections / |T|.
 */

/** Levenshtein distance between two sequences (characters or words). */
export function editDistance<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m;
  if (m === 0) return n;
  let prev = new Array<number>(m + 1);
  let cur = new Array<number>(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}

/** Normalize a transcription for comparison: lowercase, collapse whitespace, trim. */
export function normalizeText(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function splitWords(s: string): string[] {
  const n = normalizeText(s);
  return n.length === 0 ? [] : n.split(' ');
}

/**
 * Words per minute. `transcribed` is the final text T, `seconds` is S, measured from the
 * first selection to the last selection of the trial. Returns 0 for degenerate input.
 */
export function wordsPerMinute(transcribed: string, seconds: number): number {
  const len = normalizeText(transcribed).length;
  if (seconds <= 0 || len <= 1) return 0;
  return ((len - 1) / seconds) * 60 * (1 / 5);
}

/** Character error rate (%) via minimum string distance. */
export function msdErrorRate(presented: string, transcribed: string): number {
  const p = normalizeText(presented);
  const t = normalizeText(transcribed);
  const denom = Math.max(p.length, t.length);
  if (denom === 0) return 0;
  return (editDistance(p, t) / denom) * 100;
}

/** Word error rate (%) = word-level edit distance / number of reference words. */
export function wordErrorRate(presented: string, transcribed: string): number {
  const p = splitWords(presented);
  const t = splitWords(transcribed);
  if (p.length === 0) return t.length === 0 ? 0 : 100;
  return (editDistance(p, t) / p.length) * 100;
}

/** Keystrokes (selections) per character of the final transcription. */
export function kspc(selections: number, transcribed: string): number {
  const len = normalizeText(transcribed).length;
  return len === 0 ? 0 : selections / len;
}

export function mean(xs: number[]): number {
  return xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function sd(xs: number[]): number {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/**
 * The q-quantile (q in [0, 1]) with linear interpolation between order statistics
 * (Hyndman & Fan type 7, the default of numpy.percentile and R's quantile), so the Python
 * analysis reproduces it exactly. NaN for an empty sample.
 */
export function percentile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
