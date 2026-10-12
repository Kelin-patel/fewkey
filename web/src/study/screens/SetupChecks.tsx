/**
 * The apparatus checks of the setup screen (STUDY_PROTOCOL §4 "Before each session"): display
 * size and viewing distance, the LLM server (with the logged override), a camera preview, and the
 * study data files.
 */
import { useState } from 'react';
import { NumberInput } from '../../app/components/NumberInput.tsx';
import { describeServer, type ServerHealthSnapshot } from '../../app/serverHealth.ts';
import { refreshServerHealth, type AsyncState } from '../../app/services.ts';
import { routeHref } from '../../app/router.ts';
import { SETTINGS_LIMITS, updateSettings, type AppSettings } from '../../core/settings.ts';
import { degToPx } from '../../core/units.ts';
import type { Lexicon } from '../../decoder/lexicon.ts';
import { SourcePreview } from '../../input/SourcePreview.tsx';
import type { PhraseSet } from '../phrases.ts';

export function DisplayCheck({ settings }: { settings: AppSettings }) {
  const { display } = settings;
  return (
    <section className="fk-card fk-section" aria-labelledby="setup-display">
      <h2 id="setup-display">Display</h2>
      <p className="fk-tabular">
        {display.pxPerCm.toFixed(1)} px/cm{settings.displayCalibrated ? ' (calibrated with the card)' : ''} · 1° ={' '}
        {degToPx(1, display).toFixed(1)} px at the viewing distance ·{' '}
        <a href={routeHref('settings')} target="_blank" rel="noreferrer">
          open Settings
        </a>{' '}
        <span className="fk-muted">(new tab; changes apply here at once)</span>
      </p>
      {!settings.displayCalibrated && (
        <p className="fk-notice" role="note">
          The display size is not calibrated: visual angles assume a 15.6-inch 1080p screen. Run the credit-card check in
          Settings before running participants.
        </p>
      )}
      <div className="fk-row">
        <label className="fk-row__label" htmlFor="setup-distance">
          Viewing distance (cm)
        </label>
        <NumberInput
          id="setup-distance"
          value={display.viewingDistanceCm}
          min={SETTINGS_LIMITS.viewingDistanceCm[0]}
          max={SETTINGS_LIMITS.viewingDistanceCm[1]}
          onCommit={(viewingDistanceCm) => updateSettings({ display: { ...display, viewingDistanceCm } })}
        />
        <p className="fk-row__hint fk-muted">Eye to screen, about 60 cm. Mark the chair position.</p>
      </div>
    </section>
  );
}

export interface ServerCheckProps {
  health: ServerHealthSnapshot;
  override: boolean;
  onOverride(value: boolean): void;
}

export function ServerCheck({ health, override, onOverride }: ServerCheckProps) {
  const ready = health.state === 'ok';
  return (
    <section className="fk-card fk-section" aria-labelledby="setup-server">
      <h2 id="setup-server">LLM server</h2>
      <p className="fk-inline">
        <span className="fk-pill" data-state={health.state} role="status">
          {describeServer(health)}
        </span>
        <button type="button" className="fk-btn fk-btn--small" onClick={() => void refreshServerHealth()}>
          Check again
        </button>
      </p>
      {!ready && (
        <label className="fk-check fk-setup__override">
          <input type="checkbox" checked={override} onChange={(e) => onOverride(e.target.checked)} />
          Start without a ready LLM. LLM conditions then fall back to n-gram ranking; the override is logged.
        </label>
      )}
    </section>
  );
}

export function CameraCheck() {
  const [open, setOpen] = useState(false);
  return (
    <section className="fk-card fk-section" aria-labelledby="setup-camera">
      <h2 id="setup-camera">Camera</h2>
      <p className="fk-muted">The head and gaze channels use the webcam. Check that the face is well lit and centred.</p>
      <button type="button" className="fk-btn" aria-pressed={open} onClick={() => setOpen((o) => !o)}>
        {open ? 'Close the camera' : 'Check camera'}
      </button>
      {open && <SourcePreview width={360} className="fk-study-preview" />}
    </section>
  );
}

export interface DataCheckProps {
  lexicon: AsyncState<Lexicon>;
  phrases: AsyncState<PhraseSet>;
}

export function DataCheck({ lexicon, phrases }: DataCheckProps) {
  const describe = <T,>(s: AsyncState<T>, ok: (v: T) => string) =>
    s.status === 'ok' ? ok(s.value) : s.status === 'error' ? `failed: ${s.error.message}` : 'loading…';
  return (
    <section className="fk-card fk-section" aria-labelledby="setup-data">
      <h2 id="setup-data">Study data</h2>
      <ul className="fk-setup__data">
        <li data-ok={lexicon.status === 'ok'}>Lexicon: {describe(lexicon, (l) => `${l.size.toLocaleString('en-US')} words`)}</li>
        <li data-ok={phrases.status === 'ok'}>Phrases: {describe(phrases, (p) => `${p.eligible.length} eligible`)}</li>
      </ul>
    </section>
  );
}
