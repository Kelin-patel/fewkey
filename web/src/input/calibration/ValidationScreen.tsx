/**
 * Full-screen validation, shared by head and gaze (ARCHITECTURE §5).
 *
 * Five targets: the centre first, then (±25 %, ±25 %) in random order. For each, samples from the
 * first 700 ms are discarded and valid SMOOTHED samples (what dwell selection sees) are collected
 * for 1000 ms. Accuracy = offset of the mean from the target, precision = RMS spread; both are in
 * px and degrees (ValidationReport).
 *
 * The result card recommends Accept when meanErrPx < acceptPx and every point got at least
 * MIN_POINT_SAMPLES valid samples, otherwise Recalibrate. Both buttons stay available so the
 * experimenter can override; the retry limit belongs to the study runner. Keys: Enter = Accept,
 * R = Recalibrate.
 *
 * Feedback matches typing: the pointer is drawn while targets are shown when `showPointer` is set
 * (head, whose cursor is visible while typing), so accuracy measures how well the user can hold
 * the cursor on a target. Without it (gaze, no cursor while typing) the check is open loop and
 * measures the raw tracker offset. The mouse always keeps its system cursor.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChannelKind, DisplayGeometry, Point, PointerSource, ValidationReport } from '../../core/types.ts';
import { pxToDeg } from '../../core/units.ts';
import { PointerCursor } from '../../dwell/PointerCursor.tsx';
import {
  buildValidationReport,
  MIN_POINT_SAMPLES,
  SampleWindow,
  VALIDATION_TIMING,
  validationTargets,
  type Viewport,
} from '../calibrationMath.ts';
import './calibration.css';
import { POINTING_INSTRUCTIONS, shuffle, sleep } from './shared.ts';
import { TargetDot } from './TargetDot.tsx';

export interface ValidationScreenProps {
  source: PointerSource;
  channel: ChannelKind;
  display: DisplayGeometry;
  /** Recommend Accept when the mean error is below this (px), e.g. 1/3 of the smallest control side. */
  acceptPx: number;
  onAccept(report: ValidationReport): void;
  onRecalibrate(report: ValidationReport): void;
  /** Default 700 ms. */
  settleMs?: number;
  /** Default 1000 ms. */
  collectMs?: number;
  /**
   * Draw the pointer while targets are shown (closed loop). Pass the channel's typing-time cursor
   * visibility (settings.cursorVisible). Default: true for head, false for gaze. Ignored for the
   * mouse, which always shows its system cursor.
   */
  showPointer?: boolean;
}

const INTRO_MS = 2000;

type Phase =
  | { kind: 'intro' }
  | { kind: 'point'; target: Point; index: number; total: number }
  | { kind: 'result'; report: ValidationReport; passed: boolean; sparsePoints: number; viewport: Viewport };

const fmt = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '–');

