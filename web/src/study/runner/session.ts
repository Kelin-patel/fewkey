/**
 * One running study session: the step flow (flow.ts) plus everything it logs and uploads
 * (ARCHITECTURE §10 event catalogue). The screens call one method per thing that happens and
 * never log session-level events themselves, so the order of the log is fixed here and tested.
 * DOM-free.
 *
 * Calls from screens carry the FlowPosition they were rendered for; a call from a screen that is
 * no longer current (a late callback, a double click) is ignored and returns false/null.
 *
 * Events, in the order this class writes them:
 *  - `session_start` (start), then `block_start` whenever a block intro is entered;
 *  - channel setup: `source_info`, `calibration`, `validation` (one per decision on a report),
 *    `recalibrate {reason: 'calibration_cancelled'}` when a calibration is cancelled;
 *  - `condition_start` when the participant leaves the condition intro;
 *  - per trial: `drift`, then `trial_start` (the trial window starts there), the surface's events,
 *    then `trial_end {trial, metrics}` and a trial upload;
 *  - `tlx`;
 *  - control: `pause`, `resume`, `recalibrate`, `skip_trial` (a skip after the Start gate also
 *    closes the trial with `trial_end` and uploads it, so it is on the server, marked skipped),
 *    `skip_block` (the rest of a block, e.g. when its channel cannot start);
 *  - `session_end {summary}` when the summary is reached, then the session upload.
 * A pause ends with exactly one of resume, recalibrate, skip_trial, skip_block or session_end.
 */
import { Emitter } from '../../core/emitter.ts';
import type {
  ChannelKind,
  DisplayGeometry,
  DwellConfig,
  SessionLogPayload,
  SessionPlan,
  TlxRatings,
  TrialLogPayload,
  TrialMetrics,
  ValidationReport,
} from '../../core/types.ts';
import { getLayout } from '../../keyboard/layouts.ts';
import type { SessionLogger } from '../logger.ts';
import { isValidTlx, rtlx } from '../tlx.ts';
import { analyzeTrial } from '../trialAnalysis.ts';
import { StudyFlow, type FlowPosition, type FlowProgress } from './flow.ts';
import { buildSteps, type Step, type StepKind, type TrialStep } from './steps.ts';
import { conditionSummaries, type ConditionSummary } from './summary.ts';

/** What identifies and configures the session (`session_start`, SessionLogPayload). */
export interface StudySessionInfo {
  sessionId: string;
  participantId: string;
  participantNumber: number;
  session: number;
  appVersion: string;
  display: DisplayGeometry;
  /** `session_start.settings`; includes `testMode` (setup.ts `studySettings`). */
  settings: Record<string, unknown>;
  plan: SessionPlan;
  /** The protocol's warm-up phrases per block (labels warm-up trials). */
  warmupPerBlock: number;
  /** Marks trial uploads too, so the analysis excludes them even without the session log. */
  testMode: boolean;
}

/** Facts about the browser recorded in `session_start`. */
export interface SessionEnvironment {
  /** Wall-clock start, ISO 8601. */
  wall: string;
  userAgent: string;
  viewport: { w: number; h: number };
}

export type PauseReason = 'experimenter' | 'fullscreen_exit' | 'tracking_lost' | 'source_error' | 'navigation';

/** The `condition_start` details that depend on the screen (keyboard geometry) and the dwell set-up. */
export interface ConditionDetails {
  layout: { id: string; groups: string[] };
  /** The engine configuration, including the hysteresis in px. */
  dwell: DwellConfig;
  /** geometryLogSummary(computeKeyboardGeometry(...)). */
  geometry: Record<string, number | null>;
}

/** The drift measured on the Start target (app/startGate.ts DriftMeasurement). */
export interface DriftFields {
  dx: number;
  dy: number;
  distDeg: number;
  applied: boolean;
}

export interface StudySnapshot {
  position: FlowPosition;
  step: Step;
  /** Why the session is paused, or null. */
  paused: PauseReason | null;
  /** Detail of an automatic pause (e.g. the source's status message). */
  pauseDetail: string | null;
  /** The current trial has passed its Start gate (`trial_start` is logged). */
  trialStarted: boolean;
  progress: FlowProgress;
  canRecalibrate: boolean;
  /** The current step belongs to a block whose rest can be skipped (`skipBlock`). */
  canSkipBlock: boolean;
  /** Uploads waiting for a retry after a failure. */
  pendingUploads: number;
  /** Uploads being sent right now. */
  uploadsInFlight: number;
  endedEarly: boolean;
}

