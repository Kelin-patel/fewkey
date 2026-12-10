/**
 * Channel check (#/check): start one pointer source, watch the camera preview and the cursor
 * over a target grid, calibrate, run the accuracy check, re-centre head pointing. Nothing is
 * logged unless the experimenter presses "Send diagnostics", which uploads a text-only snapshot
 * (source info, last calibration summary, last accuracy check) to /api/logs as participant DIAG.
 * The source is stopped on Stop, on a channel change and when leaving the screen.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import {
  UI_CHANNELS,
  type ChannelKind,
  type PointerSource,
  type SourceStatus,
  type ValidationReport,
} from '../../core/types.ts';
import { pxToDeg } from '../../core/units.ts';
import { canRecenter, isCalibratable, type CalibrationOutcome } from '../../input/calibratable.ts';
import { CalibrationScreen } from '../../input/calibration/CalibrationScreen.tsx';
import { ValidationScreen } from '../../input/calibration/ValidationScreen.tsx';
import { createSource, type AnySource } from '../../input/createSource.ts';
import { SourcePreview } from '../../input/SourcePreview.tsx';
import { CHANNEL_LABELS, geometryOptionsFrom, startChannel, validationAcceptPx } from '../channel.ts';
import { Page } from '../components/Page.tsx';
import { Segmented } from '../components/Segmented.tsx';
import { useSettings } from '../useSettings.ts';
import { useViewportSize } from '../useViewportSize.ts';
import { CursorSandbox } from './CursorSandbox.tsx';

type Mode = 'idle' | 'calibrating' | 'validating';

const STATUS_TEXT: Record<SourceStatus, string> = {
  idle: 'Stopped',
  starting: 'Starting…',
  'needs-calibration': 'Running, not calibrated',
  ready: 'Running',
  lost: 'Tracking lost',
  error: 'Error',
};

const fmt = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '–');

/**
 * The source's status and its reason. useSyncExternalStore re-reads the status after subscribing,
 * so a change that happens before the subscription (the mouse starts synchronously) is not lost.
 */
function useSourceStatus(source: PointerSource | null): { status: SourceStatus; detail?: string } {
  const subscribe = useCallback((onChange: () => void) => (source ? source.onStatus(onChange) : () => undefined), [source]);
  // A string snapshot keeps its identity while nothing changes.
  const snapshot = useSyncExternalStore(subscribe, () =>
    source ? `${source.status()}|${source.statusMessage?.() ?? ''}` : 'idle|',
  );
  const sep = snapshot.indexOf('|');
  return { status: snapshot.slice(0, sep) as SourceStatus, detail: snapshot.slice(sep + 1) || undefined };
}

