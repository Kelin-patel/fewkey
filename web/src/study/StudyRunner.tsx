/**
 * The study runner (#/study, ARCHITECTURE §10 "Screens"): the setup screen, then one session from
 * the first block intro to the summary (screens/SessionView.tsx). The session logic itself is the
 * DOM-free StudySession (runner/session.ts).
 */
import { useEffect, useState } from 'react';
import { SessionView } from './screens/SessionView.tsx';
import { SetupScreen } from './screens/SetupScreen.tsx';
import type { StudyRun } from './screens/studyRun.ts';
import './screens/study.css';

export function StudyRunner() {
  const [run, setRun] = useState<StudyRun | null>(null);
  // The session and the setup after it start at the top. (Block body: scrollTo may return a Promise.)
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [run]);
  if (!run) return <SetupScreen onStart={setRun} />;
  return (
    <SessionView
      key={run.session.info.sessionId}
      run={run}
      onFinish={() => {
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
        // Queued uploads keep retrying in the logger after the view is gone.
        setRun(null);
      }}
    />
  );
}
