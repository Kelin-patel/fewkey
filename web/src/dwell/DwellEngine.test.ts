import { describe, expect, it } from 'vitest';
import type { DwellConfig, DwellEvent, DwellTargetSpec } from '../core/types.ts';
import { DEFAULT_DISPLAY } from '../core/units.ts';
import {
  DEFAULT_DWELL_CONFIG,
  DwellEngine,
  HYSTERESIS_FALLBACK_PX,
  MAX_TICK_DT_MS,
  STALE_SAMPLE_MS,
  dwellLogFields,
  hysteresisPxFor,
} from './DwellEngine.ts';

// Three 100×100 targets in a row with 20 px gaps: A [0,100) B [120,220) DONE [240,340).
const A: DwellTargetSpec = { id: 'A', role: 'letter', index: 0, rect: { x: 0, y: 0, w: 100, h: 100 }, enabled: true };
const B: DwellTargetSpec = { id: 'B', role: 'letter', index: 1, rect: { x: 120, y: 0, w: 100, h: 100 }, enabled: true };
const DONE: DwellTargetSpec = {
  id: 'done',
  role: 'done',
  rect: { x: 240, y: 0, w: 100, h: 100 },
  enabled: true,
  dwellScale: 2,
  allowRepeat: false,
};
const CFG: DwellConfig = { lockOnMs: 150, dwellMs: 800, resumeTtlMs: 600, hysteresisPx: 30, refractoryMs: 300 };
const IN_A = { x: 50, y: 50 };
const IN_B = { x: 170, y: 50 };
const IN_DONE = { x: 290, y: 50 };
const NOWHERE = { x: 500, y: 500 };
const T0 = 1000;
const STEP = 10;

/** Drives an engine with a fresh sample every 10 ms frame, like a heartbeat source + rAF loop. */
class Sim {
  engine: DwellEngine;
  t = T0;
  events: DwellEvent[] = [];
  private pos = NOWHERE;
  private valid = true;
  private feeding = true;

  constructor(targets: DwellTargetSpec[] = [A, B, DONE], cfg: DwellConfig = CFG) {
    this.engine = new DwellEngine(cfg);
    this.engine.setTargets(targets);
    this.engine.onEvent((e) => this.events.push(e));
    this.frame();
  }

  /** Move the pointer; takes effect from the next frame. */
  at(p: { x: number; y: number }): this {
    this.pos = p;
    this.valid = true;
    return this;
  }

  invalid(): this {
    this.valid = false;
    return this;
  }

  /** Stop feeding samples (the last one goes stale) / resume feeding. */
  freeze(frozen = true): this {
    this.feeding = !frozen;
    return this;
  }

  /** Advance `ms` of time in 10 ms frames. */
  run(ms: number): this {
    for (let i = 0; i < Math.round(ms / STEP); i++) {
      this.t += STEP;
      this.frame();
    }
    return this;
  }

  /** Advance frame by frame until an event of `type` appears (or `limit` ms elapse). */
  until(type: DwellEvent['type'], limit = 5000): DwellEvent {
    const start = this.events.length;
    for (let elapsed = 0; elapsed < limit; elapsed += STEP) {
      this.t += STEP;
      this.frame();
      const ev = this.events.slice(start).find((e) => e.type === type);
      if (ev) return ev;
    }
    throw new Error(`no ${type} event within ${limit} ms`);
  }

  types(): string[] {
    return this.events.map((e) => `${e.type}:${e.targetId}`);
  }

  private frame(): void {
    if (this.feeding) this.engine.feed({ ...this.pos, t: this.t, valid: this.valid });
    this.engine.tick(this.t);
  }
}

