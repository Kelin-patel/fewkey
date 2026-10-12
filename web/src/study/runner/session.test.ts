import { describe, expect, it } from 'vitest';
import type { LogEvent, TlxRatings, TrialLogPayload, ValidationReport } from '../../core/types.ts';
import { DEFAULT_DWELL_CONFIG } from '../../dwell/DwellEngine.ts';
import { getLayout } from '../../keyboard/layouts.ts';
import { SessionLogger, type LogUploadBody, type Uploader } from '../logger.ts';
import { DEFAULT_PROTOCOL, generateSessionPlan, type ProtocolConfig } from '../protocol.ts';
import { StudySession, type ConditionDetails, type DriftFields } from './session.ts';
import { NO_TEST_OPTIONS, protocolFor } from './setup.ts';

const PHRASES = Array.from({ length: 478 }, (_, i) => `phrase number ${i}`);
const RATINGS: TlxRatings = { mental: 50, physical: 20, temporal: 35, performance: 10, effort: 40, frustration: 5 };
const DRIFT: DriftFields = { dx: 1.5, dy: -2, distDeg: 0.07, applied: false };
const DETAILS: ConditionDetails = {
  layout: { id: 'acd-5', groups: getLayout('acd-5').groups },
  dwell: { ...DEFAULT_DWELL_CONFIG, hysteresisPx: 26 },
  geometry: { letterW: 300, letterH: 400, controlW: 450, controlH: 250, minLetterSidePx: 300, minLetterSideDeg: 7.1 },
};

class FakeUploader implements Uploader {
  readonly bodies: LogUploadBody[] = [];
  failing = false;
  async upload(body: LogUploadBody): Promise<void> {
    if (this.failing) throw new Error('server down');
    this.bodies.push(body);
  }
}

function setup(config: ProtocolConfig = DEFAULT_PROTOCOL, testMode = false) {
  let clock = 1000;
  const now = () => clock;
  const uploader = new FakeUploader();
  const plan = generateSessionPlan('P3', 3, 1, PHRASES, config);
  const logger = new SessionLogger({ sessionId: 'P3-S1-test', participantId: 'P3', session: 1, uploader, now, retryBaseMs: 1e9 });
  const session = new StudySession(
    {
      sessionId: 'P3-S1-test',
      participantId: 'P3',
      participantNumber: 3,
      session: 1,
      appVersion: '0.1.0',
      display: { pxPerCm: 40, viewingDistanceCm: 60 },
      settings: { testMode: testMode ? { autopilot: true } : false },
      plan,
      warmupPerBlock: config.warmupPerBlock,
      testMode,
    },
    logger,
    { now },
  );
  session.start({ wall: '2026-10-06T10:00:00.000Z', userAgent: 'vitest', viewport: { w: 1920, h: 1080 } });
  const tick = (ms: number) => {
    clock += ms;
  };
  return { session, logger, uploader, plan, tick };
}

type Harness = ReturnType<typeof setup>;

/** What the typing surface logs for an error-free phrase: two dwell selections and Done. */
function typePhrase(h: Harness, phrase: string): void {
  h.logger.log('dwell', { ev: 'select', id: 'letter-0', role: 'letter', index: 0, repeat: false });
  h.tick(2000);
  h.logger.log('dwell', { ev: 'select', id: 'ctl-done', role: 'done', repeat: false });
  h.logger.log('done', { text: phrase });
}

/** Do what the current screen does when it is completed normally; false at the summary. */
function completeStep(h: Harness): boolean {
  const { session } = h;
  const { step, position } = session.snapshot();
  h.tick(100);
  switch (step.kind) {
    case 'block_intro':
      return session.continueIntro(position);
    case 'channel_setup':
      session.recordSourceInfo(position, { kind: 'mouse' }, 'mouse');
      return session.finishChannelSetup(position);
    case 'condition_intro':
      return session.startCondition(position, DETAILS);
    case 'trial':
      session.beginTrial(position, DRIFT);
      typePhrase(h, step.trial.phrase);
      return session.finishTrial(position) !== null;
    case 'tlx':
      return session.submitTlx(position, RATINGS);
    case 'break':
      return session.continueBreak(position);
    case 'summary':
      return false;
  }
}

