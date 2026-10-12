import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommittedWord, ComposerState, DecodeResult } from '../core/types.ts';
import { createFakeDecoder } from '../dev/fakeDecoder.ts';
import { DEFAULT_DWELL_CONFIG, DwellEngine } from '../dwell/DwellEngine.ts';
import { Composer } from '../keyboard/Composer.ts';
import { connectDwellToComposer } from '../keyboard/connect.ts';
import { buildTargets, computeKeyboardGeometry } from '../keyboard/geometry.ts';
import { getLayout } from '../keyboard/layouts.ts';
import { mulberry32 } from '../study/rng.ts';
import {
  AutopilotSource,
  decideGoal,
  minimumJerk,
  planPhrase,
  travelMs,
  type AutopilotView,
  type PhrasePlan,
  type SurfacePhase,
} from './autopilot.ts';
import { START_TARGET_ID, startTargetRect, startTargetSpec } from './startGate.ts';

const T9 = getLayout('t9-8'); // abc def ghi jkl mno pqrs tuv wxyz

const result = (words: string[], extra: Partial<DecodeResult> = {}): DecodeResult => ({
  candidates: words.map((word, i) => ({ word, score: -i })),
  stem: words[0] ?? null,
  latencyMs: 1,
  cached: false,
  fallback: false,
  ...extra,
});

const commit = (word: string): CommittedWord => ({ word, keys: [], rank: 0 });

function state(over: Partial<ComposerState> = {}): ComposerState {
  return { committed: [], keys: [], result: null, sel: 0, pending: false, ...over };
}

describe('planPhrase', () => {
  it('splits words and codes them', () => {
    const plan = planPhrase('  Hi  go ', T9)!;
    expect(plan.words).toEqual(['hi', 'go']);
    expect(plan.codes).toEqual([
      [2, 2],
      [2, 4],
    ]);
  });

  it('returns null for nothing typeable', () => {
    expect(planPhrase(null, T9)).toBeNull();
    expect(planPhrase('   ', T9)).toBeNull();
    expect(planPhrase("don't", T9)).toBeNull();
  });
});

describe('decideGoal', () => {
  const plan: PhrasePlan = planPhrase('hi go', T9)!; // hi = [2,2], go = [2,4]
  const goal = (s: Partial<ComposerState>, phase: SurfacePhase = 'typing', unreachable = new Set<number>()) =>
    decideGoal(phase, plan, state(s), unreachable);

  it('dwells on Start at the gate and idles when done', () => {
    expect(goal({}, 'gate')).toEqual({ kind: 'start' });
    expect(goal({}, 'done')).toEqual({ kind: 'idle' });
  });

  it('types the letters of the current word in order (same-key repeats included)', () => {
    expect(goal({})).toEqual({ kind: 'letter', group: 2 });
    expect(goal({ keys: [2] })).toEqual({ kind: 'letter', group: 2 });
    expect(goal({ committed: [commit('hi')], keys: [2] })).toEqual({ kind: 'letter', group: 4 });
  });

  it('waits for the decode of the full code', () => {
    expect(goal({ keys: [2, 2], pending: true, result: result(['hi']) })).toEqual({ kind: 'wait' });
    expect(goal({ keys: [2, 2], result: null })).toEqual({ kind: 'wait' });
  });

  it('accepts the intended word, otherwise cycles with Next', () => {
    expect(goal({ keys: [2, 2], result: result(['hi', 'ih']) })).toEqual({ kind: 'accept', unreachable: false });
    expect(goal({ keys: [2, 2], result: result(['ih', 'hi']) })).toEqual({ kind: 'next' });
    expect(goal({ keys: [2, 2], result: result(['ih', 'hi']), sel: 1 })).toEqual({ kind: 'accept', unreachable: false });
  });

  it('accepts the selection when the intended word is not offered', () => {
    expect(goal({ keys: [2, 2], result: result(['ih']) })).toEqual({ kind: 'accept', unreachable: true });
  });

  it('ends with Done when the correct code has no candidates', () => {
    expect(goal({ keys: [2, 2], result: result([], { stem: null }) })).toEqual({ kind: 'done' });
  });

  it('deletes wrong or surplus keys', () => {
    expect(goal({ keys: [3] })).toEqual({ kind: 'delete' });
    expect(goal({ keys: [2, 2, 2] })).toEqual({ kind: 'delete' });
    expect(goal({ committed: [commit('hi'), commit('go')], keys: [1] })).toEqual({ kind: 'delete' });
  });

  it('un-commits a wrong word unless it was given up on', () => {
    expect(goal({ committed: [commit('ih')] })).toEqual({ kind: 'delete' });
    expect(goal({ committed: [commit('ih')] }, 'typing', new Set([0]))).toEqual({ kind: 'letter', group: 2 });
    expect(goal({ committed: [commit('hi'), commit('go'), commit('x')] })).toEqual({ kind: 'delete' });
  });

  it('selects Done after the last word', () => {
    expect(goal({ committed: [commit('hi'), commit('go')] })).toEqual({ kind: 'done' });
  });
});