export interface StudySessionOptions {
  /** Clock for the session duration; the logger has its own. Default performance.now. */
  now?: () => number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export class StudySession {
  readonly info: StudySessionInfo;
  readonly logger: SessionLogger;
  readonly flow: StudyFlow;

  private readonly now: () => number;
  private readonly changes = new Emitter<StudySnapshot>();
  private snap: StudySnapshot;
  private started = false;
  private startedAt = 0;
  private pausedReason: PauseReason | null = null;
  private pauseDetail: string | null = null;
  private trialStarted = false;
  /** Starts of each trial index (a recalibration re-runs a trial: attempt 2, 3, …). */
  private readonly attempts = new Map<number, number>();
  private inflight = 0;

  constructor(info: StudySessionInfo, logger: SessionLogger, opts: StudySessionOptions = {}) {
    if (logger.sessionId !== info.sessionId) throw new Error('StudySession: the logger belongs to another session');
    this.info = info;
    this.logger = logger;
    this.now = opts.now ?? (() => performance.now());
    this.flow = new StudyFlow(buildSteps(info.plan, info.warmupPerBlock));
    // The logger lives as long as this session (queued uploads keep retrying), so no unsubscribe.
    logger.onPendingChange(() => this.changed());
    this.snap = this.makeSnapshot();
  }

  /** Log `session_start` and enter the first block. Call once. */
  start(env: SessionEnvironment): void {
    if (this.started) throw new Error('StudySession: already started');
    this.started = true;
    this.startedAt = this.now();
    const { sessionId, participantId, participantNumber, session, appVersion, display, settings, plan } = this.info;
    this.logger.log('session_start', {
      sessionId,
      participantId,
      participantNumber,
      session,
      wall: env.wall,
      appVersion,
      userAgent: env.userAgent,
      viewport: env.viewport,
      display,
      settings,
      plan,
    });
    this.entered();
  }

  // -------------------------------------------------------------------------
  // State for the screens

  /** The current state; the same object until something changes (useSyncExternalStore). */
  snapshot(): StudySnapshot {
    return this.snap;
  }

  subscribe(cb: (s: StudySnapshot) => void): () => void {
    return this.changes.on(cb);
  }

  /** Per-condition results of the test trials so far (summary screen). */
  summaryRows(): ConditionSummary[] {
    return conditionSummaries(this.info.plan, this.logger.events());
  }

  /** The whole session log, as uploaded at the end and offered by "Export JSON". */
  sessionPayload(): SessionLogPayload {
    const { sessionId, participantId, participantNumber, session, appVersion, display, settings, plan } = this.info;
    return { sessionId, participantId, participantNumber, session, appVersion, display, settings, plan, events: this.logger.events() };
  }

  /** Retry every queued upload now; resolves with the number still pending. */
  retryUploads(): Promise<number> {
    const p = this.logger.flush();
    this.track(p);
    return p;
  }

  // -------------------------------------------------------------------------
  // Block intro, channel setup, condition intro

  continueIntro(pos: FlowPosition): boolean {
    if (!this.at(pos, 'block_intro')) return false;
    this.advance();
    return true;
  }

  /** The block's pointer source has started (`sourceKind` differs from the channel in test mode). */
  recordSourceInfo(pos: FlowPosition, info: Record<string, unknown>, sourceKind: ChannelKind): boolean {
    const step = this.at(pos, 'channel_setup');
    if (!step) return false;
    this.logger.log('source_info', { channel: step.channel, info, sourceKind });
    return true;
  }

  recordCalibration(pos: FlowPosition, outcome: { ok: boolean; summary: Record<string, unknown> }): boolean {
    const step = this.at(pos, 'channel_setup');
    if (!step) return false;
    this.logger.log('calibration', { channel: step.channel, ok: outcome.ok, summary: outcome.summary });
    return true;
  }

  /**
   * The experimenter decided on a validation report: accepted, or rejected for a recalibration.
   * `override` marks an acceptance after the retry limit.
   */
  recordValidation(pos: FlowPosition, report: ValidationReport, accepted: boolean, override = false): boolean {
    const step = this.at(pos, 'channel_setup');
    if (!step) return false;
    this.logger.log('validation', { channel: step.channel, report, accepted, ...(override ? { override } : {}) });
    return true;
  }

  /**
   * A calibration was cancelled. A gaze `adapt()` may still have completed (ARCHITECTURE §12), so
   * the calibration state is unknown and the channel setup must calibrate again: logged as a
   * recalibration.
   */
  recordCalibrationCancelled(pos: FlowPosition): boolean {
    if (!this.at(pos, 'channel_setup')) return false;
    this.logger.log('recalibrate', { reason: 'calibration_cancelled', ...this.where() });
    return true;
  }

  finishChannelSetup(pos: FlowPosition): boolean {
    if (!this.at(pos, 'channel_setup')) return false;
    this.advance();
    return true;
  }

  /** The participant leaves the condition intro: log `condition_start` and go to its first trial. */
  startCondition(pos: FlowPosition, details: ConditionDetails): boolean {
    const step = this.at(pos, 'condition_intro');
    if (!step) return false;
    this.logger.log('condition_start', {
      blockIndex: step.blockIndex,
      conditionIndex: step.conditionIndex,
      condition: step.cell.condition,
      decoderLabel: step.cell.decoderLabel,
      layout: details.layout,
      dwell: details.dwell,
      geometry: details.geometry,
    });
    this.advance();
    return true;
  }

  // -------------------------------------------------------------------------
  // Trials

  /**
   * The Start target was selected: log `drift`, open the trial window and log `trial_start`
   * (ARCHITECTURE §10: drift comes before trial_start).
   */
  beginTrial(pos: FlowPosition, drift: DriftFields): boolean {
    const step = this.at(pos, 'trial');
    if (!step || this.trialStarted) return false;
    const attempt = (this.attempts.get(step.trial.index) ?? 0) + 1;
    this.attempts.set(step.trial.index, attempt);
    this.logger.log('drift', { dx: drift.dx, dy: drift.dy, distDeg: drift.distDeg, applied: drift.applied });
    this.logger.markTrialStart();
    this.logger.log('trial_start', {
      trial: step.trial,
      blockIndex: step.blockIndex,
      conditionIndex: step.conditionIndex,
      condition: step.cell.condition,
      attempt,
    });
    this.trialStarted = true;
    this.changed();
    return true;
  }

  /** Done: measure the trial, log `trial_end`, upload it and go on. Returns the metrics. */
  finishTrial(pos: FlowPosition): TrialMetrics | null {
    const step = this.at(pos, 'trial');
    if (!step || !this.trialStarted) return null;
    const metrics = this.closeTrial(step);
    this.flow.recordTrial('completed');
    this.advance();
    return metrics;
  }

  submitTlx(pos: FlowPosition, ratings: TlxRatings): boolean {
    const step = this.at(pos, 'tlx');
    if (!step) return false;
    if (!isValidTlx(ratings)) throw new Error('StudySession: TLX ratings must be multiples of 5 in 0–100');
    this.logger.log('tlx', {
      blockIndex: step.blockIndex,
      conditionIndex: step.conditionIndex,
      condition: step.cell.condition,
      ratings: { ...ratings },
      rtlx: rtlx(ratings),
    });
    this.advance();
    return true;
  }

  continueBreak(pos: FlowPosition): boolean {
    if (!this.at(pos, 'break')) return false;
    this.advance();
    return true;
  }

  // -------------------------------------------------------------------------
  // Experimenter control (pause menu, automatic pauses)

  /** Pause (no-op when already paused or finished). */
  pause(reason: PauseReason, detail?: string): boolean {
    if (this.pausedReason !== null || this.flow.finished || !this.started) return false;
    this.pausedReason = reason;
    this.pauseDetail = detail ?? null;
    this.logger.log('pause', { reason, ...(detail ? { detail } : {}), ...this.where() });
    this.changed();
    return true;
  }

  resume(): boolean {
    if (this.pausedReason === null) return false;
    this.logger.log('resume', this.where());
    this.clearPause();
    this.changed();
    return true;
  }

  /**
   * Abort what is running and go to the block's channel setup; afterwards the interrupted step
   * (the same trial spec, for a trial) is shown again. The aborted attempt gets no `trial_end`.
   */
  recalibrate(): boolean {
    if (!this.flow.canRecalibrate()) return false;
    this.logger.log('recalibrate', { reason: 'experimenter', ...this.where() });
    this.clearPause();
    if (this.trialStarted) this.flow.recordAbort();
    this.trialStarted = false;
    this.flow.recalibrate();
    this.entered();
    return true;
  }

  /** Skip the current trial. After the Start gate, the partial trial is closed and uploaded too. */
  skipTrial(): boolean {
    const step = this.flow.step;
    if (step.kind !== 'trial') return false;
    this.logger.log('skip_trial', { reason: 'experimenter', ...this.where() });
    if (this.trialStarted) this.closeTrial(step);
    this.flow.recordTrial('skipped');
    this.clearPause();
    this.advance();
    return true;
  }

  /**
   * Skip the rest of the current block (after the experimenter confirmed), e.g. when its channel
   * cannot start (camera blocked, no internet for gaze) or tracking is hopeless: the current trial
   * is skipped as by `skipTrial` (`skip_trial`, and `trial_end` plus the upload past its Start gate),
   * every trial of the block without an outcome is recorded as skipped, `skip_block {reason,
   * channel, skippedTrials, step, blockIndex, …}` is logged, and the next block (or the summary)
   * follows.
   */
  skipBlock(): boolean {
    const step = this.flow.step;
    if (!this.started || step.kind === 'break' || step.kind === 'summary') return false;
    const where = this.where();
    if (step.kind === 'trial') {
      this.logger.log('skip_trial', { reason: 'skip_block', ...where });
      if (this.trialStarted) this.closeTrial(step);
    }
    const skippedTrials = this.flow.skipBlock() ?? 0;
    this.logger.log('skip_block', { reason: 'experimenter', channel: this.info.plan.blocks[step.blockIndex].channel, skippedTrials, ...where });
    this.clearPause();
    this.trialStarted = false;
    this.entered();
    return true;
  }

  /** End the session now (after the experimenter confirmed): straight to the summary. */
  endSession(): boolean {
    if (this.flow.finished || !this.started) return false;
    this.clearPause();
    this.trialStarted = false;
    this.flow.end();
    this.entered();
    return true;
  }

  // -------------------------------------------------------------------------

  /** The current step when it is `kind` and `pos` is current, else null. */
  private at<K extends StepKind>(pos: FlowPosition, kind: K): Extract<Step, { kind: K }> | null {
    const step = this.flow.step;
    if (!this.started || !this.flow.isCurrent(pos) || step.kind !== kind) return null;
    return step as Extract<Step, { kind: K }>;
  }

  /** Where the session is, for control events. */
  private where(): Record<string, unknown> {
    const step = this.flow.step;
    const out: Record<string, unknown> = { step: step.kind };
    if (step.kind === 'summary') return out;
    out.blockIndex = step.blockIndex;
    if (step.kind === 'condition_intro' || step.kind === 'trial' || step.kind === 'tlx') out.conditionIndex = step.conditionIndex;
    if (step.kind === 'trial') {
      out.trialIndex = step.trial.index;
      out.phase = this.trialStarted ? 'typing' : 'gate';
    }
    return out;
  }

  /** Measure the running trial, log `trial_end` and upload the trial. */
  private closeTrial(step: TrialStep): TrialMetrics {
    const layout = getLayout(step.cell.condition.layoutId);
    const metrics = analyzeTrial(this.logger.trialEvents(), step.trial.phrase, layout);
    this.logger.log('trial_end', { trial: step.trial, metrics });
    const payload: TrialLogPayload & { testMode?: true } = {
      sessionId: this.info.sessionId,
      participantId: this.info.participantId,
      session: this.info.session,
      blockIndex: step.blockIndex,
      conditionIndex: step.conditionIndex,
      condition: step.cell.condition,
      decoderLabel: step.cell.decoderLabel,
      trial: step.trial,
      events: this.logger.trialEvents(),
      metrics,
      ...(this.info.testMode ? { testMode: true as const } : {}),
    };
    this.track(this.logger.uploadTrial(payload));
    return metrics;
  }

  private advance(): void {
    this.trialStarted = false;
    this.flow.next();
    this.entered();
  }

  /** Effects of entering the current step. */
  private entered(): void {
    const step = this.flow.step;
    if (step.kind === 'block_intro') {
      this.logger.log('block_start', { blockIndex: step.blockIndex, channel: step.channel });
    } else if (step.kind === 'summary') {
      this.finish();
    }
    this.changed();
  }

  private finish(): void {
    const p = this.flow.progress();
    this.logger.log('session_end', {
      summary: {
        endedEarly: this.flow.ended,
        trials: { planned: p.totalTrials, completed: p.trialsDone - p.skipped, skipped: p.skipped, aborted: p.aborted },
        testTrials: { planned: p.testTotal, completed: p.testDone },
        durationMin: round1((this.now() - this.startedAt) / 60_000),
      },
    });
    this.track(this.logger.uploadSession(this.sessionPayload()));
  }

  private clearPause(): void {
    this.pausedReason = null;
    this.pauseDetail = null;
  }

  private track(upload: Promise<unknown>): void {
    this.inflight++;
    this.changed();
    const settle = () => {
      this.inflight--;
      this.changed();
    };
    upload.then(settle, settle);
  }

  private changed(): void {
    this.snap = this.makeSnapshot();
    this.changes.emit(this.snap);
  }

  private makeSnapshot(): StudySnapshot {
    return {
      position: this.flow.position,
      step: this.flow.step,
      paused: this.pausedReason,
      pauseDetail: this.pauseDetail,
      trialStarted: this.trialStarted,
      progress: this.flow.progress(),
      canRecalibrate: this.flow.canRecalibrate(),
      canSkipBlock: this.started && this.flow.canSkipBlock(),
      pendingUploads: this.logger.pendingUploads(),
      uploadsInFlight: this.inflight,
      endedEarly: this.flow.ended,
    };
  }
}
