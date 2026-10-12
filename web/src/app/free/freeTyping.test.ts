import { describe, expect, it } from 'vitest';
import type { TrialMetrics } from '../../core/types.ts';
import { DEFAULT_SETTINGS } from '../../core/settings.ts';
import { DEFAULT_CHOICES, canSpeak, describeMetrics, runConfig, speak } from './freeTyping.ts';

const metrics = (over: Partial<TrialMetrics> = {}): TrialMetrics => ({
  presented: 'hello world',
  transcribed: 'hello world',
  durationS: 8.44,
  chars: 11,
  wpm: 12.345,
  msdErrorRate: 0,
  wer: 0,
  selections: 23,
  letterSelections: 10,
  accepts: 2,
  nexts: 1,
  deletes: 0,
  noops: 0,
  kspc: 1.918,
  keyErrors: 0,
  keyErrorRate: 0,
  abortedDwells: 0,
  wordsCommitted: 2,
  wordsCorrect: 2,
  top1Rate: 0.5,
  meanRankCorrect: 0.5,
  decodeLatencyP50: 1,
  decodeLatencyP95: 2,
  fallbacks: 0,
  trackingLostMs: 0,
  ...over,
});

describe('describeMetrics', () => {
  it('summarises speed, selections and corrections', () => {
    expect(describeMetrics(metrics(), false)).toBe('12.3 wpm · 8.4 s · 23 selections (KSPC 1.92) · 1 Next · 0 Deletes');
  });

  it('adds the error rate against a phrase and LLM fallbacks', () => {
    const s = describeMetrics(metrics({ msdErrorRate: 9.09, fallbacks: 1 }), true);
    expect(s).toContain('9.1% errors');
    expect(s).toContain('1 LLM fallback');
  });

  it('shows a dash for undefined values', () => {
    expect(describeMetrics(metrics({ kspc: Number.NaN }), false)).toContain('KSPC –');
  });
});

describe('speech', () => {
  it('is a no-op where speech synthesis is unavailable (Node)', () => {
    expect(canSpeak()).toBe(false);
    expect(() => speak('hello')).not.toThrow();
  });
});

describe('runConfig', () => {
  it('takes the dwell time of the chosen channel from the settings', () => {
    const settings = { ...DEFAULT_SETTINGS, dwellMsByChannel: { mouse: 600, head: 900, gaze: 1200 } };
    expect(runConfig({ ...DEFAULT_CHOICES, channel: 'head' }, settings).dwellMs).toBe(900);
  });

  it('never validates the mouse', () => {
    expect(runConfig({ ...DEFAULT_CHOICES, channel: 'mouse', validate: true }, DEFAULT_SETTINGS).validate).toBe(false);
    expect(runConfig({ ...DEFAULT_CHOICES, channel: 'gaze', validate: true }, DEFAULT_SETTINGS).validate).toBe(true);
  });

  it('passes a normalised autopilot phrase only while the autopilot is on', () => {
    const choices = { ...DEFAULT_CHOICES, autopilotPhrase: '  Hello   World ' };
    expect(runConfig(choices, DEFAULT_SETTINGS).autopilotPhrase).toBeNull();
    const on = { ...DEFAULT_SETTINGS, test: { autopilot: true } };
    expect(runConfig(choices, on).autopilotPhrase).toBe('hello world');
    expect(runConfig({ ...choices, autopilotPhrase: '  ' }, on).autopilotPhrase).toBeNull();
  });
});
