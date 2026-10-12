import { describe, expect, it } from 'vitest';
import { DEFAULT_PROTOCOL, generateSessionPlan } from '../protocol.ts';
import { StudyFlow } from './flow.ts';
import { buildSteps } from './steps.ts';

const PHRASES = Array.from({ length: 478 }, (_, i) => `phrase number ${i}`);
const newFlow = () => new StudyFlow(buildSteps(generateSessionPlan('P1', 1, 1, PHRASES), DEFAULT_PROTOCOL.warmupPerBlock));

/** Advance until the current step satisfies `pred`. */
function advanceTo(flow: StudyFlow, pred: (f: StudyFlow) => boolean): void {
  for (let i = 0; i < 1000 && !pred(flow); i++) {
    if (flow.step.kind === 'trial') flow.recordTrial('completed');
    flow.next();
  }
  if (!pred(flow)) throw new Error('state not reached');
}

describe('StudyFlow', () => {
  it('walks every step once with next() and stops at the summary', () => {
    const flow = newFlow();
    const seen: string[] = [];
    while (!flow.finished) {
      seen.push(flow.step.kind);
      if (flow.step.kind === 'trial') flow.recordTrial('completed');
      flow.next();
    }
    expect(seen).toHaveLength(flow.steps.length - 1);
    expect(seen.filter((k) => k === 'trial')).toHaveLength(57);
    const p = flow.progress();
    expect(p).toMatchObject({ totalTrials: 57, trialsDone: 57, testTotal: 36, testDone: 36, skipped: 0, aborted: 0, blockCount: 3 });
    expect(flow.ended).toBe(false);
    flow.next(); // no-op at the summary
    expect(flow.step.kind).toBe('summary');
  });

  it('gives every entry a new visit number', () => {
    const flow = newFlow();
    const a = flow.position;
    flow.next();
    expect(flow.isCurrent(a)).toBe(false);
    expect(flow.position.visit).toBe(a.visit + 1);
  });

  it('recalibrate from a trial goes to the block’s channel setup and then re-runs the same trial', () => {
    const flow = newFlow();
    advanceTo(flow, (f) => f.step.kind === 'trial' && f.step.blockIndex === 1 && f.step.conditionIndex === 2);
    const interrupted = flow.step;
    const before = flow.position;
    expect(flow.canRecalibrate()).toBe(true);
    expect(flow.recalibrate()).toBe(true);
    flow.recordAbort();
    expect(flow.step).toMatchObject({ kind: 'channel_setup', blockIndex: 1 });
    expect(flow.pendingReturn).toBe(before.index);

    // A second recalibration during channel setup keeps the remembered trial.
    expect(flow.recalibrate()).toBe(true);
    expect(flow.step.kind).toBe('channel_setup');

    flow.next();
    expect(flow.step).toBe(interrupted); // the same TrialSpec
    expect(flow.position.index).toBe(before.index);
    expect(flow.position.visit).toBeGreaterThan(before.visit); // a new showing (remount)
    expect(flow.pendingReturn).toBeNull();
    expect(flow.progress()).toMatchObject({ aborted: 1, trialsDone: expect.any(Number) });

    // After the re-run, the flow continues normally.
    flow.recordTrial('completed');
    flow.next();
    expect(flow.step.kind === 'trial' || flow.step.kind === 'tlx').toBe(true);
  });

  it('recalibrate from a condition intro or a TLX returns to that screen', () => {
    const flow = newFlow();
    advanceTo(flow, (f) => f.step.kind === 'tlx');
    const tlx = flow.step;
    flow.recalibrate();
    flow.next();
    expect(flow.step).toBe(tlx);
    flow.next();
    expect(flow.step.kind).toBe('condition_intro');
    const intro = flow.step;
    flow.recalibrate();
    flow.next();
    expect(flow.step).toBe(intro);
  });

  it('cannot recalibrate at a block intro, a break or the summary', () => {
    const flow = newFlow();
    expect(flow.step.kind).toBe('block_intro');
    expect(flow.canRecalibrate()).toBe(false);
    expect(flow.recalibrate()).toBe(false);
    expect(flow.step.kind).toBe('block_intro');
    advanceTo(flow, (f) => f.step.kind === 'break');
    expect(flow.recalibrate()).toBe(false);
    flow.end();
    expect(flow.recalibrate()).toBe(false);
  });

  it('counts skipped trials and completed test trials separately', () => {
    const flow = newFlow();
    advanceTo(flow, (f) => f.step.kind === 'trial' && f.step.role === 'test');
    flow.recordTrial('skipped');
    flow.next();
    expect(flow.step.kind).toBe('trial');
    flow.recordTrial('completed');
    expect(flow.progress()).toMatchObject({ skipped: 1, testDone: 1, trialsDone: 4 });
  });

  it('skipBlock() skips the block’s open trials and goes on to the next block intro', () => {
    const flow = newFlow();
    advanceTo(flow, (f) => f.step.kind === 'channel_setup');
    expect(flow.canSkipBlock()).toBe(true);
    expect(flow.progress().blockTrialsLeft).toBe(19); // 1 warm-up + 6 × (1 practice + 2 test)
    expect(flow.skipBlock()).toBe(19);
    expect(flow.step).toMatchObject({ kind: 'block_intro', blockIndex: 1 });
    expect(flow.progress()).toMatchObject({ skipped: 19, trialsDone: 19, testDone: 0, blockTrialsLeft: 19 });

    // Mid-block, after a recalibration detour: only the trials without an outcome are skipped,
    // and the pending return is forgotten.
    advanceTo(flow, (f) => f.step.kind === 'trial' && f.step.blockIndex === 1 && f.step.conditionIndex === 1);
    flow.recalibrate();
    expect(flow.pendingReturn).not.toBeNull();
    expect(flow.skipBlock()).toBe(15); // 19 − (warm-up + 3 trials of the first condition)
    expect(flow.pendingReturn).toBeNull();
    expect(flow.step).toMatchObject({ kind: 'block_intro', blockIndex: 2 });

    // From the last block the summary follows; a break or the summary cannot be skipped.
    expect(flow.skipBlock()).toBe(19);
    expect(flow.step.kind).toBe('summary');
    expect(flow.ended).toBe(false);
    expect(flow.progress()).toMatchObject({ trialsDone: 57, skipped: 53, blockTrialsLeft: 0 });
    expect(flow.skipBlock()).toBeNull();
    const other = newFlow();
    advanceTo(other, (f) => f.step.kind === 'break');
    expect(other.canSkipBlock()).toBe(false);
    expect(other.skipBlock()).toBeNull();
    expect(other.step.kind).toBe('break');
  });

  it('end() jumps to the summary and forgets a pending return', () => {
    const flow = newFlow();
    advanceTo(flow, (f) => f.step.kind === 'trial');
    flow.recalibrate();
    flow.end();
    expect(flow.step.kind).toBe('summary');
    expect(flow.ended).toBe(true);
    expect(flow.pendingReturn).toBeNull();
  });

  it('reports the trial ordinal only on trial steps, and records outcomes only there', () => {
    const flow = newFlow();
    expect(flow.progress().trialOrdinal).toBeNull();
    advanceTo(flow, (f) => f.step.kind === 'trial');
    expect(flow.progress().trialOrdinal).toBe(0);
    advanceTo(flow, (f) => f.step.kind === 'tlx');
    expect(flow.progress().trialOrdinal).toBeNull();
    expect(() => flow.recordTrial('completed')).toThrow(/no trial is running/);
  });
});
