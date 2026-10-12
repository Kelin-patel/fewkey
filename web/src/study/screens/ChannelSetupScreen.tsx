/**
 * Channel setup of a block (ARCHITECTURE §5): start the block's pointer source, then for head and
 * gaze calibrate and validate (accept below 1/3 of the smallest control side, up to
 * MAX_VALIDATION_RETRIES recalibrations, then an experimenter override); the mouse only needs a
 * confirmation. Logged through the session: `source_info`, `calibration`, `validation`, and a
 * cancelled calibration as `recalibrate`. The stage logic is runner/channelSetup.ts.
 *
 * While the session is paused (e.g. fullscreen was left, which changes the viewport), the
 * calibration or validation overlay is unmounted, which stops it without a result; it starts over
 * on resume. Otherwise it would keep collecting under the pause menu, and the menu's keys would
 * reach the overlay's own (Enter accepts a validation).
 */
import { useEffect, useMemo, useReducer, useState } from 'react';
import { CHANNEL_LABELS, startChannel, validationAcceptPx } from '../../app/channel.ts';
import { useViewportSize } from '../../app/useViewportSize.ts';
import type { SourceStatus } from '../../core/types.ts';
import { pxToDeg } from '../../core/units.ts';
import { PointerCursor } from '../../dwell/PointerCursor.tsx';
import { isCalibratable } from '../../input/calibratable.ts';
import { CalibrationScreen } from '../../input/calibration/CalibrationScreen.tsx';
import { POINTING_INSTRUCTIONS } from '../../input/calibration/shared.ts';
import { ValidationScreen } from '../../input/calibration/ValidationScreen.tsx';
import { SourcePreview } from '../../input/SourcePreview.tsx';
import { canRetryValidation, channelSetupReducer, initialChannelSetup, MAX_VALIDATION_RETRIES } from '../runner/channelSetup.ts';
import { keyboardRegion } from '../runner/conditionConfig.ts';
import type { ChannelSetupStep } from '../runner/steps.ts';
import { useContinueKey } from './sessionControls.ts';
import { blockSource, type StepScreenProps } from './studyRun.ts';

