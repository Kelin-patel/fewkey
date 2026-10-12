/**
 * NASA Task Load Index, raw (unweighted) form (RTLX).
 *
 * Hart & Staveland (1988), "Development of NASA-TLX", Advances in Psychology 52:139–183;
 * Hart (2006), "NASA-Task Load Index (NASA-TLX); 20 years later", Proc. HFES 50:904–908.
 * Questions are the one-line short form (Arif lab reproduction); see
 * docs/research/methodology-data.md §5.
 *
 * Each scale is a line of 20 equal intervals (21 ticks), scored 0–100 in steps of 5. The
 * Performance scale runs from Perfect (left, 0) to Failure (right, 100), so on every scale a
 * higher score means more workload, and RTLX is the plain mean of the six ratings.
 * DOM-free.
 */
import type { TlxRatings } from '../core/types.ts';

export type TlxKey = keyof TlxRatings;

export interface TlxSubscale {
  key: TlxKey;
  title: string;
  question: string;
  /** Anchor at the left end (score 0). */
  low: string;
  /** Anchor at the right end (score 100). */
  high: string;
}

export const TLX_SUBSCALES: readonly TlxSubscale[] = [
  {
    key: 'mental',
    title: 'Mental Demand',
    question: 'How mentally demanding was the task?',
    low: 'Very Low',
    high: 'Very High',
  },
  {
    key: 'physical',
    title: 'Physical Demand',
    question: 'How physically demanding was the task?',
    low: 'Very Low',
    high: 'Very High',
  },
  {
    key: 'temporal',
    title: 'Temporal Demand',
    question: 'How hurried or rushed was the pace of the task?',
    low: 'Very Low',
    high: 'Very High',
  },
  {
    key: 'performance',
    title: 'Performance',
    question: 'How successful were you in accomplishing what you were asked to do?',
    low: 'Perfect',
    high: 'Failure',
  },
  {
    key: 'effort',
    title: 'Effort',
    question: 'How hard did you have to work to accomplish your level of performance?',
    low: 'Very Low',
    high: 'Very High',
  },
  {
    key: 'frustration',
    title: 'Frustration',
    question: 'How insecure, discouraged, irritated, stressed, and annoyed were you?',
    low: 'Very Low',
    high: 'Very High',
  },
];

/** Rating resolution: 20 intervals over 0–100. */
export const TLX_STEP = 5;
export const TLX_MAX = 100;

/** Snaps a raw slider value to the nearest valid rating (multiple of 5 in 0–100). */
export function snapTlxRating(value: number): number {
  const snapped = Math.round(value / TLX_STEP) * TLX_STEP;
  return Math.min(TLX_MAX, Math.max(0, snapped));
}

/** True when every subscale holds a valid rating (a multiple of 5 in 0–100). */
export function isValidTlx(ratings: TlxRatings): boolean {
  return TLX_SUBSCALES.every(({ key }) => {
    const v = ratings[key];
    return Number.isInteger(v) && v >= 0 && v <= TLX_MAX && v % TLX_STEP === 0;
  });
}

/** Raw TLX: the unweighted mean of the six ratings (0–100, higher = more workload). */
export function rtlx(ratings: TlxRatings): number {
  return TLX_SUBSCALES.reduce((sum, { key }) => sum + ratings[key], 0) / TLX_SUBSCALES.length;
}