function runToEnd(h: Harness): void {
  for (let i = 0; i < 1000 && completeStep(h); i++);
}

function advanceUntil(h: Harness, pred: (h: Harness) => boolean): void {
  for (let i = 0; i < 1000 && !pred(h); i++) completeStep(h);
  if (!pred(h)) throw new Error('state not reached');
}

const types = (events: readonly LogEvent[]) => events.map((e) => e.type);
const count = (events: readonly LogEvent[], type: string) => events.filter((e) => e.type === type).length;
const trialUploads = (u: FakeUploader) =>
  u.bodies.filter((b): b is Extract<LogUploadBody, { kind: 'trial' }> => b.kind === 'trial').map((b) => b.payload);

describe('StudySession: a full default session (57 trials)', () => {
  const h = setup();
  runToEnd(h);
  const events = h.logger.events();

  it('ends at the summary with every structural event logged once per unit', () => {
    expect(h.session.snapshot().step.kind).toBe('summary');
    expect(count(events, 'session_start')).toBe(1);
    expect(count(events, 'block_start')).toBe(3);
    expect(count(events, 'source_info')).toBe(3);
    expect(count(events, 'condition_start')).toBe(18);
    expect(count(events, 'drift')).toBe(57);
    expect(count(events, 'trial_start')).toBe(57);
    expect(count(events, 'trial_end')).toBe(57);
    expect(count(events, 'tlx')).toBe(18);
    expect(count(events, 'session_end')).toBe(1);
    expect(events[0].type).toBe('session_start');
    expect(events.at(-1)?.type).toBe('session_end');
  });

  it('logs session_start with every field of the §10 schema', () => {
    expect(Object.keys(events[0]).sort()).toEqual(
      [
        't',
        'type',
        'sessionId',
        'participantId',
        'participantNumber',
        'session',
        'wall',
        'appVersion',
        'userAgent',
        'viewport',
        'display',
        'settings',
        'plan',
      ].sort(),
    );
    expect(events[0]).toMatchObject({ sessionId: 'P3-S1-test', participantNumber: 3, viewport: { w: 1920, h: 1080 } });
  });

  it('logs drift right before each trial_start, and closes every trial with its own trial_end', () => {
    events.forEach((e, i) => {
      if (e.type === 'trial_start') expect(events[i - 1].type).toBe('drift');
    });
    const starts = events.filter((e) => e.type === 'trial_start').map((e) => (e.trial as { index: number }).index);
    const ends = events.filter((e) => e.type === 'trial_end').map((e) => (e.trial as { index: number }).index);
    expect(starts).toEqual([...Array(57).keys()]);
    expect(ends).toEqual(starts);
  });

  it('logs block_start, then the block’s trials; condition_start before each condition’s trials; TLX after them', () => {
    const seq = types(events).filter((t) => ['block_start', 'condition_start', 'trial_start', 'tlx'].includes(t));
    const block = ['block_start', 'condition_start', ...Array(4).fill('trial_start'), 'tlx', ...Array(5).fill(['condition_start', 'trial_start', 'trial_start', 'trial_start', 'tlx']).flat()];
    expect(seq).toEqual([...block, ...block, ...block]);
    const tlx = events.filter((e) => e.type === 'tlx');
    expect(tlx[0]).toMatchObject({ blockIndex: 0, conditionIndex: 0, ratings: RATINGS, rtlx: 160 / 6 });
  });

  it('uploads each trial once (its own window, with metrics) and the session at the end', () => {
    const trials = trialUploads(h.uploader);
    expect(trials).toHaveLength(57);
    for (const t of trials) {
      expect(t.events[0].type).toBe('trial_start');
      expect(t.events.at(-1)?.type).toBe('trial_end');
      expect(t.metrics.transcribed).toBe(t.trial.phrase);
      expect(t.metrics.wer).toBe(0);
      expect('testMode' in t).toBe(false);
    }
    const sessions = h.uploader.bodies.filter((b) => b.kind === 'session');
    expect(sessions).toHaveLength(1);
    expect(sessions[0].payload).toMatchObject({ sessionId: 'P3-S1-test', participantNumber: 3, plan: h.plan });
    expect((sessions[0].payload as { events: LogEvent[] }).events).toHaveLength(events.length);
  });

  it('summarises the session in session_end', () => {
    expect(events.at(-1)).toMatchObject({
      summary: {
        endedEarly: false,
        trials: { planned: 57, completed: 57, skipped: 0, aborted: 0 },
        testTrials: { planned: 36, completed: 36 },
      },
    });
    expect(h.session.snapshot().progress).toMatchObject({ testDone: 36, trialsDone: 57 });
    const rows = h.session.summaryRows();
    expect(rows).toHaveLength(18);
    expect(rows.every((r) => r.n === 2 && r.meanWer === 0)).toBe(true);
  });
});

