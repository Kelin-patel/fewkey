import { describe, expect, it } from 'vitest';
import type { SessionPlan } from '../../core/types.ts';
import { DEFAULT_PROTOCOL, generateSessionPlan, type ProtocolConfig } from '../protocol.ts';
import { protocolFor, NO_TEST_OPTIONS } from './setup.ts';
import { buildSteps, type Step, type TrialStep } from './steps.ts';

const PHRASES = Array.from({ length: 478 }, (_, i) => `phrase number ${i}`);
const planFor = (config: ProtocolConfig = DEFAULT_PROTOCOL, p = 3, session = 1): SessionPlan =>
  generateSessionPlan(`P${p}`, p, session, PHRASES, config);
const trials = (steps: Step[]) => steps.filter((s): s is TrialStep => s.kind === 'trial');

/** The step kinds as a compact string, e.g. "I S C t t T". */
const shape = (steps: Step[]) =>
  steps
    .map((s) => ({ block_intro: 'I', channel_setup: 'S', condition_intro: 'C', trial: 't', tlx: 'T', break: 'B', summary: 'Z' })[s.kind])
    .join('');

describe('buildSteps: the default protocol', () => {
  const plan = planFor();
  const steps = buildSteps(plan, DEFAULT_PROTOCOL.warmupPerBlock);

  it('runs all 57 trials in plan order, each exactly once', () => {
    const t = trials(steps);
    expect(t).toHaveLength(57);
    expect(t.map((s) => s.trial.index)).toEqual([...Array(57).keys()]);
    expect(t.map((s) => s.ordinal)).toEqual([...Array(57).keys()]);
    expect(t.filter((s) => s.role === 'test')).toHaveLength(36);
  });

  it('has, per block: intro, channel setup, then 6 × (condition intro, trials, TLX); breaks only between blocks', () => {
    const block1 = 'IS' + 'CttttT' + 'CtttT'.repeat(5); // warm-up + practice + 2 tests in the first cell
    const blockN = 'IS' + 'CttttT' + 'CtttT'.repeat(5);
    expect(shape(steps)).toBe(`${block1}B${blockN}B${blockN}Z`);
  });

  it('places each TLX right after the last trial of its own condition', () => {
    steps.forEach((s, i) => {
      if (s.kind !== 'tlx') return;
      const before = steps[i - 1];
      expect(before.kind).toBe('trial');
      if (before.kind !== 'trial') return;
      expect([before.blockIndex, before.conditionIndex]).toEqual([s.blockIndex, s.conditionIndex]);
      expect(before.trial).toBe(s.cell.trials.at(-1));
    });
    expect(steps.filter((s) => s.kind === 'tlx')).toHaveLength(18);
  });

  it('labels the first trial of each block as warm-up, then practice, then test', () => {
    for (const block of [0, 1, 2]) {
      const first = trials(steps).filter((s) => s.blockIndex === block && s.conditionIndex === 0);
      expect(first.map((s) => s.role)).toEqual(['warmup', 'practice', 'test', 'test']);
      const second = trials(steps).filter((s) => s.blockIndex === block && s.conditionIndex === 1);
      expect(second.map((s) => s.role)).toEqual(['practice', 'test', 'test']);
    }
  });

  it('carries the channel of the block and of the next block', () => {
    const breaks = steps.filter((s) => s.kind === 'break');
    expect(breaks.map((b) => (b.kind === 'break' ? b.nextChannel : null))).toEqual([plan.blocks[1].channel, plan.blocks[2].channel]);
    for (const s of steps) {
      if (s.kind === 'block_intro' || s.kind === 'channel_setup') expect(s.channel).toBe(plan.blocks[s.blockIndex].channel);
      if (s.kind === 'trial') expect(s.cell.condition.channel).toBe(plan.blocks[s.blockIndex].channel);
    }
  });
});

describe('buildSteps: other schedules', () => {
  it('asks for TLX once per block with tlx "block", never with "none"', () => {
    const perBlock = buildSteps(planFor({ ...DEFAULT_PROTOCOL, tlx: 'block' }), 1);
    const tlx = perBlock.filter((s) => s.kind === 'tlx');
    expect(tlx.map((s) => (s.kind === 'tlx' ? [s.blockIndex, s.conditionIndex] : null))).toEqual([
      [0, 5],
      [1, 5],
      [2, 5],
    ]);
    expect(buildSteps(planFor({ ...DEFAULT_PROTOCOL, tlx: 'none' }), 1).some((s) => s.kind === 'tlx')).toBe(false);
  });

  it('reduced test protocol: 18 cells with one test trial and a TLX each, no warm-up or practice', () => {
    const config = protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true });
    const steps = buildSteps(planFor(config), config.warmupPerBlock);
    expect(trials(steps)).toHaveLength(18);
    expect(trials(steps).every((s) => s.role === 'test')).toBe(true);
    expect(shape(steps)).toBe(['IS' + 'CtT'.repeat(6), 'IS' + 'CtT'.repeat(6), 'IS' + 'CtT'.repeat(6)].join('B') + 'Z');
  });

  it('a single-channel protocol has one block and no break', () => {
    const config = protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true, channels: ['mouse'] });
    const steps = buildSteps(planFor(config), 0);
    expect(shape(steps)).toBe('IS' + 'CtT'.repeat(6) + 'Z');
  });
});
