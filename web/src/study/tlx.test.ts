import { describe, expect, it } from 'vitest';
import type { TlxRatings } from '../core/types.ts';
import { TLX_MAX, TLX_STEP, TLX_SUBSCALES, isValidTlx, rtlx, snapTlxRating } from './tlx.ts';

const ratings: TlxRatings = {
  mental: 70,
  physical: 25,
  temporal: 40,
  performance: 30,
  effort: 65,
  frustration: 50,
};

describe('NASA-TLX definitions', () => {
  it('defines the six subscales in the standard order, one per rating field', () => {
    expect(TLX_SUBSCALES.map((s) => s.key)).toEqual([
      'mental',
      'physical',
      'temporal',
      'performance',
      'effort',
      'frustration',
    ]);
    expect(new Set(TLX_SUBSCALES.map((s) => s.key))).toEqual(new Set(Object.keys(ratings)));
    for (const s of TLX_SUBSCALES) {
      expect(s.title.length).toBeGreaterThan(0);
      expect(s.question.endsWith('?')).toBe(true);
    }
  });

  it('anchors Performance Perfect ↔ Failure and every other scale Very Low ↔ Very High', () => {
    for (const s of TLX_SUBSCALES) {
      const anchors = s.key === 'performance' ? ['Perfect', 'Failure'] : ['Very Low', 'Very High'];
      expect([s.low, s.high]).toEqual(anchors);
    }
  });

  it('uses 21 ticks: 0–100 in steps of 5', () => {
    expect(TLX_STEP).toBe(5);
    expect(TLX_MAX / TLX_STEP + 1).toBe(21);
  });
});

describe('TLX scoring', () => {
  it('computes RTLX as the unweighted mean', () => {
    expect(rtlx(ratings)).toBeCloseTo(280 / 6);
    expect(rtlx({ ...ratings, mental: 0, physical: 0, temporal: 0, performance: 0, effort: 0, frustration: 0 })).toBe(0);
  });

  it('snaps slider values to the nearest valid rating', () => {
    expect(snapTlxRating(37.4)).toBe(35);
    expect(snapTlxRating(37.5)).toBe(40);
    expect(snapTlxRating(-3)).toBe(0);
    expect(snapTlxRating(104)).toBe(100);
  });

  it('validates complete ratings', () => {
    expect(isValidTlx(ratings)).toBe(true);
    expect(isValidTlx({ ...ratings, effort: 52 })).toBe(false);
    expect(isValidTlx({ ...ratings, effort: 105 })).toBe(false);
    expect(isValidTlx({ ...ratings, effort: Number.NaN })).toBe(false);
  });
});
