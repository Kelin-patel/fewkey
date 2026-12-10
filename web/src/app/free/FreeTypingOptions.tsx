import { useId } from 'react';
import { SETTINGS_LIMITS, updateSettings, type AppSettings } from '../../core/settings.ts';
import { DECODERS, KEY_COUNTS, UI_CHANNELS, type KeyCount } from '../../core/types.ts';
import { DEFAULT_LAYOUT, getLayout, keyCountOf, layoutsForKeyCount } from '../../keyboard/layouts.ts';
import { CHANNEL_LABELS } from '../channel.ts';
import { NumberInput } from '../components/NumberInput.tsx';
import { Segmented } from '../components/Segmented.tsx';
import { ServerStatusPill } from '../components/ServerStatusPill.tsx';
import { getPhrases, useAsync } from '../services.ts';
import { DECODER_LABELS, canSpeak, type FreeTypingChoices } from './freeTyping.ts';

export interface FreeTypingOptionsProps {
  choices: FreeTypingChoices;
  settings: AppSettings;
  onChange(choices: FreeTypingChoices): void;
  onStart(): void;
}

export function FreeTypingOptions({ choices, settings, onChange, onStart }: FreeTypingOptionsProps) {
  const ids = { dwell: useId(), layout: useId(), phrase: useId() };
  const set = (patch: Partial<FreeTypingChoices>) => onChange({ ...choices, ...patch });
  const k = keyCountOf(getLayout(choices.layoutId));
  const phrases = useAsync(settings.test.autopilot ? getPhrases() : null);
  const camera = choices.channel !== 'mouse';

  return (
    <form
      className="fk-card fk-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart();
      }}
    >
      <div className="fk-row">
        <span className="fk-row__label">Channel</span>
        <Segmented
          label="Channel"
          value={choices.channel}
          options={UI_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] }))}
          onChange={(channel) => set({ channel })}
        />
        {camera && (
          <p className="fk-row__hint fk-muted">
            Needs the webcam{choices.channel === 'gaze' ? ' and internet access (the gaze tracker loads MediaPipe from a CDN)' : ''}.
            Calibration runs first.
          </p>
        )}
      </div>

      <div className="fk-row">
        <span className="fk-row__label">Keys</span>
        <span className="fk-inline">
          <Segmented
            label="Number of letter keys"
            value={k}
            options={KEY_COUNTS.map((n) => ({ value: n, label: String(n) }))}
            onChange={(n: KeyCount) => set({ layoutId: DEFAULT_LAYOUT[n] })}
          />
          <label htmlFor={ids.layout} className="fk-sr-only">
            Layout
          </label>
          <select id={ids.layout} value={choices.layoutId} onChange={(e) => set({ layoutId: e.target.value })}>
            {layoutsForKeyCount(k).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </span>
        <p className="fk-row__hint fk-muted fk-mono">{getLayout(choices.layoutId).groups.join(' · ')}</p>
      </div>

      <div className="fk-row">
        <span className="fk-row__label">Decoder</span>
        <span className="fk-inline">
          <Segmented
            label="Decoder"
            value={choices.decoder}
            options={DECODERS.map((d) => ({ value: d, label: DECODER_LABELS[d] }))}
            onChange={(decoder) => set({ decoder })}
          />
          {choices.decoder === 'llm' && <ServerStatusPill />}
        </span>
      </div>

      <div className="fk-row">
        <label className="fk-row__label" htmlFor={ids.dwell}>
          Dwell time (ms)
        </label>
        <NumberInput
          id={ids.dwell}
          value={settings.dwellMsByChannel[choices.channel]}
          min={SETTINGS_LIMITS.dwellMs[0]}
          max={SETTINGS_LIMITS.dwellMs[1]}
          step={50}
          onCommit={(ms) => updateSettings({ dwellMsByChannel: { ...settings.dwellMsByChannel, [choices.channel]: ms } })}
        />
        <p className="fk-row__hint fk-muted">Saved for the {CHANNEL_LABELS[choices.channel].toLowerCase()} channel. Done needs twice as long.</p>
      </div>

      <div className="fk-row">
        <span className="fk-row__label">Options</span>
        <span className="fk-inline">
          {camera && (
            <label className="fk-check">
              <input type="checkbox" checked={choices.validate} onChange={(e) => set({ validate: e.target.checked })} />
              Accuracy check after calibration
            </label>
          )}
          <label className="fk-check">
            <input
              type="checkbox"
              checked={choices.speak && canSpeak()}
              disabled={!canSpeak()}
              onChange={(e) => set({ speak: e.target.checked })}
            />
            Read finished texts aloud
          </label>
        </span>
      </div>

      {settings.test.autopilot && (
        <div className="fk-row">
          <label className="fk-row__label" htmlFor={ids.phrase}>
            Autopilot phrase
          </label>
          <span className="fk-inline fk-grow">
            <input
              id={ids.phrase}
              type="text"
              className="fk-grow"
              value={choices.autopilotPhrase}
              onChange={(e) => set({ autopilotPhrase: e.target.value.toLowerCase() })}
            />
            <button
              type="button"
              className="fk-btn fk-btn--small"
              disabled={phrases.status !== 'ok'}
              onClick={() => {
                if (phrases.status !== 'ok') return;
                const pool = phrases.value.eligible;
                set({ autopilotPhrase: pool[Math.floor(Math.random() * pool.length)] });
              }}
            >
              Random phrase
            </button>
          </span>
          <p className="fk-row__hint fk-muted">
            The autopilot is on (Settings → Testing): a simulated typist dwells on Start and types this phrase, then random
            study phrases. Use lowercase words from the lexicon.
          </p>
        </div>
      )}

      <p>
        <button type="submit" className="fk-btn fk-btn--primary fk-btn--large">
          Start typing
        </button>
      </p>
    </form>
  );
}
