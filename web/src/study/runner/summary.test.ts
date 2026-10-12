import { describe, expect, it } from 'vitest';
import type { LogEvent, SessionPlan, TrialMetrics } from '../../core/types.ts';
import { generateSessionPlan } from '../protocol.ts';
import { NO_TEST_OPTIONS, protocolFor } from './setup.ts';
import { conditionSummaries, meanFinite } from './summary.ts';

const PHRASES = Array.from({ length: 478 }, (_, i) => `phrase number ${i}`);

const metrics = (over: Partial<TrialMetrics>): TrialMetrics => ({ wpm: 10, wer: 0, keyErrorRate: 0, fallbacks: 0, ...over }) as TrialMetrics;
const trialEnd = (index: number, m: Partial<TrialMetrics>): LogEvent => ({ t: 0, type: 'trial_end', trial: { index }, metrics: metrics(m) });

describe('meanFinite', () => {
  it('averages finite values and is NaN without any', () => {
    expect(meanFinite([1, 2, NaN, 3])).toBe(2);
    expect(meanFinite([NaN])).toBeNaN();
    expect(meanFinite([])).toBeNaN();
  });
});

describe('conditionSummaries', () => {
  const plan: SessionPlan = generateSessionPlan('P2', 2, 1, PHRASES); // default protocol
  const first = plan.blocks[0].conditions[0]; // warm-up, practice, test, test
  const tests = first.trials.filter((t) => !t.practice);

  it('averages the test trials of each condition and ignores practice and warm-up', () => {
    const events = [
      trialEnd(first.trials[0].index, { wpm: 99 }), // warm-up
      trialEnd(first.trials[1].index, { wpm: 99 }), // practice
      trialEnd(tests[0].index, { wpm: 8, wer: 20, keyErrorRate: 0.1 }),
      trialEnd(tests[1].index, { wpm: 12, wer: 0, keyErrorRate: NaN, fallbacks: 2 }),
    ];
    const rows = conditionSummaries(plan, events);
    expect(rows).toHaveLength(18);
    expect(rows[0]).toMatchObject({ blockIndex: 0, conditionIndex: 0, planned: 2, n: 2, meanWpm: 10, meanWer: 10, meanKeyErrorRate: 0.1, fallbacks: 2 });
    expect(rows[1]).toMatchObject({ n: 0, planned: 2 });
    expect(rows[1].meanWpm).toBeNaN();
  });

  it('leaves out skipped trials and counts only the last trial_end of a trial index', () => {
    const events: LogEvent[] = [
      trialEnd(tests[0].index, { wpm: 5 }),
      trialEnd(tests[0].index, { wpm: 15 }),
      { t: 0, type: 'skip_trial', trialIndex: tests[1].index },
      trialEnd(tests[1].index, { wpm: 1 }),
    ];
    expect(conditionSummaries(plan, events)[0]).toMatchObject({ n: 1, meanWpm: 15 });
  });

  it('works for a reduced plan', () => {
    const reduced = generateSessionPlan('T', 1, 1, PHRASES, protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true }));
    const events = reduced.blocks.flatMap((b) => b.conditions.map((c) => trialEnd(c.trials[0].index, { wpm: 20 })));
    expect(conditionSummaries(reduced, events).every((r) => r.n === 1 && r.meanWpm === 20)).toBe(true);
  });
});
