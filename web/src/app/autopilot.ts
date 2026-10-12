/**
 * Autopilot: a simulated, error-free typist for demos and end-to-end tests. Never used with
 * participants. DOM-free.
 *
 * `decideGoal` is the typist's policy. Given the surface phase, the phrase and the live
 * ComposerState, it says which target to dwell on next:
 *  - the Start target while the start gate is shown;
 *  - for each word, the group key of every letter in turn. Consecutive letters on the same key
 *    need no separate step: the typist stays on the key and the dwell engine's repeat-on-stay
 *    selects it again;
 *  - with the full code typed: wait while the decode is pending, then Accept if the selected
 *    candidate is the intended word, otherwise Next;
 *  - Delete whenever the typed keys are not a prefix of the intended code, or a committed word
 *    differs from the phrase (Delete un-commits it, and Next then fixes the pick);
 *  - Done once every word is committed.
 * Two fallbacks keep it from looping. If the intended word is not among the (capped) candidates,
 * the selected candidate is accepted and that word is left as it is. If the correct code yields
 * no candidates at all (the word is not in the lexicon), it selects Done, which ends the text
 * without that word.
 *
 * `AutopilotSource` is the typist's hand. It is a PointerSource that the typing surface uses
 * instead of the real pointer and advances once per animation frame with `step(now)`. It moves
 * to a point near the centre of the goal's key with a minimum-jerk profile (Flash & Hogan 1985)
 * over a distance-dependent travel time, adds small Gaussian jitter to every sample, and holds
 * still after each selection until the selection has taken effect in the composer. Selection
 * timing is left to the DwellEngine, so the typing speed is that of the configured dwell time.
 */
import type { ComposerState, LetterLayout, Point, Rect } from '../core/types.ts';
import { createKeymap } from '../decoder/keymap.ts';
import { BaseSource } from '../input/sourceBase.ts';
import type { ControlName } from '../keyboard/geometry.ts';

/** Phase of the typing surface: the start gate, the active keyboard, or finished. */
export type SurfacePhase = 'gate' | 'typing' | 'done';

/** The phrase as the typist intends to type it. */
export interface PhrasePlan {
  words: string[];
  /** Key code of each word under the layout. */
  codes: number[][];
}

/** The plan for `phrase`, or null when there is nothing typeable (empty, or a word outside a–z). */
export function planPhrase(phrase: string | null | undefined, layout: LetterLayout): PhrasePlan | null {
  const words = (phrase ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0 || !words.every((w) => /^[a-z]+$/.test(w))) return null;
  const keymap = createKeymap(layout);
  return { words, codes: words.map((w) => keymap.code(w)) };
}

export type AutopilotGoal =
  | { kind: 'start' }
  | { kind: 'letter'; group: number }
  | { kind: 'delete' | 'next' | 'done' }
  /** `unreachable`: the intended word is not among the candidates; commit the selection anyway. */
  | { kind: 'accept'; unreachable: boolean }
  /** Hold still: the decode for the typed keys is still pending. */
  | { kind: 'wait' }
  /** Nothing left to do. */
  | { kind: 'idle' };

/**
 * The typist's next goal. `unreachable` holds the indices of words already given up on
 * (accepted although wrong because the intended word was not offered).
 */
export function decideGoal(
  phase: SurfacePhase,
  plan: PhrasePlan,
  state: ComposerState,
  unreachable: ReadonlySet<number> = new Set(),
): AutopilotGoal {
  if (phase === 'gate') return { kind: 'start' };
  if (phase === 'done') return { kind: 'idle' };
  const { committed, keys, result, sel, pending } = state;
  const { words, codes } = plan;

  const wrongCommit = committed.some((c, j) => j >= words.length || (c.word !== words[j] && !unreachable.has(j)));
  if (wrongCommit) return { kind: 'delete' };

  const i = committed.length;
  if (i >= words.length) return keys.length > 0 ? { kind: 'delete' } : { kind: 'done' };

  const code = codes[i];
  if (keys.length > code.length || keys.some((g, j) => g !== code[j])) return { kind: 'delete' };
  if (keys.length < code.length) return { kind: 'letter', group: code[keys.length] };

  if (pending || !result) return { kind: 'wait' };
  const n = result.candidates.length;
  if (n === 0) return { kind: 'done' };
  const want = words[i];
  if (result.candidates[Math.min(sel, n - 1)].word === want) return { kind: 'accept', unreachable: false };
  if (!result.candidates.some((c) => c.word === want)) return { kind: 'accept', unreachable: true };
  return { kind: 'next' };
}

// ---------------------------------------------------------------------------
// The simulated pointer
// ---------------------------------------------------------------------------

/** Drawn rects the typist aims at (viewport px). */
export interface AutopilotRects {
  /** The Start target while the gate is shown, else null. */
  start: Rect | null;
  letters: readonly Rect[];
  controls: Readonly<Record<ControlName, Rect>>;
}

/** What the typist sees on each step. */
export interface AutopilotView {
  phase: SurfacePhase;
  state: ComposerState;
  rects: AutopilotRects;
  /**
   * Changes whenever a selection could have taken effect: a new composer state, a composer
   * no-op, or a phase change.
   */
  version: number;
}

export interface AutopilotOptions {
  /** Where the pointer starts (viewport px); see also `placeAt`. Default (0, 0). */
  startAt?: Point;
  /** Uniform [0, 1) generator; seed it for reproducible runs. Default Math.random. */
  random?: () => number;
  /** SD of the per-sample positional jitter, px. Default 2. */
  jitterPx?: number;
  /** Longest hold after a selection while waiting for it to take effect, ms. Default 1500. */
  settleTimeoutMs?: number;
}

