/**
 * The experimenter's pause menu (Esc): resume, recalibrate, skip the trial, skip the rest of the
 * block, or end the session (the last two with a confirmation). Shown over the current screen,
 * which is frozen meanwhile. It handles Esc itself in the capture phase (resume, or back out of a
 * confirmation), so the hotkey of the session does not reopen it; auto-repeats of a held Esc are
 * swallowed without acting.
 */
import { useEffect, useRef, useState } from 'react';
import type { PauseReason, StudySession, StudySnapshot } from '../runner/session.ts';
import type { StepKind } from '../runner/steps.ts';

const REASONS: Record<PauseReason, string> = {
  experimenter: 'Paused by the experimenter.',
  fullscreen_exit: 'Fullscreen was left. Press F to return to fullscreen, then resume.',
  tracking_lost: 'Tracking was lost for more than 2 seconds.',
  source_error: 'The pointer source stopped working. Recalibrate to restart it.',
  navigation: 'Leaving the study page was blocked. End the session first to leave it.',
};

/** What a confirmation card is about. */
type Confirm = 'end' | 'skip_block';

const STEP_NAMES: Record<StepKind, string> = {
  block_intro: 'block intro',
  channel_setup: 'channel setup',
  condition_intro: 'condition intro',
  trial: 'phrase',
  tlx: 'workload questions',
  break: 'break',
  summary: 'summary',
};

export interface PauseMenuProps {
  session: StudySession;
  snapshot: StudySnapshot;
}

export function PauseMenu({ session, snapshot }: PauseMenuProps) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const { step, paused, pauseDetail, progress, canRecalibrate, canSkipBlock, trialStarted } = snapshot;
  const resumeRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    (confirm ? confirmRef : resumeRef).current?.focus();
  }, [confirm]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // A held Esc (Chrome leaves a keyboard-locked fullscreen that way) auto-repeats: the press
      // that opened this menu must not also resume it.
      if (e.repeat) return;
      if (confirm) setConfirm(null);
      else session.resume();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [session, confirm]);

  const remaining = progress.totalTrials - progress.trialsDone;
  const where =
    step.kind === 'trial'
      ? `Phrase ${step.ordinal + 1} of ${progress.totalTrials}${step.role === 'test' ? '' : ' (practice)'}, ${trialStarted ? 'while typing' : 'at the Start target'}`
      : step.kind === 'summary'
        ? ''
        : `Block ${step.blockIndex + 1}, ${STEP_NAMES[step.kind]}`;

  return (
    <div className="fk-pause" role="dialog" aria-modal="true" aria-labelledby="fk-pause-title">
      <div className="fk-pause__card">
        <h2 id="fk-pause-title">{confirm === 'end' ? 'End the session?' : confirm === 'skip_block' ? 'Skip the rest of this block?' : 'Paused'}</h2>
        {confirm === 'end' && (
          <>
            <p>
              The remaining {remaining} {remaining === 1 ? 'phrase is' : 'phrases are'} not run. The log so far is saved and
              uploaded.
            </p>
            <div className="fk-pause__actions">
              <button ref={confirmRef} type="button" className="fk-btn fk-btn--danger" onClick={() => session.endSession()}>
                End session
              </button>
              <button type="button" className="fk-btn" onClick={() => setConfirm(null)}>
                Back <kbd>Esc</kbd>
              </button>
            </div>
          </>
        )}
        {confirm === 'skip_block' && step.kind !== 'summary' && (
          <>
            <p>
              The {progress.blockTrialsLeft} remaining {progress.blockTrialsLeft === 1 ? 'phrase' : 'phrases'} of block{' '}
              {step.blockIndex + 1} are skipped, and the
              session continues with the next block (or the summary). Use this when the channel cannot be used, e.g. the
              camera is blocked.
            </p>
            <div className="fk-pause__actions">
              <button ref={confirmRef} type="button" className="fk-btn fk-btn--danger" onClick={() => session.skipBlock()}>
                Skip block
              </button>
              <button type="button" className="fk-btn" onClick={() => setConfirm(null)}>
                Back <kbd>Esc</kbd>
              </button>
            </div>
          </>
        )}
        {confirm === null && (
          <>
            {paused && <p>{REASONS[paused]}</p>}
            {pauseDetail && <p className="fk-muted">{pauseDetail}</p>}
            {where && <p className="fk-muted">{where}</p>}
            <div className="fk-pause__actions">
              <button ref={resumeRef} type="button" className="fk-btn fk-btn--primary" onClick={() => session.resume()}>
                Resume <kbd>Esc</kbd>
              </button>
              <button type="button" className="fk-btn" disabled={!canRecalibrate} onClick={() => session.recalibrate()}>
                Recalibrate
              </button>
              {step.kind === 'trial' && (
                <button type="button" className="fk-btn" onClick={() => session.skipTrial()}>
                  Skip phrase
                </button>
              )}
              {canSkipBlock && (
                <button type="button" className="fk-btn" onClick={() => setConfirm('skip_block')}>
                  Skip block…
                </button>
              )}
              <button type="button" className="fk-btn fk-btn--danger" onClick={() => setConfirm('end')}>
                End session…
              </button>
            </div>
            <p className="fk-muted fk-pause__hint">
              Recalibrating during a phrase stops it; the same phrase is typed again afterwards. <kbd>F</kbd> toggles
              fullscreen.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
