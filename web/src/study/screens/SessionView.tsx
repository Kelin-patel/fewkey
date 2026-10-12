/**
 * A running session: the screen of the current step, the pause menu and the upload badge, plus
 * the session-wide effects:
 *  - experimenter hotkeys (Esc pause menu, F fullscreen; in fullscreen Esc is kept for the page
 *    with the Keyboard Lock API where available) and automatic pauses: fullscreen left (any
 *    step), the source lost or failed for more than 2 s (trials, unless the autopilot types);
 *  - resource lifetimes: the block's source is stopped and the decoder dropped at a break, at a
 *    block intro (after a skipped block), at the summary and on unmount (SessionResources.release
 *    is idempotent and StrictMode-safe);
 *  - a "leave page?" prompt, and a guard against leaving the study route, while the session runs.
 * Every screen is keyed by its flow position, so it remounts on each showing (a re-run trial gets
 * a fresh typing surface).
 */
import { Fragment, useCallback, useEffect, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { StudySession } from '../runner/session.ts';
import { BlockIntroScreen } from './BlockIntroScreen.tsx';
import { BreakScreen } from './BreakScreen.tsx';
import { ChannelSetupScreen } from './ChannelSetupScreen.tsx';
import { ConditionIntroScreen } from './ConditionIntroScreen.tsx';
import { PauseMenu } from './PauseMenu.tsx';
import { useEscapeKeyLock, useFullscreenAutoPause, useLeaveGuard, useSourceAutoPause, useStudyHotkeys } from './sessionControls.ts';
import { blockSource, type StudyRun } from './studyRun.ts';
import { SummaryScreen } from './SummaryScreen.tsx';
import { TlxScreen } from './TlxScreen.tsx';
import { TrialScreen } from './TrialScreen.tsx';
import { UploadBadge } from './UploadBadge.tsx';

function useSnapshot(session: StudySession) {
  const subscribe = useCallback((onChange: () => void) => session.subscribe(onChange), [session]);
  return useSyncExternalStore(subscribe, () => session.snapshot());
}

export function SessionView({ run, onFinish }: { run: StudyRun; onFinish(): void }) {
  const { session, resources } = run;
  const snapshot = useSnapshot(session);
  const { step, position: pos, paused } = snapshot;
  const isPaused = paused !== null;
  const inTrial = step.kind === 'trial' && !isPaused;
  const finished = step.kind === 'summary';

  useStudyHotkeys(session);
  useEscapeKeyLock(!finished);
  useFullscreenAutoPause(session, !finished && !isPaused);
  useLeaveGuard(session, !finished);
  const trialSource = step.kind === 'trial' ? blockSource(run, step.blockIndex) : null;
  useSourceAutoPause(session, trialSource, inTrial && !run.config.testOptions.autopilot);

  useEffect(() => {
    if (step.kind === 'break' || step.kind === 'block_intro' || step.kind === 'summary') resources.release();
  }, [resources, step.kind]);
  useEffect(() => () => resources.release(), [resources]);

  useEffect(() => {
    if (finished) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [finished]);

  const common = { run, pos, paused: isPaused };
  let screen: ReactNode;
  switch (step.kind) {
    case 'block_intro':
      screen = <BlockIntroScreen {...common} step={step} />;
      break;
    case 'channel_setup':
      screen = <ChannelSetupScreen {...common} step={step} />;
      break;
    case 'condition_intro':
      screen = <ConditionIntroScreen {...common} step={step} />;
      break;
    case 'trial':
      screen = <TrialScreen {...common} step={step} progress={snapshot.progress} />;
      break;
    case 'tlx':
      screen = <TlxScreen {...common} step={step} />;
      break;
    case 'break':
      screen = <BreakScreen {...common} step={step} progress={snapshot.progress} />;
      break;
    case 'summary':
      screen = <SummaryScreen run={run} snapshot={snapshot} onFinish={onFinish} />;
      break;
  }

  return (
    <div className="fk-study" data-step={step.kind}>
      <Fragment key={`${pos.index}:${pos.visit}`}>{screen}</Fragment>
      {isPaused && <PauseMenu session={session} snapshot={snapshot} />}
      <UploadBadge pending={snapshot.pendingUploads} />
    </div>
  );
}