describe('StudySession: experimenter control', () => {
  /** Into the typing phase of a test trial in the second block's third condition. */
  function intoTrial(h: Harness) {
    advanceUntil(h, ({ session }) => {
      const s = session.snapshot().step;
      return s.kind === 'trial' && s.blockIndex === 1 && s.conditionIndex === 2 && s.role === 'test';
    });
    const { step, position } = h.session.snapshot();
    if (step.kind !== 'trial') throw new Error('not a trial');
    h.session.beginTrial(position, DRIFT);
    h.logger.log('key', { group: 1, wordIndex: 0, keyIndex: 0 });
    return step;
  }

  it('recalibrate aborts the trial, goes to channel setup and re-runs the same trial spec', () => {
    const h = setup();
    const trial = intoTrial(h);
    const before = h.logger.events().length;

    expect(h.session.recalibrate()).toBe(true);
    const recal = h.logger.events()[before];
    expect(recal).toMatchObject({
      type: 'recalibrate',
      reason: 'experimenter',
      step: 'trial',
      blockIndex: 1,
      conditionIndex: 2,
      trialIndex: trial.trial.index,
      phase: 'typing',
    });
    expect(h.session.snapshot().step).toMatchObject({ kind: 'channel_setup', blockIndex: 1 });

    const setupPos = h.session.snapshot().position;
    const report = { channel: 'head', meanErrPx: 30 } as unknown as ValidationReport;
    h.session.recordCalibration(setupPos, { ok: true, summary: { rms: 12 } });
    h.session.recordValidation(setupPos, report, true);
    h.session.finishChannelSetup(setupPos);

    const rerun = h.session.snapshot();
    expect(rerun.step).toBe(trial);
    expect(rerun.trialStarted).toBe(false);
    h.session.beginTrial(rerun.position, DRIFT);
    typePhrase(h, trial.trial.phrase);
    h.session.finishTrial(rerun.position);

    const events = h.logger.events().slice(before);
    expect(types(events)).toEqual(['recalibrate', 'calibration', 'validation', 'drift', 'trial_start', 'dwell', 'dwell', 'done', 'trial_end']);
    expect(events[4]).toMatchObject({ trial: trial.trial, attempt: 2 });
    // One upload for the trial: the re-run, whose window starts at its own trial_start.
    const uploads = trialUploads(h.uploader).filter((p) => p.trial.index === trial.trial.index);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].events.map((e) => e.type)).toEqual(['trial_start', 'dwell', 'dwell', 'done', 'trial_end']);
    expect(h.session.snapshot().progress.aborted).toBe(1);
  });

  it('a recalibration at the Start gate is not counted as an aborted trial', () => {
    const h = setup();
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'trial');
    h.session.recalibrate();
    expect(h.logger.events().at(-1)).toMatchObject({ type: 'recalibrate', phase: 'gate', trialIndex: 0 });
    expect(h.session.snapshot().progress.aborted).toBe(0);
  });

  it('skip at the Start gate logs skip_trial only; skip while typing also closes and uploads the trial', () => {
    const h = setup();
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'trial');
    const first = h.session.snapshot().step;
    expect(h.session.skipTrial()).toBe(true);
    expect(h.logger.events().at(-1)).toMatchObject({ type: 'skip_trial', phase: 'gate', trialIndex: 0, reason: 'experimenter' });
    expect(trialUploads(h.uploader)).toHaveLength(0);
    expect(h.session.snapshot().step).not.toBe(first);

    const pos = h.session.snapshot().position;
    h.session.beginTrial(pos, DRIFT);
    h.logger.log('key', { group: 0, wordIndex: 0, keyIndex: 0 });
    h.session.skipTrial();
    const tail = types(h.logger.events().slice(-3));
    expect(tail).toEqual(['key', 'skip_trial', 'trial_end']);
    const uploaded = trialUploads(h.uploader);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].events.map((e) => e.type)).toContain('skip_trial');
    expect(h.session.snapshot().progress).toMatchObject({ skipped: 2, trialsDone: 2 });
    expect(h.session.skipTrial()).toBe(true); // the next trial, at its gate
  });

  it('skipped test trials are left out of the summary table', () => {
    const h = setup(protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true }));
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'trial');
    h.session.beginTrial(h.session.snapshot().position, DRIFT);
    h.session.skipTrial();
    runToEnd(h);
    const rows = h.session.summaryRows();
    expect(rows[0]).toMatchObject({ planned: 1, n: 0 });
    expect(Number.isNaN(rows[0].meanWpm)).toBe(true);
    expect(rows.slice(1).every((r) => r.n === 1)).toBe(true);
  });

  it('pause and resume are logged once each and reflected in the snapshot', () => {
    const h = setup();
    intoTrial(h);
    expect(h.session.pause('tracking_lost', 'Face not detected')).toBe(true);
    expect(h.session.pause('experimenter')).toBe(false); // already paused
    expect(h.session.snapshot()).toMatchObject({ paused: 'tracking_lost', pauseDetail: 'Face not detected' });
    expect(h.logger.events().at(-1)).toMatchObject({ type: 'pause', reason: 'tracking_lost', detail: 'Face not detected', phase: 'typing' });
    expect(h.session.resume()).toBe(true);
    expect(h.session.resume()).toBe(false);
    expect(types(h.logger.events().slice(-2))).toEqual(['pause', 'resume']);
    expect(h.session.snapshot().paused).toBeNull();
  });

  it('a pause ends with the action chosen in the pause menu (no extra resume)', () => {
    const h = setup();
    intoTrial(h);
    h.session.pause('experimenter');
    h.session.skipTrial();
    expect(types(h.logger.events().slice(-3))).toEqual(['pause', 'skip_trial', 'trial_end']);
    expect(h.session.snapshot().paused).toBeNull();
  });

  it('end session goes to the summary, logs session_end (ended early) and uploads the session', () => {
    const h = setup();
    intoTrial(h);
    h.session.pause('experimenter');
    expect(h.session.endSession()).toBe(true);
    const end = h.logger.events().at(-1);
    expect(end).toMatchObject({ type: 'session_end', summary: { endedEarly: true } });
    expect(types(h.logger.events().slice(-2))).toEqual(['pause', 'session_end']); // no trial_end for the open trial
    expect(h.session.snapshot()).toMatchObject({ step: { kind: 'summary' }, paused: null, endedEarly: true });
    expect(h.uploader.bodies.filter((b) => b.kind === 'session')).toHaveLength(1);
    expect(h.session.endSession()).toBe(false);
    expect(h.session.pause('experimenter')).toBe(false);
  });

  it('skip block at a channel setup that cannot start: skip_block, then the next block', () => {
    const h = setup();
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'channel_setup');
    expect(h.session.snapshot()).toMatchObject({ canSkipBlock: true, progress: { blockTrialsLeft: 19 } });
    h.session.pause('experimenter');
    const before = h.logger.events().length;
    expect(h.session.skipBlock()).toBe(true);
    const events = h.logger.events().slice(before);
    expect(types(events)).toEqual(['skip_block', 'block_start']);
    expect(events[0]).toMatchObject({ reason: 'experimenter', channel: h.plan.blocks[0].channel, skippedTrials: 19, step: 'channel_setup', blockIndex: 0 });
    expect(events[1]).toMatchObject({ blockIndex: 1, channel: h.plan.blocks[1].channel });
    expect(h.session.snapshot()).toMatchObject({ paused: null, step: { kind: 'block_intro', blockIndex: 1 } });

    runToEnd(h);
    expect(h.logger.events().at(-1)).toMatchObject({
      type: 'session_end',
      summary: { endedEarly: false, trials: { planned: 57, completed: 38, skipped: 19 }, testTrials: { planned: 36, completed: 24 } },
    });
    expect(h.session.summaryRows().filter((r) => r.n === 0)).toHaveLength(6);
  });

  it('skip block while typing closes the trial as skipped first; from the last block the summary follows', () => {
    const h = setup(protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true }));
    advanceUntil(h, ({ session }) => {
      const s = session.snapshot().step;
      return s.kind === 'trial' && s.blockIndex === 2 && s.conditionIndex === 1;
    });
    const { step, position } = h.session.snapshot();
    if (step.kind !== 'trial') throw new Error('not a trial');
    h.session.beginTrial(position, DRIFT);
    h.logger.log('key', { group: 0, wordIndex: 0, keyIndex: 0 });
    const before = h.logger.events().length;
    expect(h.session.skipBlock()).toBe(true);

    const events = h.logger.events().slice(before);
    expect(types(events)).toEqual(['skip_trial', 'trial_end', 'skip_block', 'session_end']);
    expect(events[0]).toMatchObject({ reason: 'skip_block', trialIndex: step.trial.index, phase: 'typing' });
    expect(events[2]).toMatchObject({ skippedTrials: 5, step: 'trial', blockIndex: 2, trialIndex: step.trial.index });
    const upload = trialUploads(h.uploader).find((p) => p.trial.index === step.trial.index);
    expect(upload?.events.map((e) => e.type)).toEqual(['trial_start', 'key', 'skip_trial', 'trial_end']);
    expect(h.session.snapshot()).toMatchObject({ step: { kind: 'summary' }, canSkipBlock: false });
    expect(h.session.skipBlock()).toBe(false);
  });

  it('ignores calls from screens that are no longer current', () => {
    const h = setup();
    const intro = h.session.snapshot().position;
    expect(h.session.continueIntro(intro)).toBe(true);
    expect(h.session.continueIntro(intro)).toBe(false); // a double click
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'trial');
    const pos = h.session.snapshot().position;
    expect(h.session.finishTrial(pos)).toBeNull(); // Done before the Start gate cannot happen
    expect(h.session.beginTrial(pos, DRIFT)).toBe(true);
    expect(h.session.beginTrial(pos, DRIFT)).toBe(false);
    typePhrase(h, 'x');
    expect(h.session.finishTrial(pos)).not.toBeNull();
    expect(h.session.finishTrial(pos)).toBeNull(); // a late second onDone
    expect(h.session.startCondition(pos, DETAILS)).toBe(false);
  });

  it('logs a cancelled calibration as a recalibration of the channel setup', () => {
    const h = setup();
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'channel_setup');
    h.session.recordCalibrationCancelled(h.session.snapshot().position);
    expect(h.logger.events().at(-1)).toMatchObject({ type: 'recalibrate', reason: 'calibration_cancelled', step: 'channel_setup' });
    expect(h.session.snapshot().step.kind).toBe('channel_setup');
  });

  it('rejects TLX ratings that are not multiples of 5', () => {
    const h = setup();
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'tlx');
    expect(() => h.session.submitTlx(h.session.snapshot().position, { ...RATINGS, mental: 52 })).toThrow(/multiples of 5/);
  });
});