export function ChannelCheckScreen() {
  const settings = useSettings();
  const viewport = useViewportSize();
  const [kind, setKind] = useState<ChannelKind>('head');
  const [source, setSource] = useState<AnySource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('idle');
  const [calibration, setCalibration] = useState<CalibrationOutcome | null>(null);
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [, refreshDiagnostics] = useReducer((n: number) => n + 1, 0);
  const [sendNote, setSendNote] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);

  const sendDiagnostics = async () => {
    setSendNote('Sending…');
    const payload = {
      when: new Date().toISOString(),
      channel: kind,
      status,
      info: source ? source.info() : null,
      calibration,
      validation: report,
      acceptPx,
      display: settings.display,
      viewport,
      userAgent: navigator.userAgent,
    };
    try {
      const resp = await fetch('/api/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ participantId: 'DIAG', session: 0, kind: 'check', name: kind, payload }),
      });
      setSendNote(resp.ok ? 'Diagnostics sent.' : `Not sent (HTTP ${resp.status}).`);
    } catch (err) {
      setSendNote(`Not sent (${err instanceof Error ? err.message : String(err)}).`);
    }
  };

  const acceptPx = useMemo(
    () => validationAcceptPx(viewport, geometryOptionsFrom(settings), settings.display),
    [viewport, settings],
  );

  const status = useSourceStatus(source);

  const stop = () => {
    run.current?.abort();
    run.current = null;
    source?.stop();
    setSource(null);
    setMode('idle');
  };

  // Leaving the screen stops whatever is running.
  const sourceRef = useRef(source);
  useEffect(() => {
    sourceRef.current = source;
  });
  useEffect(
    () => () => {
      run.current?.abort();
      sourceRef.current?.stop();
    },
    [],
  );

  const start = () => {
    stop();
    const s = createSource(kind);
    const ac = new AbortController();
    run.current = ac;
    setSource(s);
    setError(null);
    setNote(null);
    setCalibration(null);
    setReport(null);
    startChannel(s, ac.signal).catch((err: unknown) => {
      if (ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
      setSource(null);
    });
  };

  const running = source !== null && ['needs-calibration', 'ready', 'lost'].includes(status.status);

  if (source && mode === 'calibrating' && isCalibratable(source)) {
    return (
      <CalibrationScreen
        source={source}
        channel={source.kind}
        onDone={(outcome) => {
          setCalibration(outcome);
          setMode('idle');
        }}
        onCancel={() => setMode('idle')}
      />
    );
  }
  if (source && mode === 'validating') {
    return (
      <ValidationScreen
        source={source}
        channel={source.kind}
        display={settings.display}
        acceptPx={acceptPx}
        showPointer={settings.cursorVisible[source.kind]}
        onAccept={(r) => {
          setReport(r);
          setMode('idle');
        }}
        onRecalibrate={(r) => {
          setReport(r);
          setMode(isCalibratable(source) ? 'calibrating' : 'idle');
        }}
      />
    );
  }

  return (
    <>
      <CursorSandbox source={source} />
      <Page title="Channel check">
        <section className="fk-card fk-channel" aria-label="Pointer source">
          <div className="fk-inline">
            <Segmented
              label="Channel"
              value={kind}
              options={UI_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] }))}
              onChange={(c) => {
                stop();
                setKind(c);
                setError(null);
                setNote(null);
              }}
            />
            {!source ? (
              <button type="button" className="fk-btn fk-btn--primary" onClick={start}>
                Start
              </button>
            ) : (
              <button type="button" className="fk-btn" onClick={stop}>
                Stop
              </button>
            )}
          </div>

          <p className="fk-channel__status" role="status">
            <strong>{STATUS_TEXT[status.status]}</strong>
            {status.detail ? ` · ${status.detail}` : ''}
          </p>
          {error && (
            <p className="fk-notice fk-notice--error" role="alert">
              {CHANNEL_LABELS[kind]} could not start: {error}
            </p>
          )}

          <div className="fk-channel__body">
            {source && kind !== 'mouse' && <SourcePreview source={source} width={320} />}
            <div className="fk-channel__actions">
              <button
                type="button"
                className="fk-btn"
                disabled={!running || !source || !isCalibratable(source)}
                onClick={() => setMode('calibrating')}
              >
                Calibrate
              </button>
              <button type="button" className="fk-btn" disabled={!running} onClick={() => setMode('validating')}>
                Validate
              </button>
              {kind === 'head' && (
                <button
                  type="button"
                  className="fk-btn"
                  disabled={!running || !source || !canRecenter(source)}
                  onClick={() => {
                    if (source && canRecenter(source)) {
                      setNote(source.recenter() ? 'Re-centred: the current head pose now points at the screen centre.' : 'Not enough tracked frames. Face the camera and try again.');
                    }
                  }}
                >
                  Recenter
                </button>
              )}
              {note && <p className="fk-muted">{note}</p>}
            </div>
          </div>

          {calibration && (
            <p className={calibration.ok ? 'fk-ok' : 'fk-notice fk-notice--error'}>
              {calibration.ok
                ? `Calibration done${typeof calibration.summary.rmsResidualPx === 'number' ? ` (fit residual ${calibration.summary.rmsResidualPx.toFixed(0)} px RMS)` : ''}.`
                : `Calibration failed: ${String(calibration.summary.reason ?? 'unknown reason')}`}
            </p>
          )}

          {report && (
            <table className="fk-table fk-channel__report">
              <caption>Last accuracy check ({CHANNEL_LABELS[report.channel]})</caption>
              <tbody>
                <tr>
                  <th>Accuracy (mean offset)</th>
                  <td className="fk-tabular">
                    {fmt(report.meanErrPx, 0)} px · {fmt(report.meanErrDeg, 2)}°
                  </td>
                </tr>
                <tr>
                  <th>Median offset</th>
                  <td className="fk-tabular">
                    {fmt(report.medianErrPx, 0)} px · {fmt(pxToDeg(report.medianErrPx, settings.display), 2)}°
                  </td>
                </tr>
                <tr>
                  <th>Precision (RMS spread)</th>
                  <td className="fk-tabular">
                    {fmt(report.meanSdPx, 0)} px · {fmt(report.meanSdDeg, 2)}°
                  </td>
                </tr>
                <tr>
                  <th>Accepted below</th>
                  <td className="fk-tabular">
                    {fmt(acceptPx, 0)} px · {fmt(pxToDeg(acceptPx, settings.display), 2)}° (⅓ of a control key)
                  </td>
                </tr>
              </tbody>
            </table>
          )}

          <details className="fk-details">
            <summary>Diagnostics</summary>
            <button type="button" className="fk-btn fk-btn--small" onClick={refreshDiagnostics} disabled={!source}>
              Refresh
            </button>{' '}
            <button
              type="button"
              className="fk-btn fk-btn--small"
              onClick={() => void sendDiagnostics()}
              disabled={!source && !calibration && !report}
            >
              Send diagnostics
            </button>
            {sendNote && <span className="fk-muted"> {sendNote}</span>}
            <pre className="fk-pre">{source ? JSON.stringify(source.info(), null, 2) : 'No source running.'}</pre>
          </details>
        </section>
      </Page>
    </>
  );
}
