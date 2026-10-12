import { useId } from 'react';
import type { ReactNode } from 'react';
import {
  DEFAULT_SETTINGS,
  SETTINGS_LIMITS,
  resetSettings,
  updateSettings,
  type AppSettings,
  type GeometryOverrides,
} from '../../core/settings.ts';
import { CHANNELS, type ChannelKind } from '../../core/types.ts';
import { degToPx } from '../../core/units.ts';
import { sounds } from '../../dwell/sounds.ts';
import { DEFAULT_GEOMETRY_OPTIONS } from '../../keyboard/geometry.ts';
import { CHANNEL_LABELS } from '../channel.ts';
import { NumberInput } from '../components/NumberInput.tsx';
import { Page } from '../components/Page.tsx';
import { Segmented } from '../components/Segmented.tsx';
import { useSettings } from '../useSettings.ts';
import { CardCalibration } from './CardCalibration.tsx';

/** One labelled setting: label, control, optional hint below. */
function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="fk-row">
      <label className="fk-row__label" htmlFor={id}>
        {label}
      </label>
      <div className="fk-row__control">{children(id)}</div>
      {hint && <p className="fk-row__hint fk-muted">{hint}</p>}
    </div>
  );
}

const set = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => updateSettings({ [key]: value } as Partial<AppSettings>);

const GEOMETRY_FIELDS: readonly { key: keyof GeometryOverrides; label: string; limits: readonly [number, number]; step: number }[] = [
  { key: 'marginPx', label: 'Outer margin (px)', limits: SETTINGS_LIMITS.marginPx, step: 1 },
  { key: 'gapPx', label: 'Gap between keys (px)', limits: SETTINGS_LIMITS.gapPx, step: 1 },
  { key: 'letterFrac', label: 'Letter band (relative height)', limits: SETTINGS_LIMITS.bandFrac, step: 0.01 },
  { key: 'textFrac', label: 'Text panel (relative height)', limits: SETTINGS_LIMITS.bandFrac, step: 0.01 },
  { key: 'controlFrac', label: 'Control row (relative height)', limits: SETTINGS_LIMITS.bandFrac, step: 0.01 },
];