describe('defaults', () => {
  it('match ARCHITECTURE §6', () => {
    expect(DEFAULT_DWELL_CONFIG).toEqual({
      lockOnMs: 150,
      dwellMs: 800,
      resumeTtlMs: 600,
      hysteresisPx: 40,
      refractoryMs: 300,
    });
  });

  it('hysteresis is round(0.75° in px) for a known display, 40 px otherwise', () => {
    // 2·60·tan(0.375°)·55.6 = 43.67 px
    expect(hysteresisPxFor(DEFAULT_DISPLAY)).toBe(44);
    expect(hysteresisPxFor(null)).toBe(HYSTERESIS_FALLBACK_PX);
    expect(hysteresisPxFor()).toBe(40);
  });

  it('rejects invalid configuration', () => {
    expect(() => new DwellEngine({ ...CFG, dwellMs: 0 })).toThrow(RangeError);
    const e = new DwellEngine(CFG);
    expect(() => e.setConfig({ lockOnMs: -1 })).toThrow(RangeError);
    expect(e.config().lockOnMs).toBe(150);
  });

  it('rejects duplicate target ids', () => {
    expect(() => new DwellEngine(CFG).setTargets([A, { ...B, id: 'A' }])).toThrow(/duplicate/);
  });
});

describe('lock-on', () => {
  it('activates a target only after lockOnMs of presence, exposing it as lockOnId meanwhile', () => {
    const sim = new Sim().at(IN_A).run(10);
    expect(sim.engine.lockOnId()).toBe('A');
    expect(sim.engine.activeId()).toBeNull();
    sim.run(140); // 140 ms after arrival: still locking on
    expect(sim.events).toEqual([]);
    expect(sim.engine.lockOnId()).toBe('A');
    sim.run(10); // 150 ms
    expect(sim.events).toEqual([{ type: 'enter', targetId: 'A', role: 'letter', index: 0, t: T0 + 160 }]);
    expect(sim.engine.activeId()).toBe('A');
    expect(sim.engine.lockOnId()).toBeNull();
    expect(sim.engine.progress('A')).toBe(0);
  });

  it('requires continuous presence: a frame outside restarts the lock-on', () => {
    const sim = new Sim().at(IN_A).run(100).at(NOWHERE).run(10);
    expect(sim.engine.lockOnId()).toBeNull();
    sim.at(IN_A).run(150); // frames at arrival + 0..140 ms
    expect(sim.events).toEqual([]);
    sim.run(10);
    expect(sim.types()).toEqual(['enter:A']);
  });

  it('switching to another target restarts the lock-on for that target', () => {
    const sim = new Sim().at(IN_A).run(100).at(IN_B).run(100);
    expect(sim.engine.lockOnId()).toBe('B');
    expect(sim.events).toEqual([]);
    sim.run(60);
    expect(sim.types()).toEqual(['enter:B']);
  });

  it('lockOnMs = 0 activates on the first frame', () => {
    const sim = new Sim([A, B], { ...CFG, lockOnMs: 0 }).at(IN_A).run(10);
    expect(sim.types()).toEqual(['enter:A']);
  });

  it('a point in the gap or outside every target hits nothing', () => {
    const sim = new Sim().at({ x: 110, y: 50 }).run(500);
    expect(sim.events).toEqual([]);
    expect(sim.engine.lockOnId()).toBeNull();
  });
});

