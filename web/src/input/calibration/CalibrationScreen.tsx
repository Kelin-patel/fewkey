/**
 * Full-screen calibration for head and gaze (ARCHITECTURE §5).
 *
 *  1. Instructions with a 3 s countdown (Space/Enter starts at once; Esc cancels at any time).
 *  2. Head only: neutral step. A centre dot is shown, then source.recenter() takes the median pose
 *     of its last ~500 ms (retried up to 3× while the face is not found).
 *  3. Nine targets (3×3 at 10/50/90 %) in random order. Each dot shrinks 40 → 8 px during the
 *     settle period, then stays for the collection period: beginPoint() at onset, endPoint() at
 *     the end. A point with fewer than MIN_POINT_SAMPLES valid samples is repeated (≤ 3 attempts).
 *  4. source.finishCalibration() → onDone({ ok, summary }). The procedure (order, attempts,
 *     pre-calibration per-point stats) is added to the summary under `procedure`.
 *
 * The cursor is hidden throughout. The flow is timer-driven and hands-free; the keys are for
 * the experimenter.
 */
import { useEffect, useRef, useState } from 'react';
import type { CalibrationPointResult, ChannelKind, Point } from '../../core/types.ts';
import { canRecenter, type CalibratableSource, type CalibrationOutcome } from '../calibratable.ts';
import { CALIBRATION_TIMING, gridTargets, MIN_POINT_SAMPLES } from '../calibrationMath.ts';
import './calibration.css';
import { POINTING_INSTRUCTIONS, shuffle, sleep } from './shared.ts';
import { TargetDot } from './TargetDot.tsx';

export interface CalibrationScreenProps {
  source: CalibratableSource;
  channel: ChannelKind;
  onDone(result: CalibrationOutcome): void;
  onCancel(): void;
  /** Dot shown before samples count; should equal the source's discard period. Default per channel. */
  settleMs?: number;
  /** Collection period per point. Default per channel. */
  collectMs?: number;
}

const INTRO_SECONDS = 3;
/** recenter() uses the last ~500 ms; leave a little margin after the settle period. */
const NEUTRAL_HOLD_EXTRA_MS = 600;
const MAX_ATTEMPTS = 3;

type Phase =
  | { kind: 'intro'; secondsLeft: number }
  | { kind: 'neutral'; attempt: number; key: number }
  | { kind: 'point'; target: Point; index: number; total: number; attempt: number; key: number }
  | { kind: 'computing' };

export function CalibrationScreen({ source, channel, onDone, onCancel, settleMs, collectMs }: CalibrationScreenProps) {
  const settle = settleMs ?? CALIBRATION_TIMING[channel].settleMs;
  const collect = collectMs ?? CALIBRATION_TIMING[channel].collectMs;
  const [phase, setPhase] = useState<Phase>({ kind: 'intro', secondsLeft: INTRO_SECONDS });

  // Latest callbacks without restarting the procedure when the parent re-renders.
  const onDoneRef = useRef(onDone);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onDoneRef.current = onDone;
    onCancelRef.current = onCancel;
  });
  const skipIntroRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    let active = false; // between beginCalibration() and finishCalibration()
    let key = 0;

    const cancel = () => {
      if (signal.aborted) return;
      ac.abort();
      if (active) source.cancelCalibration();
      active = false;
    };
    cancelRef.current = () => {
      cancel();
      onCancelRef.current();
    };

    async function run(): Promise<void> {
      const vp = { w: window.innerWidth, h: window.innerHeight };

      let introSkipped = false;
      const skipped = new Promise<void>((resolve) => {
        skipIntroRef.current = () => {
          introSkipped = true;
          resolve();
        };
      });
      for (let s = INTRO_SECONDS; s > 0 && !introSkipped; s--) {
        setPhase({ kind: 'intro', secondsLeft: s });
        await Promise.race([sleep(1000, signal), skipped]);
      }
      if (signal.aborted) return;

      source.beginCalibration();
      active = true;

      let neutral: { ok: boolean; attempts: number } | null = null;
      if (channel === 'head' && canRecenter(source)) {
        let ok = false;
        let attempt = 0;
        while (!ok && attempt < MAX_ATTEMPTS) {
          attempt++;
          setPhase({ kind: 'neutral', attempt, key: ++key });
          await sleep(settle + NEUTRAL_HOLD_EXTRA_MS, signal);
          ok = source.recenter();
        }
        neutral = { ok, attempts: attempt };
      }

      const order = shuffle(gridTargets(vp.w, vp.h));
      const pointResults: (CalibrationPointResult & { attempt: number })[] = [];
      for (let i = 0; i < order.length; i++) {
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          setPhase({ kind: 'point', target: order[i], index: i, total: order.length, attempt, key: ++key });
          source.beginPoint(order[i]);
          await sleep(settle + collect, signal);
          const r = source.endPoint();
          pointResults.push({ ...r, attempt });
          if (r.n >= MIN_POINT_SAMPLES) break;
        }
      }

      setPhase({ kind: 'computing' });
      active = false; // the windows now belong to finishCalibration()
      const out = await source.finishCalibration();
      if (signal.aborted) return;
      onDoneRef.current({
        ok: out.ok,
        summary: {
          ...out.summary,
          procedure: { channel, settleMs: settle, collectMs: collect, viewport: vp, neutral, order, pointResults },
        },
      });
    }

    run().catch((err: unknown) => {
      if (signal.aborted) return;
      cancel();
      onDoneRef.current({ ok: false, summary: { reason: err instanceof Error ? err.message : String(err) } });
    });
    return cancel;
  }, [source, channel, settle, collect]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelRef.current();
      else if (e.key === ' ' || e.key === 'Enter') skipIntroRef.current();
      else return;
      // Keep these keys from the study runner's hotkeys and from the composer.
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  const instructions = POINTING_INSTRUCTIONS[channel];
  return (
    <div className="fk-cal-overlay" role="dialog" aria-modal="true" aria-label="Calibration">
      {phase.kind === 'intro' && (
        <div className="fk-cal-message">
          <h2 className="fk-cal-title">Calibration</h2>
          <p className="fk-cal-text">{instructions}</p>
          <p className="fk-cal-progress">
            Starting in {phase.secondsLeft}… (Space: start now · Esc: cancel)
          </p>
        </div>
      )}
      {phase.kind === 'neutral' && (
        <>
          <div className="fk-cal-message">
            <p className="fk-cal-text">Face the screen, relax, and look at the centre dot.</p>
            {phase.attempt > 1 && <p className="fk-cal-hint">Face not found. Please face the camera.</p>}
          </div>
          <TargetDot key={phase.key} at={{ x: window.innerWidth / 2, y: window.innerHeight / 2 }} shrinkMs={settle} />
        </>
      )}
      {phase.kind === 'point' && (
        <>
          <div className="fk-cal-message">
            <p className="fk-cal-progress">
              Point {phase.index + 1} of {phase.total}
            </p>
            {phase.attempt > 1 && <p className="fk-cal-hint">Once more. Hold steady on the dot.</p>}
          </div>
          <TargetDot key={phase.key} at={phase.target} shrinkMs={settle} />
        </>
      )}
      {phase.kind === 'computing' && (
        <div className="fk-cal-message">
          <p className="fk-cal-text">Computing calibration…</p>
        </div>
      )}
    </div>
  );
}