const RUNNING: ReadonlySet<SourceStatus> = new Set(['ready', 'needs-calibration', 'lost']);

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function ChannelSetupScreen({ run, step, pos, paused }: StepScreenProps<ChannelSetupStep>) {
  const { session, config } = run;
  const display = config.app.display;
  const [source] = useState(() => blockSource(run, step.blockIndex));
  const [state, dispatch] = useReducer(channelSetupReducer, null, () =>
    initialChannelSetup(RUNNING.has(source.status()), isCalibratable(source)),
  );
  const { stage } = state;
  const viewport = useViewportSize();
  const acceptPx = useMemo(
    () => validationAcceptPx({ w: viewport.w, h: keyboardRegion(viewport).h }, config.geometryOptions, display),
    [viewport, config.geometryOptions, display],
  );

  // Start the source (again after a failure). A source that is running already is left alone.
  useEffect(() => {
    if (stage.kind !== 'starting') return;
    const ac = new AbortController();
    startChannel(source, ac.signal).then(
      () => {
        if (ac.signal.aborted) return;
        session.recordSourceInfo(pos, source.info(), source.kind);
        dispatch({ type: 'started', calibratable: isCalibratable(source) });
      },
      (err: unknown) => {
        if (!ac.signal.aborted) dispatch({ type: 'start_failed', error: errorText(err) });
      },
    );
    return () => ac.abort();
  }, [stage.kind, source, session, pos]);

  // The setup is complete: on to the condition (or back to the interrupted step).
  useEffect(() => {
    if (stage.kind === 'done') session.finishChannelSetup(pos);
  }, [stage.kind, session, pos]);

  const continueAction =
    stage.kind === 'confirm' ? () => dispatch({ type: 'confirm' }) : stage.kind === 'calibrate_prompt' ? () => dispatch({ type: 'begin_calibration' }) : null;
  useContinueKey(() => continueAction?.(), continueAction !== null && !paused);

  if ((stage.kind === 'calibrating' || stage.kind === 'validating') && paused) {
    return (
      <main className="fk-study-card">
        <p className="fk-muted">{stage.kind === 'calibrating' ? 'Calibration' : 'Accuracy check'} stopped; it starts over on resume.</p>
      </main>
    );
  }
  if (stage.kind === 'calibrating' && isCalibratable(source)) {
    return (
      <CalibrationScreen
        source={source}
        channel={source.kind}
        onDone={(outcome) => {
          session.recordCalibration(pos, outcome);
          dispatch({ type: 'calibration_done', ok: outcome.ok, reason: outcome.ok ? undefined : String(outcome.summary.reason ?? 'unknown reason') });
        }}
        onCancel={() => {
          session.recordCalibrationCancelled(pos);
          dispatch({ type: 'calibration_cancelled' });
        }}
      />
    );
  }
  if (stage.kind === 'validating') {
    return (
      <ValidationScreen
        source={source}
        channel={source.kind}
        display={display}
        acceptPx={acceptPx}
        showPointer={config.app.cursorVisible[source.kind]}
        onAccept={(report) => {
          session.recordValidation(pos, report, true);
          dispatch({ type: 'validation_accepted' });
        }}
        onRecalibrate={(report) => {
          // At the retry limit the decision on this report is the experimenter's override, logged there.
          if (canRetryValidation(state)) session.recordValidation(pos, report, false);
          dispatch({ type: 'validation_rejected', report });
        }}
      />
    );
  }

  const usesCamera = source.kind !== 'mouse';
  return (
    <main className="fk-study-card">
      <p className="fk-study-kicker">
        Block {step.blockIndex + 1} · {CHANNEL_LABELS[step.channel]}
        {source.kind !== step.channel ? ' (test mode: mouse)' : ''}
      </p>
      {stage.kind === 'starting' && (
        <>
          <h1>Starting {CHANNEL_LABELS[source.kind].toLowerCase()}…</h1>
          {usesCamera && <p className="fk-muted">Opening the camera and loading the tracker. This can take a few seconds.</p>}
        </>
      )}
      {stage.kind === 'start_failed' && (
        <>
          <h1>{CHANNEL_LABELS[source.kind]} could not start</h1>
          <p className="fk-notice fk-notice--error" role="alert">
            {stage.error}
          </p>
          <p className="fk-muted">
            Fix the problem and try again, or press <kbd>Esc</kbd> to skip this block or end the session.
          </p>
          <button type="button" className="fk-btn fk-btn--primary" onClick={() => dispatch({ type: 'retry_start' })}>
            Try again
          </button>
        </>
      )}
      {stage.kind === 'confirm' && (
        <>
          <h1>Pointer check</h1>
          <p className="fk-study-lead">Move the pointer: the yellow ring should follow it. Then continue.</p>
          <button type="button" className="fk-btn fk-btn--primary fk-btn--large" onClick={() => dispatch({ type: 'confirm' })}>
            Continue <kbd>Space</kbd>
          </button>
        </>
      )}
      {stage.kind === 'calibrate_prompt' && (
        <>
          <h1>Calibration</h1>
          <p className="fk-study-lead">{POINTING_INSTRUCTIONS[source.kind]}</p>
          <p className="fk-muted">
            Check that the face is well lit and fully in the picture. After the nine calibration points comes a five-point
            accuracy check.
          </p>
          {stage.note && (
            <p className="fk-notice" role="status">
              {stage.note}
            </p>
          )}
          <button type="button" className="fk-btn fk-btn--primary fk-btn--large" onClick={() => dispatch({ type: 'begin_calibration' })}>
            Start calibration <kbd>Space</kbd>
          </button>
        </>
      )}
      {stage.kind === 'retry_limit' && (
        <>
          <h1>Validation failed again</h1>
          <p>
            The accuracy check failed after {MAX_VALIDATION_RETRIES} recalibrations: mean error {stage.report.meanErrPx.toFixed(0)} px (
            {stage.report.meanErrDeg.toFixed(2)}°), accepted below {acceptPx.toFixed(0)} px ({pxToDeg(acceptPx, display).toFixed(2)}°).
          </p>
          <p className="fk-muted">The protocol says to accept the calibration now and note it. The override is logged.</p>
          <div className="fk-inline">
            <button
              type="button"
              className="fk-btn fk-btn--primary"
              onClick={() => {
                session.recordValidation(pos, stage.report, true, true);
                dispatch({ type: 'override_accept' });
              }}
            >
              Accept and continue
            </button>
            <button
              type="button"
              className="fk-btn"
              onClick={() => {
                session.recordValidation(pos, stage.report, false);
                dispatch({ type: 'override_recalibrate' });
              }}
            >
              Recalibrate once more
            </button>
          </div>
        </>
      )}
      {usesCamera && <SourcePreview source={source} width={360} className="fk-study-preview" />}
      {stage.kind === 'confirm' && <PointerCursor getSample={() => source.latest()} />}
    </main>
  );
}