describe('progress and selection', () => {
  it('selects exactly lockOnMs + dwellMs after arrival, in order enter → select', () => {
    const sim = new Sim().at(IN_A);
    const arrival = sim.t + STEP;
    const sel = sim.until('select');
    expect(sel).toEqual({ type: 'select', targetId: 'A', role: 'letter', index: 0, t: arrival + 150 + 800, repeat: false });
    expect(sim.types()).toEqual(['enter:A', 'select:A']);
  });

  it('progress grows linearly as dt / dwellMs', () => {
    const sim = new Sim().at(IN_A).run(160); // active since the last frame, no credit yet
    expect(sim.engine.progress('A')).toBe(0);
    sim.run(200);
    expect(sim.engine.progress('A')).toBeCloseTo(200 / 800, 9);
    sim.run(400);
    expect(sim.engine.progress('A')).toBeCloseTo(600 / 800, 9);
  });

  it('dwellScale multiplies the dwell time', () => {
    const sim = new Sim().at(IN_DONE);
    const arrival = sim.t + STEP;
    sim.run(160 + 800);
    expect(sim.engine.progress('done')).toBeCloseTo(0.5, 9);
    expect(sim.until('select').t).toBe(arrival + 150 + 1600);
  });

  it('select clears the progress remembered on every target', () => {
    const sim = new Sim().at(IN_B).run(160 + 400).at(IN_A).run(10);
    expect(sim.engine.progress('B')).toBeCloseTo(0.5, 9);
    sim.until('select');
    expect(sim.engine.progress('B')).toBe(0);
    expect(sim.engine.progress('A')).toBe(0);
    // Returning to B now needs a fresh lock-on (nothing to resume).
    const before = sim.events.length;
    sim.at(IN_B).run(10);
    expect(sim.events.slice(before).map((e) => e.type)).toEqual(['exit']);
    expect(sim.engine.lockOnId()).toBe('B');
  });

  it('honours a dwellMs change mid-dwell (progress is a fraction)', () => {
    const sim = new Sim().at(IN_A).run(160 + 400);
    expect(sim.engine.progress('A')).toBeCloseTo(0.5, 9);
    sim.engine.setConfig({ dwellMs: 400 });
    expect(sim.engine.progress('A')).toBeCloseTo(0.5, 9);
    const start = sim.t;
    expect(sim.until('select').t).toBe(start + 200);
  });
});

describe('refractory period and repeat-on-stay', () => {
  it('staying on a repeatable target selects again after refractoryMs + dwellMs, with repeat: true', () => {
    const sim = new Sim().at(IN_A);
    const first = sim.until('select');
    sim.run(300);
    expect(sim.engine.progress('A')).toBe(0); // nothing accumulates during the refractory period
    expect(sim.engine.inRefractory(sim.t - 10)).toBe(true);
    expect(sim.engine.inRefractory(sim.t)).toBe(false);
    const second = sim.until('select');
    expect(second.t).toBe(first.t + 300 + 800);
    expect(second).toMatchObject({ targetId: 'A', repeat: true });
    const third = sim.until('select');
    expect(third.t).toBe(second.t + 1100);
    expect(sim.types()).toEqual(['enter:A', 'select:A', 'select:A', 'select:A']);
  });

  it('a new target can lock on during the refractory period but gains no progress until it ends', () => {
    const sim = new Sim().at(IN_A);
    const first = sim.until('select');
    sim.at(IN_B).run(160); // lock-on completes 160 ms after the selection, inside the 300 ms refractory window
    expect(sim.engine.activeId()).toBe('B');
    sim.run(100);
    expect(sim.engine.progress('B')).toBe(0);
    const sel = sim.until('select');
    expect(sel).toMatchObject({ targetId: 'B', repeat: false });
    expect(sel.t).toBe(first.t + 300 + 800);
  });

  it('allowRepeat: false needs the pointer to leave and come back', () => {
    const sim = new Sim().at(IN_DONE);
    sim.until('select');
    sim.run(5000);
    expect(sim.types()).toEqual(['enter:done', 'select:done']);
    expect(sim.engine.activeId()).toBe('done');
    expect(sim.engine.progress('done')).toBe(0);

    sim.at(NOWHERE).run(10).at(IN_DONE);
    const again = sim.until('select');
    expect(again).toMatchObject({ targetId: 'done', repeat: false });
    expect(sim.types()).toEqual(['enter:done', 'select:done', 'exit:done', 'enter:done', 'select:done']);
  });
});

