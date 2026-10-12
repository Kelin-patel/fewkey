/**
 * Navigation through a session's steps (steps.ts): which screen is current, the detour through
 * channel setup when the experimenter recalibrates, trial outcomes and progress counters.
 * It logs nothing; StudySession (session.ts) wraps it with the logging. DOM-free.
 *
 * Positions. Every entry into a step gets a new `visit` number, so `{index, visit}` identifies one
 * showing of one screen. Screens use it as their React key (re-running a trial remounts its
 * typing surface) and pass it back with their results, so a late callback from a screen that is
 * no longer shown is recognised and ignored.
 *
 * Recalibration (STUDY_PROTOCOL §4 "Pausing"). From a step of the current block (its channel setup,
 * a condition intro, a trial or a TLX), `recalibrate()` jumps to the block's channel setup and
 * remembers the step it left. When channel setup completes, `next()` returns to that step, so an
 * interrupted trial is run again with the same TrialSpec.
 *
 * Skipping a block (e.g. its channel cannot start: camera blocked, no internet for gaze). From any
 * step of the current block, `skipBlock()` records the block's trials that have no outcome yet as
 * skipped and goes on to the next block's intro, or to the summary after the last block.
 */
import { blockIndexOf, type ChannelSetupStep, type Step, type TrialStep } from './steps.ts';

export interface FlowPosition {
  index: number;
  visit: number;
}

/** How a trial ended: Done, or skipped by the experimenter. */
export type TrialOutcome = 'completed' | 'skipped';

export interface FlowProgress {
  blockIndex: number | null;
  blockCount: number;
  /** 0-based ordinal of the current trial, or null when the current step is not a trial. */
  trialOrdinal: number | null;
  totalTrials: number;
  /** Trials with an outcome (completed or skipped). */
  trialsDone: number;
  testTotal: number;
  /** Test trials completed with Done. */
  testDone: number;
  skipped: number;
  /** Trial attempts interrupted by a recalibration after their Start gate (each is run again). */
  aborted: number;
  /** Trials of the current block without an outcome yet (what `skipBlock` would skip); 0 at a break or the summary. */
  blockTrialsLeft: number;
}

const RECALIBRATABLE: ReadonlySet<Step['kind']> = new Set(['channel_setup', 'condition_intro', 'trial', 'tlx']);
/** Steps inside a running block (a break follows its block, so it is not one of them). */
const IN_BLOCK: ReadonlySet<Step['kind']> = new Set(['block_intro', 'channel_setup', 'condition_intro', 'trial', 'tlx']);

export class StudyFlow {
  readonly steps: readonly Step[];
  private cursor = 0;
  private visit = 0;
  /** `{cursor, visit}`; a new object per entry, so its identity marks a visit too. */
  private pos: FlowPosition = Object.freeze({ index: 0, visit: 0 });
  /** Step to return to when channel setup completes after a recalibration. */
  private returnTo: number | null = null;
  private readonly outcomes = new Map<number, TrialOutcome>();
  private abortedCount = 0;
  private endedEarly = false;
  private readonly trialSteps: readonly TrialStep[];

  constructor(steps: readonly Step[]) {
    if (steps.length === 0 || steps[steps.length - 1].kind !== 'summary') {
      throw new Error('StudyFlow: the steps must end with the summary');
    }
    this.steps = steps;
    this.trialSteps = steps.filter((s): s is TrialStep => s.kind === 'trial');
  }

  get step(): Step {
    return this.steps[this.cursor];
  }

  /** The current position; the same object for the whole visit. */
  get position(): FlowPosition {
    return this.pos;
  }

  /** True when `pos` is the step being shown now. */
  isCurrent(pos: FlowPosition): boolean {
    return pos.index === this.cursor && pos.visit === this.visit;
  }

  get finished(): boolean {
    return this.step.kind === 'summary';
  }

  /** True when the session reached the summary through `end()` rather than its last step. */
  get ended(): boolean {
    return this.endedEarly;
  }