describe('movement helpers', () => {
  it('minimum-jerk profile runs 0 → 1 symmetrically and clamps', () => {
    expect(minimumJerk(0)).toBe(0);
    expect(minimumJerk(1)).toBe(1);
    expect(minimumJerk(0.5)).toBeCloseTo(0.5);
    expect(minimumJerk(-1)).toBe(0);
    expect(minimumJerk(2)).toBe(1);
  });

  it('travel time grows with distance up to a cap', () => {
    expect(travelMs(0)).toBe(200);
    expect(travelMs(500)).toBeGreaterThan(travelMs(100));
    expect(travelMs(1e6)).toBe(700);
  });
});

// ---------------------------------------------------------------------------
// End-to-end: autopilot → DwellEngine → Composer (fake decoder), no DOM.
// ---------------------------------------------------------------------------

describe('AutopilotSource driving the real engine and composer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const layout = getLayout('acd-5');
  const region = { x: 0, y: 0, w: 1280, h: 720 };
  const geometry = computeKeyboardGeometry(region, 5);
  const display = { pxPerCm: 40, viewingDistanceCm: 60 };

  /** Runs one simulated trial with the start gate; returns the done text and the dwell selections. */
  async function run(phrase: string, opts: { dwellMs?: number; corrupt?: (c: Composer) => Promise<void> } = {}) {
    const engine = new DwellEngine({ ...DEFAULT_DWELL_CONFIG, dwellMs: opts.dwellMs ?? 300 });
    const composer = new Composer({ decoder: createFakeDecoder(layout, { latencyMs: [5, 60] }) });
    const startRect = startTargetRect(region, geometry.textPanel, display);
    let phase: SurfacePhase = 'gate';
    let version = 0;
    let done: string | null = null;
    const selections: string[] = [];

    engine.setTargets([startTargetSpec(startRect)]);
    connectDwellToComposer(engine, composer);
    composer.subscribe(() => version++);
    composer.onNoop(() => version++);
    composer.onDone((text) => {
      done = text;
      phase = 'done';
      version++;
    });

    const view = (): AutopilotView => ({
      phase,
      state: composer.state(),
      version,
      rects: { start: phase === 'gate' ? startRect : null, letters: geometry.letters, controls: geometry.controls },
    });
    const pilot = new AutopilotSource(planPhrase(phrase, layout), view, {
      startAt: { x: 640, y: 700 },
      random: mulberry32(7),
    });
    engine.onEvent((ev) => {
      if (ev.type !== 'select') return;
      selections.push(ev.targetId);
      pilot.noteSelection(ev.t);
      if (ev.targetId === START_TARGET_ID) {
        phase = 'typing';
        version++;
        engine.setTargets(buildTargets(geometry));
      }
    });
    await pilot.start();
    if (opts.corrupt) {
      phase = 'typing';
      engine.setTargets(buildTargets(geometry));
      await opts.corrupt(composer);
    }

    let t = 0;
    for (; t < 180_000 && done === null; t += 16) {
      pilot.step(t);
      const s = pilot.latest();
      if (s) engine.feed(s);
      engine.tick(t);
      await vi.advanceTimersByTimeAsync(16);
    }
    return { done: done as string | null, selections, ms: t };
  }

  it('types a phrase exactly, using Next and same-key repeats', async () => {
    const phrase = 'hello good world';
    const { done, selections } = await run(phrase);
    expect(done).toBe(phrase);
    expect(selections[0]).toBe(START_TARGET_ID);
    expect(selections.at(-1)).toBe('ctl-done');
    expect(selections.filter((s) => s === 'ctl-accept')).toHaveLength(3);
    // "hello" has a double l: the same letter key is selected twice in a row.
    expect(selections.some((s, i) => s.startsWith('letter-') && s === selections[i - 1])).toBe(true);
  });

  it('cycles with Next when the intended word is not the top candidate', async () => {
    // acd-5: "go" has the code of the more frequent "in" (efghij klmno), so it needs one Next.
    const { done, selections } = await run('go home');
    expect(done).toBe('go home');
    expect(selections.filter((s) => s === 'ctl-next')).toHaveLength(1);
  });

  it('recovers from a wrong key typed before it took over', async () => {
    const { done, selections } = await run('the dog', {
      corrupt: async (c) => {
        await c.pressKey(0); // "the" starts on tuvwxyz (4), not abcd (0)
      },
    });
    expect(done).toBe('the dog');
    expect(selections[0]).toBe('ctl-delete');
  });

  it('types at the pace of the configured dwell time', async () => {
    const fast = await run('hello', { dwellMs: 250 });
    const slow = await run('hello', { dwellMs: 1000 });
    expect(fast.done).toBe('hello');
    expect(slow.done).toBe('hello');
    // Same selections (Start, 5 letters, Accept, Done at 2×) with 750 ms more dwell each.
    expect(slow.selections).toEqual(fast.selections);
    expect(slow.ms - fast.ms).toBeGreaterThan(750 * (fast.selections.length - 1));
  });

  it('emits nothing without a phrase', async () => {
    const pilot = new AutopilotSource(null, () => {
      throw new Error('not consulted');
    }, { startAt: { x: 0, y: 0 } });
    await pilot.start();
    pilot.step(0);
    expect(pilot.latest()).toBeNull();
    expect(pilot.status()).toBe('ready');
    pilot.stop();
    expect(pilot.status()).toBe('idle');
  });
});