describe('leaving, resuming and hysteresis', () => {
  it('emits exit with the current progress when the pointer leaves', () => {
    const sim = new Sim().at(IN_A).run(160 + 400).at(NOWHERE).run(10);
    expect(sim.events.at(-1)).toEqual({
      type: 'exit',
      targetId: 'A',
      role: 'letter',
      index: 0,
      t: sim.t,
      progress: expect.closeTo(0.5, 9),
    });
    expect(sim.engine.activeId()).toBeNull();
    expect(sim.engine.progress('A')).toBeCloseTo(0.5, 9); // remembered for the resume window
  });

  it('resumes immediately (no lock-on) when the pointer returns within resumeTtlMs', () => {
    const sim = new Sim().at(IN_A).run(160 + 400).at(NOWHERE).run(600).at(IN_A).run(10);
    expect(sim.types()).toEqual(['enter:A', 'exit:A', 'enter:A']);
    const resumedAt = sim.t;
    expect(sim.engine.progress('A')).toBeCloseTo(0.5, 9);
    expect(sim.until('select').t).toBe(resumedAt + 400);
  });

  it('discards remembered progress after resumeTtlMs; returning needs a new lock-on and full dwell', () => {
    const sim = new Sim().at(IN_A).run(160 + 400).at(NOWHERE).run(620); // exit frame + 610 ms
    expect(sim.engine.progress('A')).toBe(0);
    sim.at(IN_A);
    const arrival = sim.t + STEP;
    expect(sim.until('select').t).toBe(arrival + 150 + 800);
  });

  it('exit → enter order when moving straight onto a target with resumable progress', () => {
    const sim = new Sim().at(IN_B).run(160 + 200).at(IN_A).run(160 + 100).at(IN_B).run(10);
    const last = sim.events.slice(-2);
    expect(last.map((e) => `${e.type}:${e.targetId}`)).toEqual(['exit:A', 'enter:B']);
    expect(last[0].t).toBe(last[1].t);
    expect(sim.engine.progress('B')).toBeCloseTo(0.25, 9);
  });

  it('keeps the active target while the pointer is within hysteresisPx of its rect, even over a neighbour', () => {
    const neighbours: DwellTargetSpec[] = [A, { ...B, rect: { x: 100, y: 0, w: 100, h: 100 } }];
    const sim = new Sim(neighbours).at(IN_A).run(160 + 100);
    sim.at({ x: 125, y: 50 }).run(100); // 25 px into B, within A's 30 px hysteresis
    expect(sim.engine.activeId()).toBe('A');
    expect(sim.engine.progress('A')).toBeCloseTo(200 / 800, 9);
    sim.at({ x: 131, y: 50 }).run(10); // beyond the hysteresis
    expect(sim.engine.activeId()).toBeNull();
    expect(sim.engine.lockOnId()).toBe('B');
    expect(sim.types()).toEqual(['enter:A', 'exit:A']);
  });

  it('does not expand the rect of a target that is not active', () => {
    const sim = new Sim().at({ x: 105, y: 50 }).run(500); // 5 px right of A, which is not active
    expect(sim.events).toEqual([]);
    expect(sim.engine.lockOnId()).toBeNull();
  });
});