describe('StudySession: test mode and uploads', () => {
  it('a reduced test-mode session has 18 trials, each upload marked as test mode', () => {
    const h = setup(protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true, mouseForAllChannels: true }), true);
    runToEnd(h);
    const trials = trialUploads(h.uploader) as (TrialLogPayload & { testMode?: boolean })[];
    expect(trials).toHaveLength(18);
    expect(trials.every((t) => t.testMode === true && !t.trial.practice)).toBe(true);
    expect(count(h.logger.events(), 'tlx')).toBe(18);
  });

  it('counts uploads in flight and queued ones, and retries on request', async () => {
    const h = setup(protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true }));
    h.uploader.failing = true;
    const seen: number[] = [];
    h.session.subscribe((s) => seen.push(s.uploadsInFlight));
    advanceUntil(h, ({ session }) => session.snapshot().step.kind === 'tlx');
    expect(h.session.snapshot().uploadsInFlight).toBe(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.session.snapshot()).toMatchObject({ uploadsInFlight: 0, pendingUploads: 1 });
    expect(Math.max(...seen)).toBe(1);

    h.uploader.failing = false;
    await expect(h.session.retryUploads()).resolves.toBe(0);
    expect(h.session.snapshot().pendingUploads).toBe(0);
    expect(trialUploads(h.uploader)).toHaveLength(1);
  });
});
