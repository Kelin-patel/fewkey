import { CHANNEL_LABELS } from '../../app/channel.ts';
import { UI_CHANNELS } from '../../core/types.ts';
import { isTestMode, type TestOptions } from '../runner/setup.ts';

export interface TestOptionsFieldsProps {
  value: TestOptions;
  /** The autopilot's dwell time from the settings, if set. */
  autopilotDwellMs: number | undefined;
  onChange(value: TestOptions): void;
}

/** Experimenter test options. Any of them marks the session as a test, in session_start and every trial upload. */
export function TestOptionsFields({ value, autopilotDwellMs, onChange }: TestOptionsFieldsProps) {
  const set = (patch: Partial<TestOptions>) => onChange({ ...value, ...patch });
  return (
    <section className="fk-card fk-section fk-setup__test" aria-labelledby="setup-test">
      <h2 id="setup-test">Experimenter test options</h2>
      <div className="fk-setup__options">
        <label className="fk-check">
          <input type="checkbox" checked={value.mouseForAllChannels} onChange={(e) => set({ mouseForAllChannels: e.target.checked })} />
          Use the mouse for all channels (no camera)
        </label>
        <label className="fk-check">
          <input type="checkbox" checked={value.autopilot} onChange={(e) => set({ autopilot: e.target.checked })} />
          Autopilot: a simulated typist types every phrase
          {autopilotDwellMs !== undefined ? ` (dwell ${autopilotDwellMs} ms, from Settings)` : ''}
        </label>
        <label className="fk-check">
          <input type="checkbox" checked={value.reducedProtocol} onChange={(e) => set({ reducedProtocol: e.target.checked })} />
          Reduced protocol: no warm-up or practice, one test phrase per condition
        </label>
        <fieldset className="fk-setup__channels">
          <legend>Channels</legend>
          {UI_CHANNELS.map((c) => (
            <label key={c} className="fk-check">
              <input
                type="checkbox"
                checked={value.channels.includes(c)}
                onChange={(e) => set({ channels: e.target.checked ? [...value.channels, c] : value.channels.filter((x) => x !== c) })}
              />
              {CHANNEL_LABELS[c]}
            </label>
          ))}
        </fieldset>
      </div>
      {isTestMode(value) && (
        <p className="fk-notice" role="note">
          Test mode: the session is marked as a test and the analysis excludes it. Use a participant ID that starts with
          TEST.
        </p>
      )}
    </section>
  );
}