/** Travel time = base + per-px · distance, capped: a plausible hand, not a pointing model. */
export const TRAVEL_BASE_MS = 200;
export const TRAVEL_MS_PER_PX = 0.4;
export const TRAVEL_MAX_MS = 700;
/** The aim point lies within ±AIM_SPREAD/2 of the key's width and height around its centre. */
export const AIM_SPREAD = 0.2;

export function travelMs(distancePx: number): number {
  return Math.min(TRAVEL_MAX_MS, TRAVEL_BASE_MS + TRAVEL_MS_PER_PX * distancePx);
}

/** Minimum-jerk position fraction at normalised time u ∈ [0, 1]. */
export function minimumJerk(u: number): number {
  const v = Math.min(1, Math.max(0, u));
  return v * v * v * (10 - 15 * v + 6 * v * v);
}

interface Movement {
  from: Point;
  to: Point;
  t0: number;
  durationMs: number;
}

function goalRect(goal: AutopilotGoal, rects: AutopilotRects): Rect | null {
  switch (goal.kind) {
    case 'start':
      return rects.start;
    case 'letter':
      return rects.letters[goal.group] ?? null;
    case 'accept':
    case 'next':
    case 'delete':
    case 'done':
      return rects.controls[goal.kind];
    case 'wait':
    case 'idle':
      return null;
  }
}

/** Identity of the target a goal points at; a repeated goal keeps the current aim. */
function goalTarget(goal: AutopilotGoal): string {
  return goal.kind === 'letter' ? `letter-${goal.group}` : goal.kind;
}

export class AutopilotSource extends BaseSource {
  /** A simulated pointer is never drift-corrected, like the mouse. */
  readonly kind = 'mouse' as const;

  private readonly plan: PhrasePlan | null;
  private readonly view: () => AutopilotView;
  private readonly random: () => number;
  private readonly jitterPx: number;
  private readonly settleTimeoutMs: number;

  private running = false;
  private pos: Point;
  private movement: Movement | null = null;
  private aimedAt: string | null = null;
  private awaiting: { since: number; version: number } | null = null;
  private readonly unreachable = new Set<number>();
  private selections = 0;

  constructor(plan: PhrasePlan | null, view: () => AutopilotView, opts: AutopilotOptions) {
    super();
    this.plan = plan;
    this.view = view;
    this.pos = { ...(opts.startAt ?? { x: 0, y: 0 }) };
    this.random = opts.random ?? Math.random;
    this.jitterPx = opts.jitterPx ?? 2;
    this.settleTimeoutMs = opts.settleTimeoutMs ?? 1500;
  }

  async start(): Promise<void> {
    this.running = true;
    this.setStatus('ready');
  }

  stop(): void {
    this.running = false;
    this.setStatus('idle');
  }

  /** A simulated typist does not drift. */
  applyOffset(): void {}

  info(): Record<string, unknown> {
    return {
      kind: this.kind,
      tracker: 'autopilot',
      status: this.status(),
      words: this.plan?.words.length ?? 0,
      jitterPx: this.jitterPx,
      selections: this.selections,
      unreachableWords: [...this.unreachable],
    };
  }

  /** Put the pointer at `p` at once, abandoning any movement (e.g. its rest position before typing). */
  placeAt(p: Point): void {
    this.pos = { ...p };
    this.movement = null;
    this.aimedAt = null;
  }

  /** The dwell engine selected a target: hold still until the selection has taken effect. */
  noteSelection(now: number): void {
    this.selections++;
    this.awaiting = { since: now, version: this.view().version };
  }

  /** Advance the typist to time `now` and emit one sample. Without a phrase nothing is emitted. */
  step(now: number): void {
    if (!this.running || !this.plan) return;
    const view = this.view();
    const holding =
      this.awaiting !== null && view.version === this.awaiting.version && now - this.awaiting.since < this.settleTimeoutMs;
    if (!holding) {
      this.awaiting = null;
      this.pursue(decideGoal(view.phase, this.plan, view.state, this.unreachable), view, now);
    }
    if (this.movement) {
      const m = this.movement;
      const f = minimumJerk((now - m.t0) / m.durationMs);
      this.pos = { x: m.from.x + (m.to.x - m.from.x) * f, y: m.from.y + (m.to.y - m.from.y) * f };
    }
    const x = this.pos.x + this.gaussian() * this.jitterPx;
    const y = this.pos.y + this.gaussian() * this.jitterPx;
    this.emitSample({ x, y, t: now, valid: true, rawX: x, rawY: y });
  }

  private pursue(goal: AutopilotGoal, view: AutopilotView, now: number): void {
    if (goal.kind === 'accept' && goal.unreachable) this.unreachable.add(view.state.committed.length);
    const rect = goalRect(goal, view.rects);
    const target = goalTarget(goal);
    if (!rect || target === this.aimedAt) return;
    this.aimedAt = target;
    const to = {
      x: rect.x + rect.w * (0.5 + AIM_SPREAD * (this.random() - 0.5)),
      y: rect.y + rect.h * (0.5 + AIM_SPREAD * (this.random() - 0.5)),
    };
    const distance = Math.hypot(to.x - this.pos.x, to.y - this.pos.y);
    this.movement = { from: { ...this.pos }, to, t0: now, durationMs: travelMs(distance) };
  }

  /** Standard normal deviate (Box–Muller). */
  private gaussian(): number {
    const u1 = 1 - this.random(); // (0, 1]: log(0) is avoided
    const u2 = this.random();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
}