/** Every setting, saved as soon as it changes. */
export function SettingsScreen() {
  const s = useSettings();
  const oneDegPx = degToPx(1, s.display);

  return (
    <Page title="Settings">
      <p className="fk-muted">Changes are saved immediately in this browser.</p>

      <section className="fk-card fk-section" aria-labelledby="set-display">
        <h2 id="set-display">Display</h2>
        <CardCalibration
          pxPerCm={s.display.pxPerCm}
          calibrated={s.displayCalibrated}
          onChange={(pxPerCm) => updateSettings({ display: { ...s.display, pxPerCm }, displayCalibrated: true })}
          onReset={() =>
            updateSettings({ display: { ...s.display, pxPerCm: DEFAULT_SETTINGS.display.pxPerCm }, displayCalibrated: false })
          }
        />
        <Row label="Viewing distance (cm)" hint={`Eye to screen. At this distance 1° of visual angle is ${oneDegPx.toFixed(1)} px.`}>
          {(id) => (
            <NumberInput
              id={id}
              value={s.display.viewingDistanceCm}
              min={SETTINGS_LIMITS.viewingDistanceCm[0]}
              max={SETTINGS_LIMITS.viewingDistanceCm[1]}
              onCommit={(viewingDistanceCm) => set('display', { ...s.display, viewingDistanceCm })}
            />
          )}
        </Row>
      </section>

      <section className="fk-card fk-section" aria-labelledby="set-feedback">
        <h2 id="set-feedback">Feedback</h2>
        <Row label="Selection sound">
          {(id) => (
            <span className="fk-inline">
              <input
                id={id}
                type="checkbox"
                checked={s.sound.enabled}
                onChange={(e) => set('sound', { ...s.sound, enabled: e.target.checked })}
              />
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={s.sound.volume}
                disabled={!s.sound.enabled}
                aria-label="Volume"
                onChange={(e) => set('sound', { ...s.sound, volume: Number(e.target.value) })}
              />
              <span className="fk-tabular">{Math.round(s.sound.volume * 100)}%</span>
              <button
                type="button"
                className="fk-btn fk-btn--small"
                disabled={!s.sound.enabled}
                onClick={() => {
                  sounds.unlock();
                  sounds.click();
                }}
              >
                Test click
              </button>
            </span>
          )}
        </Row>
        <Row label="Pointer cursor" hint="Gaze cursors are hidden by default: a visible gaze cursor draws the eyes after it.">
          {(id) => (
            <span className="fk-inline" id={id}>
              {CHANNELS.map((c: ChannelKind) => (
                <label key={c} className="fk-check">
                  <input
                    type="checkbox"
                    checked={s.cursorVisible[c]}
                    onChange={(e) => set('cursorVisible', { ...s.cursorVisible, [c]: e.target.checked })}
                  />
                  {CHANNEL_LABELS[c]}
                </label>
              ))}
            </span>
          )}
        </Row>
      </section>

      <section className="fk-card fk-section" aria-labelledby="set-keyboard">
        <h2 id="set-keyboard">Keyboard</h2>
        <Row label="Control row" hint="Keep it the same for every participant of a study.">
          {() => (
            <Segmented
              label="Control row position"
              value={s.controlsPosition}
              options={[
                { value: 'bottom', label: 'Bottom' },
                { value: 'top', label: 'Top' },
              ]}
              onChange={(v) => set('controlsPosition', v)}
            />
          )}
        </Row>
        <Row label="Dwell time for free typing (ms)" hint="The study protocol sets its own dwell time.">
          {(id) => (
            <span className="fk-inline" id={id}>
              {CHANNELS.map((c) => (
                <label key={c} className="fk-check">
                  {CHANNEL_LABELS[c]}
                  <NumberInput
                    value={s.dwellMsByChannel[c]}
                    min={SETTINGS_LIMITS.dwellMs[0]}
                    max={SETTINGS_LIMITS.dwellMs[1]}
                    step={50}
                    aria-label={`${CHANNEL_LABELS[c]} dwell time in milliseconds`}
                    onCommit={(ms) => set('dwellMsByChannel', { ...s.dwellMsByChannel, [c]: ms })}
                  />
                </label>
              ))}
            </span>
          )}
        </Row>
        <details className="fk-details">
          <summary>Advanced: keyboard geometry</summary>
          {GEOMETRY_FIELDS.map((f) => (
            <Row key={f.key} label={f.label} hint={`Default ${DEFAULT_GEOMETRY_OPTIONS[f.key]}`}>
              {(id) => (
                <NumberInput
                  id={id}
                  value={s.geometry[f.key] ?? DEFAULT_GEOMETRY_OPTIONS[f.key]}
                  min={f.limits[0]}
                  max={f.limits[1]}
                  step={f.step}
                  onCommit={(v) => set('geometry', { ...s.geometry, [f.key]: v })}
                />
              )}
            </Row>
          ))}
          <button type="button" className="fk-btn fk-btn--small" onClick={() => set('geometry', {})}>
            Reset geometry
          </button>
        </details>
      </section>

      <section className="fk-card fk-section" aria-labelledby="set-decoding">
        <h2 id="set-decoding">Decoding and drift</h2>
        <Row label="LLM decode timeout (ms)" hint="After this long without scores, a decode falls back to the n-gram ranking.">
          {(id) => (
            <NumberInput
              id={id}
              value={s.llmTimeoutMs}
              min={SETTINGS_LIMITS.llmTimeoutMs[0]}
              max={SETTINGS_LIMITS.llmTimeoutMs[1]}
              step={100}
              onCommit={(v) => set('llmTimeoutMs', v)}
            />
          )}
        </Row>
        <Row
          label="Drift correction threshold (°)"
          hint={`Head and gaze offsets measured on the Start target are corrected above this (${(s.driftThresholdDeg * oneDegPx).toFixed(0)} px).`}
        >
          {(id) => (
            <NumberInput
              id={id}
              value={s.driftThresholdDeg}
              min={SETTINGS_LIMITS.driftThresholdDeg[0]}
              max={SETTINGS_LIMITS.driftThresholdDeg[1]}
              step={0.1}
              onCommit={(v) => set('driftThresholdDeg', v)}
            />
          )}
        </Row>
      </section>

      <section className="fk-card fk-section" aria-labelledby="set-testing">
        <h2 id="set-testing">Testing</h2>
        <Row
          label="Autopilot"
          hint="A simulated perfect typist types the target phrase (free typing and study trials). For demos and tests only, never with participants."
        >
          {(id) => (
            <span className="fk-inline">
              <input
                id={id}
                type="checkbox"
                checked={s.test.autopilot}
                onChange={(e) => set('test', { ...s.test, autopilot: e.target.checked })}
              />
              <label className="fk-check">
                <input
                  type="checkbox"
                  checked={s.test.autopilotDwellMs !== undefined}
                  disabled={!s.test.autopilot}
                  onChange={(e) =>
                    set('test', e.target.checked ? { ...s.test, autopilotDwellMs: 400 } : { autopilot: s.test.autopilot })
                  }
                />
                own dwell time
              </label>
              {s.test.autopilotDwellMs !== undefined && (
                <NumberInput
                  value={s.test.autopilotDwellMs}
                  min={SETTINGS_LIMITS.autopilotDwellMs[0]}
                  max={SETTINGS_LIMITS.autopilotDwellMs[1]}
                  step={50}
                  aria-label="Autopilot dwell time in milliseconds"
                  onCommit={(v) => set('test', { ...s.test, autopilotDwellMs: v })}
                />
              )}
            </span>
          )}
        </Row>
      </section>

      <p>
        <button
          type="button"
          className="fk-btn fk-btn--danger"
          onClick={() => {
            if (window.confirm('Reset every setting, including the display calibration?')) resetSettings();
          }}
        >
          Reset all settings
        </button>
      </p>
    </Page>
  );
}
