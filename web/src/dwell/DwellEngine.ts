/**
 * Dwell selection engine (ARCHITECTURE §6). Framework-free and DOM-free.
 *
 * The engine is driven from the outside:
 *  - `feed(sample)` stores the most recent pointer sample (any rate, any thread of control);
 *  - `tick(now)` advances the state machine once per animation frame.
 *
 * State machine, modelled on OptiKey's KeyFixationSource (docs/research/keyboard-design.md §2.3):
 *  1. Hit test with hysteresis: the active target keeps the pointer while it is inside its rect
 *     expanded by `hysteresisPx`; otherwise the hit is the enabled target whose raw rect contains it.
 *  2. Lock-on: a newly hit target becomes active only after `lockOnMs` of continuous presence,
 *     unless it still holds progress from a visit that ended at most `resumeTtlMs` ago, in which
 *     case it resumes immediately.
 *  3. Progress: `progress += dt / (dwellMs · dwellScale)` while active and the sample is valid.
 *     Invalid samples, and samples older than STALE_SAMPLE_MS, pause progress without resetting it.
 *  4. Leaving (or going invalid) emits `exit` with the current progress; that progress is kept for
 *     `resumeTtlMs` and then discarded.
 *  5. Progress ≥ 1 emits `select`, clears all progress and starts a `refractoryMs` period during which
 *     nothing accumulates. Staying on a target with `allowRepeat` (the default) selects it again
 *     after another full dwell (`repeat: true`); a target with `allowRepeat: false` must be left
 *     and re-entered.
 *  6. Disabled targets are never hit.
 *
 * Event semantics: `enter` fires when a target becomes *active* (after lock-on, or on resume), and
 * `exit` fires when an active target stops being active, so enter/exit always pair up. Lock-on
 * candidates that never became active produce no events; `lockOnId()` exposes them for the
 * renderer's lock-on outline. Events are collected during a tick and emitted after the engine's
 * state is consistent, so listeners may call back into the engine (e.g. `setTargets`).
 *
 * Progress only accrues over an interval during which the target was active at both ends, so with
 * frame ticks a fresh target selects exactly `lockOnMs + dwellMs·dwellScale` after the pointer
 * arrived, and a repeat selects `refractoryMs + dwellMs·dwellScale` after the previous selection.
 */

import { Emitter } from '../core/emitter.ts';
import type {
  DisplayGeometry,
  DwellConfig,
  DwellEvent,
  DwellTargetSpec,
  Point,
  PointerSample,
  Rect,
} from '../core/types.ts';
import { degToPx } from '../core/units.ts';

/** A sample older than this (ms, relative to the tick time) counts as invalid (ARCHITECTURE §6). */
export const STALE_SAMPLE_MS = 300;

/**
 * Upper bound on the time credited by one tick. requestAnimationFrame stops while the tab is
 * hidden; without this cap the first frame after returning could complete a dwell instantly.
 * The reference implementation (keyboard-design.md §2.3) clamps gaps the same way.
 */
export const MAX_TICK_DT_MS = 100;

/**
 * Exit hysteresis in degrees of visual angle. The research report suggests ≈1° (OptiKey's lock-on
 * radius is 40 px, its fixation radius 60 px); ARCHITECTURE §6 fixes 0.75°.
 */
export const HYSTERESIS_DEG = 0.75;

/** Hysteresis used when the physical display geometry is unknown (ARCHITECTURE §6). */
export const HYSTERESIS_FALLBACK_PX = 40;

/** Hysteresis in CSS px: round(0.75° in px) for a calibrated display, else the 40 px fallback. */
export function hysteresisPxFor(display?: DisplayGeometry | null): number {
  if (!display) return HYSTERESIS_FALLBACK_PX;
  return Math.round(degToPx(HYSTERESIS_DEG, display));
}

/**
 * Defaults from ARCHITECTURE §6 (lock-on 150 ms is shorter than OptiKey's 250 ms; dwell 800 ms is
 * the low end of the 800–1600 ms range in Kristensson et al. 2023; resume TTL 600 ms is within
 * OptiKey's 750 ms incomplete-fixation TTL; 300 ms refractory per keyboard-design.md §2.3).
 * `hysteresisPx` holds the uncalibrated fallback; use `hysteresisPxFor(display)` when known.
 */
export const DEFAULT_DWELL_CONFIG: Readonly<DwellConfig> = Object.freeze({
  lockOnMs: 150,
  dwellMs: 800,
  resumeTtlMs: 600,
  hysteresisPx: HYSTERESIS_FALLBACK_PX,
  refractoryMs: 300,
});

/** Remembered dwell progress of one target. */
interface Memory {
  /** Fraction 0..1 of the target's (scaled) dwell time. */
  progress: number;
  /** Tick time at which the pointer last left the target (only meaningful while not active). */
  leftAt: number;
}

function contains(r: Rect, p: Point, margin = 0): boolean {
  // Half-open on the far edges so rects that share an edge never both contain a point.
  return (
    p.x >= r.x - margin && p.x < r.x + r.w + margin && p.y >= r.y - margin && p.y < r.y + r.h + margin
  );
}

