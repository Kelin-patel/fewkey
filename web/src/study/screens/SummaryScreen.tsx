/**
 * End of the session: per-condition results of the test phrases, the state of the uploads (with a
 * retry), and "Export JSON" of the whole session log as a fallback. `session_end` and the session
 * upload happened when the summary was entered (StudySession).
 *
 * The participant may still be at the screen, and session 2 follows within days, so the decoders
 * are shown by their blind labels until the experimenter reveals which is which.
 */
import { useMemo, useState } from 'react';
import { CHANNEL_LABELS } from '../../app/channel.ts';
import { DECODER_LABELS } from '../../app/free/freeTyping.ts';
import { downloadJson } from '../download.ts';
import type { StudySnapshot } from '../runner/session.ts';
import type { StudyRun } from './studyRun.ts';

const fixed = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '–');

export interface SummaryScreenProps {
  run: StudyRun;
  snapshot: StudySnapshot;
  /** Leave the summary (back to setup). */
  onFinish(): void;
}

export function SummaryScreen({ run, snapshot, onFinish }: SummaryScreenProps) {
  const { session } = run;
  const rows = useMemo(() => session.summaryRows(), [session]);
  const [retrying, setRetrying] = useState(false);
  const [revealDecoders, setRevealDecoders] = useState(false);
  const { progress, pendingUploads, uploadsInFlight, endedEarly } = snapshot;
  const { participantId, session: sessionNumber, sessionId } = session.info;

  const retry = () => {
    setRetrying(true);
    void session.retryUploads().finally(() => setRetrying(false));
  };

  return (
    <main className="fk-page fk-summary">
      <p className="fk-study-kicker">
        {participantId} · session {sessionNumber} · <span className="fk-mono">{sessionId}</span>
      </p>
      <h1>{endedEarly ? 'Session ended early' : 'Session complete'}</h1>
      <p className="fk-tabular">
        {progress.trialsDone - progress.skipped} of {progress.totalTrials} phrases typed · {progress.testDone} of{' '}
        {progress.testTotal} test phrases · {progress.skipped} skipped · {progress.aborted} interrupted by recalibration
      </p>

      <section className="fk-section" aria-labelledby="summary-uploads">
        <h2 id="summary-uploads">Logs</h2>
        {pendingUploads > 0 ? (
          <p className="fk-notice fk-notice--error" role="status">
            {pendingUploads} {pendingUploads === 1 ? 'upload has' : 'uploads have'} not reached the log server yet; they are
            retried automatically. Keep this page open, or export the log below.
          </p>
        ) : uploadsInFlight > 0 ? (
          <p className="fk-muted" role="status">
            Saving the logs on the server…
          </p>
        ) : (
          <p className="fk-ok" role="status">
            All trial and session logs are saved on the server.
          </p>
        )}
        <div className="fk-inline">
          <button type="button" className="fk-btn" disabled={pendingUploads === 0 || retrying} onClick={retry}>
            {retrying ? 'Retrying…' : 'Retry uploads'}
          </button>
          <button type="button" className="fk-btn" onClick={() => downloadJson(`${sessionId}.json`, session.sessionPayload())}>
            Export JSON
          </button>
        </div>
      </section>

      <section className="fk-section" aria-labelledby="summary-results">
        <div className="fk-section__head">
          <h2 id="summary-results">Test phrases by condition</h2>
          <button type="button" className="fk-btn fk-btn--small" aria-pressed={revealDecoders} onClick={() => setRevealDecoders((r) => !r)}>
            {revealDecoders ? 'Hide decoder names' : 'Show decoder names'}
          </button>
        </div>
        <table className="fk-table">
          <thead>
            <tr>
              <th>Block</th>
              <th>Channel</th>
              <th className="fk-tabular">Keys</th>
              <th>Decoder</th>
              <th className="fk-tabular">Phrases</th>
              <th className="fk-tabular">WPM</th>
              <th className="fk-tabular">WER %</th>
              <th className="fk-tabular">Key errors %</th>
              <th className="fk-tabular">Fallbacks</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.blockIndex}:${r.conditionIndex}`}>
                <td className="fk-tabular">{r.blockIndex + 1}</td>
                <td>{CHANNEL_LABELS[r.condition.channel]}</td>
                <td className="fk-tabular">{r.condition.keys}</td>
                <td>
                  {r.decoderLabel}
                  {revealDecoders && <span className="fk-muted"> ({DECODER_LABELS[r.condition.decoder]})</span>}
                </td>
                <td className="fk-tabular">
                  {r.n} / {r.planned}
                </td>
                <td className="fk-tabular">{fixed(r.meanWpm, 1)}</td>
                <td className="fk-tabular">{fixed(r.meanWer, 1)}</td>
                <td className="fk-tabular">{fixed(r.meanKeyErrorRate * 100, 1)}</td>
                <td className="fk-tabular">{r.fallbacks}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <button type="button" className="fk-btn fk-btn--primary" onClick={onFinish}>
        Finish
      </button>
    </main>
  );
}
