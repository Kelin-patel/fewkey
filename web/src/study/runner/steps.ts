/**
 * The screens of one study session in run order, derived from its SessionPlan (ARCHITECTURE §10
 * "Screens"; STUDY_PROTOCOL §4). DOM-free.
 *
 * For every channel block b:
 *
 *   block_intro(b) → channel_setup(b)
 *     → for every condition c: condition_intro(b, c) → trial … trial → tlx(b, c) if the plan asks
 *   → break(b)                      (only between blocks)
 *
 * and finally `summary`. The block's warm-up phrases are the first practice trials of its first
 * condition (protocol.ts), so they follow that condition's intro and use its keyboard. The setup
 * screen comes before this sequence: it is where the plan is made.
 */
import type { ChannelKind, ConditionPlan, SessionPlan, TrialSpec } from '../../core/types.ts';

/** Warm-up and practice trials are excluded from analysis; only test trials count. */
export type TrialRole = 'warmup' | 'practice' | 'test';

/** A condition (cell) of the plan and where it sits. */
export interface CellRef {
  blockIndex: number;
  /** Index within the block (the `conditionIndex` of the logs). */
  conditionIndex: number;
  cell: ConditionPlan;
}

export interface BlockIntroStep {
  kind: 'block_intro';
  blockIndex: number;
  channel: ChannelKind;
}

export interface ChannelSetupStep {
  kind: 'channel_setup';
  blockIndex: number;
  channel: ChannelKind;
}

export interface ConditionIntroStep extends CellRef {
  kind: 'condition_intro';
}

export interface TrialStep extends CellRef {
  kind: 'trial';
  trial: TrialSpec;
  role: TrialRole;
  /** 0-based position among all trials of the session ("trial ordinal + 1 of n"). */
  ordinal: number;
}

export interface TlxStep extends CellRef {
  kind: 'tlx';
}

export interface BreakStep {
  kind: 'break';
  /** The block that has just ended. */
  blockIndex: number;
  nextChannel: ChannelKind;
}

export interface SummaryStep {
  kind: 'summary';
}

export type Step =
  | BlockIntroStep
  | ChannelSetupStep
  | ConditionIntroStep
  | TrialStep
  | TlxStep
  | BreakStep
  | SummaryStep;

export type StepKind = Step['kind'];

/**
 * The role of trial `position` (0-based) of condition `conditionIndex`: the first
 * `warmupPerBlock` practice trials of a block's first condition are its warm-up.
 */
export function trialRole(trial: TrialSpec, conditionIndex: number, position: number, warmupPerBlock: number): TrialRole {
  if (!trial.practice) return 'test';
  return conditionIndex === 0 && position < warmupPerBlock ? 'warmup' : 'practice';
}

/**
 * Every step of the session in run order, ending with `summary`.
 *
 * @param warmupPerBlock the protocol's warm-up count, used only to label trials (the plan itself
 *   marks warm-up phrases as practice)
 */
export function buildSteps(plan: SessionPlan, warmupPerBlock: number): Step[] {
  const steps: Step[] = [];
  let ordinal = 0;
  plan.blocks.forEach((block, blockIndex) => {
    steps.push({ kind: 'block_intro', blockIndex, channel: block.channel });
    steps.push({ kind: 'channel_setup', blockIndex, channel: block.channel });
    block.conditions.forEach((cell, conditionIndex) => {
      const ref: CellRef = { blockIndex, conditionIndex, cell };
      steps.push({ kind: 'condition_intro', ...ref });
      cell.trials.forEach((trial, position) => {
        const role = trialRole(trial, conditionIndex, position, warmupPerBlock);
        steps.push({ kind: 'trial', ...ref, trial, role, ordinal: ordinal++ });
      });
      if (cell.tlx) steps.push({ kind: 'tlx', ...ref });
    });
    const next = plan.blocks[blockIndex + 1];
    if (next) steps.push({ kind: 'break', blockIndex, nextChannel: next.channel });
  });
  steps.push({ kind: 'summary' });
  return steps;
}

/** The block a step belongs to (a break belongs to the block that has just ended), or null. */
export function blockIndexOf(step: Step): number | null {
  return step.kind === 'summary' ? null : step.blockIndex;
}