describe('invalid and stale samples', () => {
  it('invalid samples pause progress and exit; valid samples within the TTL resume it', () => {
    const sim = new Sim().at(IN_A).run(160 + 400).invalid().run(200);
    expect(sim.types()).toEqual(['enter:A', 'exit:A']);
    expect(sim.events[1]).toMatchObject({ progress: expect.closeTo(0.5, 9) });
    expect(sim.engine.progress('A')).toBeCloseTo(0.5, 9);
    sim.at(IN_A).run(10);
    expect(sim.types()).toEqual(['enter:A', 'exit:A', 'enter:A']);
    const resumedAt = sim.t;
    expect(sim.until('select').t).toBe(resumedAt + 400);
  });

  it('an invalid spell longer than resumeTtlMs discards progress', () => {
    const sim = new Sim().at(IN_A).run(160 + 400).invalid().run(700);
    expect(sim.engine.progress('A')).toBe(0);
    sim.at(IN_A).run(10);
    expect(sim.engine.activeId()).toBeNull();
    expect(sim.engine.lockOnId()).toBe('A');
  });

  it(`a sample older than ${STALE_SAMPLE_MS} ms counts as invalid`, () => {
    const sim = new Sim().at(IN_A).run(160 + 400).freeze();
    const lastSample = sim.t;
    sim.run(STALE_SAMPLE_MS);
    // Exactly 300 ms old is still valid, and progress kept accruing.
    expect(sim.engine.activeId()).toBe('A');
    expect(sim.engine.progress('A')).toBeCloseTo(700 / 800, 9);
    sim.run(10);
    expect(sim.t - lastSample).toBe(310);
    expect(sim.engine.activeId()).toBeNull();
    expect(sim.events.at(-1)).toMatchObject({ type: 'exit', targetId: 'A' });
    expect((sim.events.at(-1) as { progress: number }).progress).toBeCloseTo(700 / 800, 9);
    sim.freeze(false).run(10);
    expect(sim.engine.activeId()).toBe('A'); // fresh samples resume within the TTL
  });

  it('no sample at all means nothing is hit', () => {
    const e = new DwellEngine(CFG);
    e.setTargets([A]);
    e.tick(0);
    e.tick(1000);
    expect(e.activeId()).toBeNull();
    expect(e.lockOnId()).toBeNull();
  });

  it('ignores out-of-order samples', () => {
    const e = new DwellEngine({ ...CFG, lockOnMs: 0 });
    e.setTargets([A, B]);
    e.feed({ ...IN_A, t: 100, valid: true });
    e.feed({ ...IN_B, t: 90, valid: true });
    e.tick(100);
    expect(e.activeId()).toBe('A');
  });
});

describe('enabled flag and target updates', () => {
  it('never hits a disabled target', () => {
    const sim = new Sim([A, { ...B, enabled: false }]).at(IN_B).run(2000);
    expect(sim.events).toEqual([]);
    expect(sim.engine.lockOnId()).toBeNull();
  });

  it('disabling the active target exits it on the next tick', () => {
    const sim = new Sim().at(IN_A).run(160 + 200);
    sim.engine.setTargets([{ ...A, enabled: false }, B, DONE]);
    sim.run(10);
    expect(sim.types()).toEqual(['enter:A', 'exit:A']);
    expect(sim.engine.activeId()).toBeNull();
  });

  it('setTargets keeps progress for ids still present, with their new rects', () => {
    const sim = new Sim().at(IN_A).run(160 + 200).at(NOWHERE).run(10);
    expect(sim.engine.progress('A')).toBeCloseTo(0.25, 9);
    const movedA = { ...A, rect: { x: 400, y: 400, w: 100, h: 100 } };
    sim.engine.setTargets([movedA, B]);
    expect(sim.engine.progress('A')).toBeCloseTo(0.25, 9);
    sim.at({ x: 450, y: 450 }).run(10);
    expect(sim.engine.activeId()).toBe('A'); // resumed at its new position
    expect(sim.engine.targetSpecs().map((t) => t.id)).toEqual(['A', 'B']);
  });

  it('setTargets keeps the active target active across a re-layout', () => {
    const sim = new Sim().at(IN_A).run(160 + 200);
    sim.engine.setTargets([{ ...A, rect: { x: 0, y: 0, w: 120, h: 120 } }, B, DONE]);
    sim.run(100);
    expect(sim.types()).toEqual(['enter:A']);
    expect(sim.engine.progress('A')).toBeCloseTo(300 / 800, 9);
  });

  it('removing the active target emits its exit (with progress) and forgets it', () => {
    const sim = new Sim().at(IN_A).run(160 + 400);
    sim.engine.setTargets([B, DONE]);
    sim.run(10);
    expect(sim.events.at(-1)).toMatchObject({
      type: 'exit',
      targetId: 'A',
      role: 'letter',
      progress: expect.closeTo(0.5, 9),
    });
    expect(sim.engine.progress('A')).toBe(0);
    expect(sim.engine.activeId()).toBeNull();
  });

  it('setTargets drops remembered progress of removed ids and a removed lock-on candidate', () => {
    const sim = new Sim().at(IN_A).run(160 + 200).at(IN_B).run(50);
    expect(sim.engine.lockOnId()).toBe('B');
    sim.engine.setTargets([DONE]);
    expect(sim.engine.progress('A')).toBe(0);
    expect(sim.engine.lockOnId()).toBeNull();
  });

  it('setTargets copies the specs (later mutation of the caller objects has no effect)', () => {
    const spec = { ...A, rect: { ...A.rect } };
    const e = new DwellEngine({ ...CFG, lockOnMs: 0 });
    e.setTargets([spec]);
    spec.rect.x = 1000;
    e.feed({ ...IN_A, t: 0, valid: true });
    e.tick(0);
    expect(e.activeId()).toBe('A');
  });
});

