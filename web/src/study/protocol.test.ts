import { describe, expect, it } from 'vitest';
import { CHANNELS, DECODERS, KEY_COUNTS, type Condition, type SessionPlan } from '../core/types.ts';
import { participantPhraseOrder } from './phrases.ts';
import {
  DEFAULT_PROTOCOL,
  countTrials,
  decoderLabels,
  flattenTrials,
  generateSessionPlan,
  planRows,
  planSummary,
  trialsPerSession,
} from './protocol.ts';

const PHRASES = Array.from({ length: 475 }, (_, i) => `phrase number ${i}`);
const plan = (p: number, session = 1, config = DEFAULT_PROTOCOL): SessionPlan =>
  generateSessionPlan(`P${p}`, p, session, PHRASES, config);
const cells = (pl: SessionPlan): Condition[] =>
  pl.blocks.flatMap((b) => b.conditions.map((c) => c.condition));
const cellKey = (c: Condition): string => `${c.channel}/${c.keys}/${c.decoder}`;

describe('generateSessionPlan: structure', () => {
  it('has 57 trials per session with the defaults (3 warm-up + 18 cells × 3)', () => {
    expect(trialsPerSession(DEFAULT_PROTOCOL)).toBe(57);
    for (const s of [1, 2]) {
      expect(countTrials(plan(1, s))).toEqual({ total: 57, practice: 21, test: 36 });
    }
  });

  it('runs every Channel × Keys × Decoder cell exactly once, grouped by channel', () => {
    for (let p = 1; p <= 12; p++) {
      for (const s of [1, 2]) {
        const pl = plan(p, s);
        expect(pl.blocks).toHaveLength(3);
        expect(new Set(cells(pl).map(cellKey)).size).toBe(18);
        for (const block of pl.blocks) {
          expect(block.conditions).toHaveLength(6);
          expect(block.conditions.every((c) => c.condition.channel === block.channel)).toBe(true);
          // Decoder is innermost: each key count's two cells are adjacent.
          for (let i = 0; i < 6; i += 2) {
            expect(block.conditions[i].condition.keys).toBe(block.conditions[i + 1].condition.keys);
          }
        }
      }
    }
  });

  it('numbers trials 0..n−1 in run order, warm-up first in each block', () => {
    const pl = plan(4);
    expect(flattenTrials(pl).map((t) => t.trial.index)).toEqual([...Array(57).keys()]);
    for (const block of pl.blocks) {
      block.conditions.forEach((c, ci) => {
        const practice = ci === 0 ? 2 : 1; // warm-up + practice in the block's first cell
        expect(c.trials.map((t) => t.practice)).toEqual([
          ...Array(practice).fill(true),
          false,
          false,
        ]);
      });
    }
  });

  it('uses the configured layout for each key count', () => {
    for (const c of cells(plan(2))) expect(c.layoutId).toBe(`acd-${c.keys}`);
    const custom = { ...DEFAULT_PROTOCOL, layoutIds: { 3: 'even-3', 5: 'even-5', 8: 't9-8' } as const };
    const ids = new Set(cells(plan(2, 1, custom)).map((c) => c.layoutId));
    expect(ids).toEqual(new Set(['even-3', 'even-5', 't9-8']));
  });

  it('is deterministic and differs between participants', () => {
    expect(plan(5, 2)).toEqual(plan(5, 2));
    expect(cells(plan(5))).not.toEqual(cells(plan(6)));
    expect(plan(3).seed).toBe(3);
  });
});