function validateConfig(cfg: DwellConfig): void {
  if (!(cfg.dwellMs > 0)) throw new RangeError(`dwellMs must be > 0 (got ${cfg.dwellMs})`);
  for (const key of ['lockOnMs', 'resumeTtlMs', 'hysteresisPx', 'refractoryMs'] as const) {
    if (!(cfg[key] >= 0)) throw new RangeError(`${key} must be >= 0 (got ${cfg[key]})`);
  }
}

export class DwellEngine {
  private cfg: DwellConfig;
  private targets: DwellTargetSpec[] = [];
  private byId = new Map<string, DwellTargetSpec>();
  private sample: PointerSample | null = null;
  private lastTick: number | null = null;

  private active: DwellTargetSpec | null = null;
  /** Selections of the active target during the current visit (drives `repeat`). */
  private selectsThisVisit = 0;
  /** False after an `allowRepeat: false` target was selected, until the pointer leaves it. */
  private armed = true;

  private lockCandidate: DwellTargetSpec | null = null;
  private lockStart = 0;

  private memory = new Map<string, Memory>();
  private refractoryUntil = -Infinity;
  private emitter = new Emitter<DwellEvent>();

  constructor(cfg: DwellConfig = DEFAULT_DWELL_CONFIG) {
    this.cfg = { ...cfg };
    validateConfig(this.cfg);
  }

  config(): Readonly<DwellConfig> {
    return this.cfg;
  }

  /** Merge config changes. Stored progress is a fraction, so it survives a dwell-time change. */
  setConfig(partial: Partial<DwellConfig>): void {
    const next = { ...this.cfg, ...partial };
    validateConfig(next);
    this.cfg = next;
  }

  /**
   * Replace the target set. Progress and the active/lock-on state survive for ids that are still
   * present (with their new rects); everything else is forgotten. If the active target vanished or
   * became disabled, the next tick emits its `exit`.
   */
  setTargets(specs: readonly DwellTargetSpec[]): void {
    const ids = new Set<string>();
    for (const s of specs) {
      if (ids.has(s.id)) throw new Error(`duplicate dwell target id "${s.id}"`);
      ids.add(s.id);
    }
    this.targets = specs.map((s) => ({ ...s, rect: { ...s.rect } }));
    this.byId = new Map(this.targets.map((s) => [s.id, s]));

    for (const id of [...this.memory.keys()]) {
      // The active target's memory is kept until its exit has been reported (see `leave`).
      if (!this.byId.has(id) && id !== this.active?.id) this.memory.delete(id);
    }
    if (this.active) {
      // Keep the old spec when the target is gone so the pending `exit` still carries its role.
      this.active = this.byId.get(this.active.id) ?? this.active;
    }
    if (this.lockCandidate) {
      const spec = this.byId.get(this.lockCandidate.id);
      this.lockCandidate = spec && spec.enabled ? spec : null;
    }
  }

  /** Current target set (copies made by `setTargets`). */
  targetSpecs(): readonly DwellTargetSpec[] {
    return this.targets;
  }

  /** Store the latest pointer sample. Out-of-order samples (older than the stored one) are ignored. */
  feed(sample: PointerSample): void {
    if (this.sample && sample.t < this.sample.t) return;
    this.sample = sample;
  }

  /** Advance the state machine to time `now` (performance.now() ms, normally the rAF timestamp). */
  tick(now: number): void {
    const prev = this.lastTick;
    if (prev !== null && now < prev) return; // time never runs backwards
    this.lastTick = now;
    const dt = prev === null ? 0 : Math.min(now - prev, MAX_TICK_DT_MS);
    const events: DwellEvent[] = [];

    const point = this.validPoint(now);
    const hit = point ? this.hitTest(point) : null;

    if (this.active && hit?.id === this.active.id) {
      this.accumulate(this.active, now, dt, events);
    } else {
      if (this.active) this.leave(now, events);
      if (hit) this.approach(hit, now, events);
      else this.lockCandidate = null;
    }

    this.prune(now);
    for (const ev of events) this.emitter.emit(ev);
  }

  /** Subscribe to enter/exit/select events; returns an unsubscribe function. */
  onEvent(cb: (ev: DwellEvent) => void): () => void {
    return this.emitter.on(cb);
  }

  /** Dwell progress 0..1 of a target: live for the active one, remembered (within the TTL) for others. */
  progress(id: string): number {
    return this.memory.get(id)?.progress ?? 0;
  }

  /** Id of the target accumulating dwell, or null. */
  activeId(): string | null {
    return this.active?.id ?? null;
  }

  /** Id of the target the pointer is locking onto (before it becomes active), or null. */
  lockOnId(): string | null {
    return this.lockCandidate?.id ?? null;
  }

  /** True while selections are suppressed after a selection. */
  inRefractory(now: number): boolean {
    return now < this.refractoryUntil;
  }

