/**
 * The end-of-session table: per condition, the mean entry rate and error rates of its test
 * trials, read back from the `trial_end` events of the session log. DOM-free.
 *
 * Counted: test trials that ended with Done (a `trial_end` whose trial index has no `skip_trial`
 * event). Practice and warm-up trials, skipped trials and trials interrupted by a recalibration
 * (which never log `trial_end`; their re-run does) are left out, as in the analysis
 * (STUDY_PROTOCOL §7). Rates with no observations are NaN.
 */
import type { Condition, LogEvent, SessionPlan, TrialMetrics } from '../../core/types.ts';

export interface ConditionSummary {
  blockIndex: number;
  conditionIndex: number;
  condition: Condition;
  decoderLabel: string;
  /** Planned test trials of the condition. */
  planned: number;
  /** Test trials counted (ended with Done). */
  n: number;
  meanWpm: number;
  /** Word error rate, percent. */
  meanWer: number;
  /** Key selection error rate, as a fraction (TrialMetrics.keyErrorRate). */
  meanKeyErrorRate: number;
  /** LLM decodes that fell back to n-gram ranking, over every trial of the condition. */
  fallbacks: number;
}

/** Mean of the finite values; NaN when there are none (a trial without letters has a NaN key error rate). */
export function meanFinite(values: readonly number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  return finite.length === 0 ? NaN : finite.reduce((a, b) => a + b, 0) / finite.length;
}

interface TrialEndEvent extends LogEvent {
  trial: { index: number };
  metrics: TrialMetrics;
}

const isTrialEnd = (e: LogEvent): e is TrialEndEvent =>
  e.type === 'trial_end' &&
  typeof (e.trial as { index?: unknown } | undefined)?.index === 'number' &&
  typeof e.metrics === 'object' &&
  e.metrics !== null;

export function conditionSummaries(plan: SessionPlan, events: readonly LogEvent[]): ConditionSummary[] {
  const metricsByTrial = new Map<number, TrialMetrics>();
  const skipped = new Set<number>();
  for (const e of events) {
    if (isTrialEnd(e)) metricsByTrial.set(e.trial.index, e.metrics);
    else if (e.type === 'skip_trial' && typeof e.trialIndex === 'number') skipped.add(e.trialIndex);
  }
  return plan.blocks.flatMap((block, blockIndex) =>
    block.conditions.map((cell, conditionIndex) => {
      const tests = cell.trials.filter((t) => !t.practice);
      const counted = tests
        .filter((t) => !skipped.has(t.index))
        .map((t) => metricsByTrial.get(t.index))
        .filter((m): m is TrialMetrics => m !== undefined);
      const fallbacks = cell.trials.reduce((sum, t) => sum + (metricsByTrial.get(t.index)?.fallbacks ?? 0), 0);
      return {
        blockIndex,
        conditionIndex,
        condition: cell.condition,
        decoderLabel: cell.decoderLabel,
        planned: tests.length,
        n: counted.length,
        meanWpm: meanFinite(counted.map((m) => m.wpm)),
        meanWer: meanFinite(counted.map((m) => m.wer)),
        meanKeyErrorRate: meanFinite(counted.map((m) => m.keyErrorRate)),
        fallbacks,
      };
    }),
  );
}