describe('generateSessionPlan: counterbalancing', () => {
  it('puts each channel in each block position exactly twice over p = 1..6', () => {
    const counts = new Map<string, number>();
    for (let p = 1; p <= 6; p++) {
      plan(p).blocks.forEach((b, pos) => {
        const k = `${b.channel}@${pos}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      });
    }
    expect(counts.size).toBe(9);
    expect([...counts.values()].every((n) => n === 2)).toBe(true);
  });

  it('uses the six distinct Williams-3 channel sequences for p = 1..6 and repeats at p = 7', () => {
    const order = (p: number) => plan(p).blocks.map((b) => b.channel).join(',');
    expect(new Set([1, 2, 3, 4, 5, 6].map(order)).size).toBe(6);
    expect(order(7)).toBe(order(1));
    expect(order(1)).toBe(CHANNELS.join(',')); // Williams row 0 is the identity
  });

  it('balances key order: each key count in each position twice per block position, p = 1..6', () => {
    for (let b = 0; b < 3; b++) {
      const counts = new Map<string, number>();
      for (let p = 1; p <= 6; p++) {
        const keys = plan(p).blocks[b].conditions.filter((_, i) => i % 2 === 0);
        keys.forEach((c, pos) => {
          const k = `${c.condition.keys}@${pos}`;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        });
      }
      expect([...counts.values()]).toEqual(Array(9).fill(2));
    }
  });

  it("varies the key order across one participant's channel blocks", () => {
    for (let p = 1; p <= 6; p++) {
      const orders = plan(p).blocks.map((b) =>
        b.conditions.filter((_, i) => i % 2 === 0).map((c) => c.condition.keys).join(','),
      );
      expect(new Set(orders).size).toBe(3);
    }
  });

  it('alternates decoder order on every key block and between consecutive participants', () => {
    const firstDecoders = (p: number) =>
      cells(plan(p))
        .filter((_, i) => i % 2 === 0)
        .map((c) => c.decoder);
    for (let p = 1; p <= 12; p++) {
      const first = firstDecoders(p);
      // AB if (p + k) even: k = 0 is ngram-first for even p.
      expect(first[0]).toBe(p % 2 === 0 ? 'ngram' : 'llm');
      for (let k = 1; k < first.length; k++) expect(first[k]).not.toBe(first[k - 1]);
      expect(firstDecoders(p + 1)).toEqual(first.map((d) => (d === 'ngram' ? 'llm' : 'ngram')));
    }
  });

  it('puts each decoder first in exactly half of the key blocks over 12 participants', () => {
    let ngramFirst = 0;
    for (let p = 1; p <= 12; p++) {
      ngramFirst += cells(plan(p)).filter((c, i) => i % 2 === 0 && c.decoder === 'ngram').length;
    }
    expect(ngramFirst).toBe(54); // of 12 × 9 = 108
  });

  it('makes session 2 the full mirror of session 1, still grouped by channel', () => {
    for (let p = 1; p <= 12; p++) {
      const s1 = plan(p, 1);
      const s2 = plan(p, 2);
      expect(cells(s2)).toEqual([...cells(s1)].reverse());
      expect(s2.blocks.map((b) => b.channel)).toEqual(s1.blocks.map((b) => b.channel).reverse());
      expect(cells(plan(p, 3))).toEqual(cells(s1)); // further sessions alternate base / mirror
    }
  });

  it('keeps blind decoder labels constant across sessions and uses both mappings', () => {
    const mappings = new Set<string>();
    for (let p = 1; p <= 12; p++) {
      const labelsOf = (pl: SessionPlan) =>
        Object.fromEntries(
          pl.blocks.flatMap((b) => b.conditions.map((c) => [c.condition.decoder, c.decoderLabel])),
        );
      const l1 = labelsOf(plan(p, 1));
      expect(labelsOf(plan(p, 2))).toEqual(l1);
      expect(new Set(Object.values(l1))).toEqual(new Set(['A', 'B']));
      expect(Object.fromEntries(decoderLabels(p))).toEqual(l1);
      mappings.add(`${l1.ngram}${l1.llm}`);
    }
    expect(mappings).toEqual(new Set(['AB', 'BA']));
  });
});

describe('generateSessionPlan: phrases', () => {
  it('never repeats a phrase across sessions 1 and 2, and continues the participant order', () => {
    for (let p = 1; p <= 12; p++) {
      const phrases = [1, 2].flatMap((s) => flattenTrials(plan(p, s)).map((t) => t.trial.phrase));
      expect(phrases).toHaveLength(114);
      expect(new Set(phrases).size).toBe(114);
      expect(phrases).toEqual(participantPhraseOrder(PHRASES, p).slice(0, 114));
    }
  });

  it('gives different participants different phrase orders', () => {
    const first = (p: number) => flattenTrials(plan(p)).map((t) => t.trial.phrase);
    expect(first(1)).not.toEqual(first(2));
  });

  it('throws when the eligible phrases run out', () => {
    const few = PHRASES.slice(0, 100);
    expect(() => generateSessionPlan('P1', 1, 1, few)).not.toThrow();
    expect(() => generateSessionPlan('P1', 1, 2, few)).toThrow(/only 100 eligible phrases/);
  });
});

describe('generateSessionPlan: configuration', () => {
  it('schedules TLX per cell, per block or never', () => {
    const tlx = (mode: 'cell' | 'block' | 'none') =>
      plan(1, 1, { ...DEFAULT_PROTOCOL, tlx: mode }).blocks.map((b) =>
        b.conditions.map((c) => c.tlx),
      );
    expect(tlx('cell').flat().every(Boolean)).toBe(true);
    expect(tlx('block')).toEqual(Array(3).fill([false, false, false, false, false, true]));
    expect(tlx('none').flat().some(Boolean)).toBe(false);
  });

  it('honours trial counts and a reduced design', () => {
    const config = {
      ...DEFAULT_PROTOCOL,
      channels: ['mouse'] as const,
      keyCounts: [3, 8] as const,
      practicePerCell: 0,
      testPerCell: 3,
      warmupPerBlock: 2,
    };
    const pl = plan(1, 1, config); // participant 1 uses Williams row 0: keys [3, 8]
    expect(trialsPerSession(config)).toBe(2 + 4 * 3);
    expect(countTrials(pl)).toEqual({ total: 14, practice: 2, test: 12 });
    expect(planRows(pl).map((r) => [r.keys, r.practice, r.test])).toEqual([
      [3, 2, 3],
      [3, 0, 3],
      [8, 0, 3],
      [8, 0, 3],
    ]);
  });

  it('rejects invalid arguments', () => {
    expect(() => generateSessionPlan('', 1, 1, PHRASES)).toThrow(/participant ID/);
    expect(() => generateSessionPlan('P0', 0, 1, PHRASES)).toThrow(/participant number/);
    expect(() => generateSessionPlan('P1', 1, 0, PHRASES)).toThrow(/session/);
    expect(() => plan(1, 1, { ...DEFAULT_PROTOCOL, decoders: ['llm', 'llm'] })).toThrow(/duplicates/);
    expect(() => plan(1, 1, { ...DEFAULT_PROTOCOL, testPerCell: -1 })).toThrow(/testPerCell/);
    expect(() =>
      plan(1, 1, { ...DEFAULT_PROTOCOL, practicePerCell: 0, testPerCell: 0 }),
    ).toThrow(/at least one trial/);
  });

  it('defaults to the three channels, key counts and decoders with an 800 ms dwell', () => {
    expect(DEFAULT_PROTOCOL.channels).toEqual(CHANNELS);
    expect(DEFAULT_PROTOCOL.keyCounts).toEqual(KEY_COUNTS);
    expect(DEFAULT_PROTOCOL.decoders).toEqual(DECODERS);
    expect(DEFAULT_PROTOCOL.dwellMsByChannel).toEqual({ mouse: 800, head: 800, gaze: 800 });
    expect(Object.isFrozen(DEFAULT_PROTOCOL)).toBe(true);
  });
});

describe('plan inspection', () => {
  it('lists one row per cell and summarises the plan as text', () => {
    const pl = plan(3);
    const rows = planRows(pl);
    expect(rows).toHaveLength(18);
    expect(rows[0]).toMatchObject({ blockIndex: 0, conditionIndex: 0, practice: 2, test: 2 });
    const text = planSummary(pl);
    expect(text.split('\n')[0]).toBe('P3 (#3), session 1: 57 trials (21 practice, 36 test)');
    expect(text.split('\n')).toHaveLength(1 + 3 + 18);
    expect(text).toContain(`Block 1: ${pl.blocks[0].channel}`);
  });
});