  /** Index of the step to come back to after the current channel setup, if any. */
  get pendingReturn(): number | null {
    return this.returnTo;
  }

  /** Advance to the next step (or back to the interrupted step after a recalibration). */
  next(): void {
    if (this.finished) return;
    if (this.step.kind === 'channel_setup' && this.returnTo !== null) {
      const target = this.returnTo;
      this.returnTo = null;
      this.enter(target);
    } else {
      this.enter(this.cursor + 1);
    }
  }

  canRecalibrate(): boolean {
    return RECALIBRATABLE.has(this.step.kind);
  }

  /**
   * Go to the current block's channel setup; the step left is shown again afterwards (a
   * recalibration during channel setup keeps the step remembered earlier). Returns false, and
   * changes nothing, when the current step cannot be recalibrated.
   */
  recalibrate(): boolean {
    if (!this.canRecalibrate()) return false;
    const block = blockIndexOf(this.step);
    const setup = this.steps.findIndex((s): s is ChannelSetupStep => s.kind === 'channel_setup' && s.blockIndex === block);
    if (this.step.kind !== 'channel_setup') this.returnTo = this.cursor;
    this.enter(setup);
    return true;
  }

  canSkipBlock(): boolean {
    return IN_BLOCK.has(this.step.kind);
  }

  /**
   * Leave the current block: its trials without an outcome (the current one included) are recorded
   * as skipped, and the next block's intro (or the summary) is entered. Returns the number of
   * trials skipped, or null, changing nothing, when the current step is not inside a block.
   */
  skipBlock(): number | null {
    if (!this.canSkipBlock()) return null;
    const block = blockIndexOf(this.step);
    let skipped = 0;
    for (const t of this.trialSteps) {
      if (t.blockIndex !== block || this.outcomes.has(t.trial.index)) continue;
      this.outcomes.set(t.trial.index, 'skipped');
      skipped++;
    }
    this.returnTo = null;
    const next = this.steps.findIndex((s) => s.kind === 'block_intro' && s.blockIndex > (block ?? -1));
    this.enter(next >= 0 ? next : this.steps.length - 1);
    return skipped;
  }

  /** Count a trial attempt that was interrupted after its Start gate (it will be run again). */
  recordAbort(): void {
    this.abortedCount++;
  }

  /** Record how the current trial ended (does not advance). */
  recordTrial(outcome: TrialOutcome): void {
    const step = this.step;
    if (step.kind !== 'trial') throw new Error(`StudyFlow: no trial is running (current step: ${step.kind})`);
    this.outcomes.set(step.trial.index, outcome);
  }

  /** Jump to the summary, skipping whatever is left. */
  end(): void {
    if (this.finished) return;
    this.endedEarly = true;
    this.returnTo = null;
    this.enter(this.steps.length - 1);
  }

  outcome(trialIndex: number): TrialOutcome | undefined {
    return this.outcomes.get(trialIndex);
  }

  progress(): FlowProgress {
    const step = this.step;
    const block = this.canSkipBlock() ? blockIndexOf(step) : null;
    let testDone = 0;
    let skipped = 0;
    let blockTrialsLeft = 0;
    for (const t of this.trialSteps) {
      const o = this.outcomes.get(t.trial.index);
      if (o === 'skipped') skipped++;
      else if (o === 'completed' && t.role === 'test') testDone++;
      if (o === undefined && t.blockIndex === block) blockTrialsLeft++;
    }
    return {
      blockIndex: blockIndexOf(step),
      blockCount: this.steps.filter((s) => s.kind === 'block_intro').length,
      trialOrdinal: step.kind === 'trial' ? step.ordinal : null,
      totalTrials: this.trialSteps.length,
      trialsDone: this.outcomes.size,
      testTotal: this.trialSteps.filter((t) => t.role === 'test').length,
      testDone,
      skipped,
      aborted: this.abortedCount,
      blockTrialsLeft,
    };
  }

  private enter(index: number): void {
    this.cursor = index;
    this.visit++;
    this.pos = Object.freeze({ index, visit: this.visit });
  }
}