describe('timing robustness', () => {
  it(`credits at most ${MAX_TICK_DT_MS} ms per tick`, () => {
    const e = new DwellEngine({ ...CFG, lockOnMs: 0 });
    e.setTargets([A]);
    e.feed({ ...IN_A, t: 0, valid: true });
    e.tick(0);
    e.feed({ ...IN_A, t: 2000, valid: true });
    e.tick(2000); // e.g. the tab was hidden for 2 s
    expect(e.progress('A')).toBeCloseTo(MAX_TICK_DT_MS / 800, 9);
  });

  it('ignores ticks that go back in time', () => {
    const sim = new Sim().at(IN_A).run(160 + 400);
    const p = sim.engine.progress('A');
    sim.engine.tick(sim.t - 50);
    expect(sim.engine.progress('A')).toBe(p);
  });
});

describe('events API', () => {
  it('onEvent returns an unsubscribe function', () => {
    const e = new DwellEngine({ ...CFG, lockOnMs: 0 });
    e.setTargets([A]);
    const seen: DwellEvent[] = [];
    const off = e.onEvent((ev) => seen.push(ev));
    e.feed({ ...IN_A, t: 0, valid: true });
    e.tick(0);
    expect(seen).toHaveLength(1);
    off();
    e.feed({ ...NOWHERE, t: 10, valid: true });
    e.tick(10);
    expect(seen).toHaveLength(1);
  });

  it('listeners may re-enter the engine; the batch of events is still delivered in order', () => {
    const sim = new Sim([A, B]);
    const order: string[] = [];
    sim.engine.onEvent((ev) => {
      order.push(`${ev.type}:${ev.targetId}`);
      if (ev.type === 'select') sim.engine.setTargets([A, B]); // e.g. re-render after a selection
    });
    sim.at(IN_A).until('select');
    sim.run(1100);
    expect(order).toEqual(['enter:A', 'select:A', 'select:A']);
  });

  it('reset forgets all dwell state without emitting', () => {
    const sim = new Sim().at(IN_A).run(160 + 400);
    const n = sim.events.length;
    sim.engine.reset();
    expect(sim.engine.activeId()).toBeNull();
    expect(sim.engine.progress('A')).toBe(0);
    expect(sim.events).toHaveLength(n);
    sim.run(10);
    expect(sim.engine.lockOnId()).toBe('A'); // starts over with a lock-on
  });

  it('dwellLogFields produces the §10 `dwell` event fields', () => {
    expect(dwellLogFields({ type: 'enter', targetId: 'letter-2', role: 'letter', index: 2, t: 5 })).toEqual({
      ev: 'enter',
      id: 'letter-2',
      role: 'letter',
      index: 2,
    });
    expect(dwellLogFields({ type: 'exit', targetId: 'ctl-next', role: 'next', t: 5, progress: 0.123456 })).toEqual({
      ev: 'exit',
      id: 'ctl-next',
      role: 'next',
      progress: 0.123,
    });
    expect(dwellLogFields({ type: 'select', targetId: 'ctl-next', role: 'next', t: 5, repeat: true })).toEqual({
      ev: 'select',
      id: 'ctl-next',
      role: 'next',
      repeat: true,
    });
  });
});