  /**
   * Forget all dwell state and the stored sample. Targets, config and listeners are kept.
   * No `exit` is emitted for a target that was active.
   */
  reset(): void {
    this.sample = null;
    this.lastTick = null;
    this.active = null;
    this.selectsThisVisit = 0;
    this.armed = true;
    this.lockCandidate = null;
    this.lockStart = 0;
    this.memory.clear();
    this.refractoryUntil = -Infinity;
  }

  // -------------------------------------------------------------------------

  private validPoint(now: number): Point | null {
    const s = this.sample;
    if (!s || !s.valid || now - s.t > STALE_SAMPLE_MS) return null;
    return { x: s.x, y: s.y };
  }

  private hitTest(p: Point): DwellTargetSpec | null {
    if (this.active) {
      const current = this.byId.get(this.active.id);
      if (current && current.enabled && contains(current.rect, p, this.cfg.hysteresisPx)) return current;
    }
    for (const t of this.targets) {
      if (t.enabled && contains(t.rect, p)) return t;
    }
    return null;
  }

  /** The pointer stayed on the active target for the interval (now - dt, now]. */
  private accumulate(target: DwellTargetSpec, now: number, dt: number, events: DwellEvent[]): void {
    this.active = target; // pick up a spec replaced by setTargets
    if (!this.armed) return;
    // Only the part of the interval after the refractory period counts.
    const from = Math.max(now - dt, this.refractoryUntil);
    const credit = Math.max(0, now - from);
    if (credit === 0) return;

    const mem = this.memoryFor(target.id, now);
    mem.progress += credit / (this.cfg.dwellMs * (target.dwellScale ?? 1));
    // Tolerance so that summing frame-sized fractions (e.g. 80 × 1/80) completes on the exact frame.
    if (mem.progress < 1 - 1e-9) return;

    events.push({
      type: 'select',
      targetId: target.id,
      role: target.role,
      index: target.index,
      t: now,
      repeat: this.selectsThisVisit > 0,
    });
    this.selectsThisVisit += 1;
    this.memory.clear(); // OptiKey clears all incomplete progress on a trigger
    this.memory.set(target.id, { progress: 0, leftAt: now });
    this.refractoryUntil = now + this.cfg.refractoryMs;
    if (target.allowRepeat === false) this.armed = false;
  }

  /** The active target lost the pointer (moved away, went invalid, or was disabled/removed). */
  private leave(now: number, events: DwellEvent[]): void {
    const target = this.active!;
    const mem = this.memory.get(target.id);
    const progress = mem?.progress ?? 0;
    events.push({ type: 'exit', targetId: target.id, role: target.role, index: target.index, t: now, progress });
    if (mem && progress > 0 && this.byId.has(target.id)) mem.leftAt = now;
    else this.memory.delete(target.id);
    this.active = null;
    this.selectsThisVisit = 0;
    this.armed = true;
  }

  /** The pointer is on `hit`, which is not active: resume it, or run its lock-on. */
  private approach(hit: DwellTargetSpec, now: number, events: DwellEvent[]): void {
    const mem = this.memory.get(hit.id);
    if (mem && mem.progress > 0 && now - mem.leftAt <= this.cfg.resumeTtlMs) {
      this.activate(hit, now, events);
      return;
    }
    if (this.lockCandidate?.id !== hit.id) {
      this.lockCandidate = hit;
      this.lockStart = now;
    }
    if (now - this.lockStart >= this.cfg.lockOnMs) {
      this.memory.set(hit.id, { progress: 0, leftAt: now });
      this.activate(hit, now, events);
    }
  }

  private activate(target: DwellTargetSpec, now: number, events: DwellEvent[]): void {
    this.active = target;
    this.lockCandidate = null;
    this.selectsThisVisit = 0;
    this.armed = true;
    events.push({ type: 'enter', targetId: target.id, role: target.role, index: target.index, t: now });
  }

  private memoryFor(id: string, now: number): Memory {
    let mem = this.memory.get(id);
    if (!mem) {
      mem = { progress: 0, leftAt: now };
      this.memory.set(id, mem);
    }
    return mem;
  }

  /** Drop remembered progress of inactive targets whose resume window has passed. */
  private prune(now: number): void {
    for (const [id, mem] of this.memory) {
      if (id !== this.active?.id && now - mem.leftAt > this.cfg.resumeTtlMs) this.memory.delete(id);
    }
  }
}

/**
 * Fields of a `dwell` log event (ARCHITECTURE §10): `{ev, id, role, index?, progress?, repeat?}`.
 * Exit progress is rounded to 3 decimals. Usage: `logger.log('dwell', dwellLogFields(ev))`.
 */
export function dwellLogFields(ev: DwellEvent): Record<string, unknown> {
  const data: Record<string, unknown> = { ev: ev.type, id: ev.targetId, role: ev.role };
  if (ev.index !== undefined) data.index = ev.index;
  if (ev.type === 'exit') data.progress = Math.round(ev.progress * 1000) / 1000;
  if (ev.type === 'select') data.repeat = ev.repeat;
  return data;
}
