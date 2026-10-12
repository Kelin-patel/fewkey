import { useEffect, useState } from 'react';
import { CHANNEL_LABELS } from '../../app/channel.ts';
import type { FlowProgress } from '../runner/flow.ts';
import type { BreakStep } from '../runner/steps.ts';
import { useContinueKey, useIsFullscreen } from './sessionControls.ts';
import type { StepScreenProps } from './studyRun.ts';

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Rest between channel blocks (STUDY_PROTOCOL §4: 3–5 min). The finished block's source has been
 * stopped by the runner, so the camera is off; the next block starts its own.
 */
export function BreakScreen({ run, step, pos, paused, progress }: StepScreenProps<BreakStep> & { progress: FlowProgress }) {
  const { session } = run;
  const fullscreen = useIsFullscreen();
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const onContinue = () => session.continueBreak(pos);
  useContinueKey(onContinue, !paused);

  return (
    <main className="fk-study-card">
      <p className="fk-study-kicker">Break</p>
      <h1>
        Block {step.blockIndex + 1} of {session.info.plan.blocks.length} done
      </h1>
      <p className="fk-study-lead">Take a short rest. The camera is off.</p>
      <p className="fk-study-timer fk-tabular" aria-label="Break time">
        {clock(now - startedAt)}
      </p>
      <p>
        Next block: <strong>{CHANNEL_LABELS[step.nextChannel]}</strong>
      </p>
      <p className="fk-muted fk-tabular">
        Test phrases done: {progress.testDone} of {progress.testTotal}
      </p>
      {!fullscreen && (
        <p className="fk-notice" role="note">
          The study is not in fullscreen. Press <kbd>F</kbd>.
        </p>
      )}
      <button type="button" className="fk-btn fk-btn--primary fk-btn--large" onClick={onContinue}>
        Continue <kbd>Space</kbd>
      </button>
    </main>
  );
}