export function ValidationScreen({
  source,
  channel,
  display,
  acceptPx,
  onAccept,
  onRecalibrate,
  settleMs = VALIDATION_TIMING.settleMs,
  collectMs = VALIDATION_TIMING.collectMs,
  showPointer = channel === 'head',
}: ValidationScreenProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'intro' });
  const drawPointer = channel !== 'mouse' && showPointer;
  const cursorShown = channel === 'mouse' || showPointer;
  const onAcceptRef = useRef(onAccept);
  const onRecalibrateRef = useRef(onRecalibrate);
  useEffect(() => {
    onAcceptRef.current = onAccept;
    onRecalibrateRef.current = onRecalibrate;
  });

  // The run restarts only when a value it uses changes, not when the parent passes an equal
  // display object (e.g. written inline) on a re-render.
  const { pxPerCm, viewingDistanceCm } = display;
  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    const geometry: DisplayGeometry = { pxPerCm, viewingDistanceCm };

    async function run(): Promise<void> {
      setPhase({ kind: 'intro' });
      await sleep(INTRO_MS, signal);
      const vp = { w: window.innerWidth, h: window.innerHeight };
      const [centre, ...others] = validationTargets(vp.w, vp.h);
      const order = [centre, ...shuffle(others)];
      const points = [];
      for (let i = 0; i < order.length; i++) {
        setPhase({ kind: 'point', target: order[i], index: i, total: order.length });
        const win = new SampleWindow(order[i], performance.now(), settleMs);
        const unsubscribe = source.subscribe((s) => {
          if (s.valid) win.add(s, s.t);
        });
        try {
          await sleep(settleMs + collectMs, signal);
        } finally {
          unsubscribe();
        }
        points.push(win.result());
      }
      const report: ValidationReport = { ...buildValidationReport(points, channel, geometry), cursorShown };
      const sparsePoints = report.points.filter((p) => p.n < MIN_POINT_SAMPLES).length;
      const passed = sparsePoints === 0 && report.meanErrPx < acceptPx;
      setPhase({ kind: 'result', report, passed, sparsePoints, viewport: vp });
    }

    run().catch((err: unknown) => {
      if (!signal.aborted) console.error('[ValidationScreen]', err);
    });
    return () => ac.abort();
  }, [source, channel, pxPerCm, viewingDistanceCm, acceptPx, settleMs, collectMs, cursorShown]);

  // Exactly one decision per result card (a key press and a click must not both fire).
  const report = phase.kind === 'result' ? phase.report : null;
  const decidedFor = useRef<ValidationReport | null>(null);
  const decide = useCallback(
    (accept: boolean) => {
      if (!report || decidedFor.current === report) return;
      decidedFor.current = report;
      if (accept) onAcceptRef.current(report);
      else onRecalibrateRef.current(report);
    },
    [report],
  );

  useEffect(() => {
    if (!report) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') decide(true);
      else if (e.key === 'r' || e.key === 'R') decide(false);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [report, decide]);

  if (phase.kind !== 'result') {
    // The mouse *is* its own pointer, so its system cursor stays visible; head draws its pointer
    // when showPointer is set; gaze is measured open loop (see the header comment).
    const overlayClass = channel === 'mouse' ? 'fk-cal-overlay fk-cal-show-cursor' : 'fk-cal-overlay';
    return (
      <div className={overlayClass} role="dialog" aria-modal="true" aria-label="Validation">
        {phase.kind === 'intro' ? (
          <div className="fk-cal-message">
            <h2 className="fk-cal-title">Accuracy check</h2>
            <p className="fk-cal-text">{POINTING_INSTRUCTIONS[channel]}</p>
          </div>
        ) : (
          <>
            <div className="fk-cal-message">
              <p className="fk-cal-progress">
                Check {phase.index + 1} of {phase.total}
              </p>
            </div>
            <TargetDot key={phase.index} at={phase.target} shrinkMs={settleMs} />
          </>
        )}
        {drawPointer && <PointerCursor getSample={() => source.latest()} />}
      </div>
    );
  }

  const { passed, sparsePoints, viewport } = phase;
  const r = phase.report;
  return (
    <div className="fk-cal-overlay fk-cal-show-cursor" role="dialog" aria-modal="true" aria-label="Validation result">
      <div className="fk-cal-card">
        <h2 className={passed ? 'fk-cal-pass' : 'fk-cal-fail'}>{passed ? 'Validation passed' : 'Validation failed'}</h2>
        <table className="fk-cal-table">
          <tbody>
            <tr>
              <th>Accuracy (mean offset)</th>
              <td>
                {fmt(r.meanErrPx, 0)} px · {fmt(r.meanErrDeg, 2)}°
              </td>
            </tr>
            <tr>
              <th>Median offset</th>
              <td>{fmt(r.medianErrPx, 0)} px</td>
            </tr>
            <tr>
              <th>Precision (RMS spread)</th>
              <td>
                {fmt(r.meanSdPx, 0)} px · {fmt(r.meanSdDeg, 2)}°
              </td>
            </tr>
            <tr>
              <th>Accept below</th>
              <td>
                {fmt(acceptPx, 0)} px · {fmt(pxToDeg(acceptPx, display), 2)}°
              </td>
            </tr>
          </tbody>
        </table>
        {sparsePoints > 0 && (
          <p className="fk-cal-hint">
            {sparsePoints} of {r.points.length} points had fewer than {MIN_POINT_SAMPLES} valid samples (tracking lost).
          </p>
        )}
        <ValidationMap report={r} viewport={viewport} acceptPx={acceptPx} />
        <div className="fk-cal-actions">
          <button
            type="button"
            className={passed ? 'fk-cal-btn' : 'fk-cal-btn fk-cal-btn-primary'}
            onClick={() => decide(false)}
          >
            Recalibrate<kbd>R</kbd>
          </button>
          <button
            type="button"
            className={passed ? 'fk-cal-btn fk-cal-btn-primary' : 'fk-cal-btn'}
            onClick={() => decide(true)}
          >
            {passed ? 'Accept' : 'Accept anyway'}
            <kbd>Enter</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Miniature of the screen. Each target is drawn with its acceptance radius; a line runs from
 * the target to the mean of its samples, with a circle showing the RMS spread.
 */
function ValidationMap({ report, viewport, acceptPx }: { report: ValidationReport; viewport: Viewport; acceptPx: number }) {
  const s = Math.max(viewport.w, viewport.h) / 300; // stroke scale: ~1 px in the 300-px-wide drawing
  return (
    <svg className="fk-cal-map" viewBox={`0 0 ${viewport.w} ${viewport.h}`} role="img" aria-label="Validation offsets">
      {report.points.map((p, i) => (
        <g key={i}>
          <circle cx={p.target.x} cy={p.target.y} r={acceptPx} fill="none" stroke="#5f6368" strokeWidth={s} />
          <circle cx={p.target.x} cy={p.target.y} r={3 * s} fill="#e8eaed" />
          {p.n > 0 ? (
            <>
              <line x1={p.target.x} y1={p.target.y} x2={p.mean.x} y2={p.mean.y} stroke="#fbbc04" strokeWidth={1.5 * s} />
              <circle cx={p.mean.x} cy={p.mean.y} r={Math.max(p.sdPx, 2 * s)} fill="rgb(251 188 4 / 0.25)" stroke="#fbbc04" strokeWidth={s} />
            </>
          ) : (
            <text x={p.target.x + 6 * s} y={p.target.y - 6 * s} fill="#ea4335" fontSize={14 * s}>
              no data
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}
