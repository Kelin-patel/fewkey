import { useState } from 'react';
import { sounds } from '../../dwell/sounds.ts';
import { CHANNEL_LABELS } from '../channel.ts';
import { Page } from '../components/Page.tsx';
import { useSettings } from '../useSettings.ts';
import { DECODER_LABELS, DEFAULT_CHOICES, describeMetrics, runConfig, type FreeText, type FreeTypingConfig } from './freeTyping.ts';
import { FreeTypingOptions } from './FreeTypingOptions.tsx';
import { FreeTypingRun } from './FreeTypingRun.tsx';

/**
 * Free typing (#/free): choose a channel, keyboard and decoder, then type any text. Esc returns
 * here; finished texts collect in the history below the options.
 */
export function FreeTypingScreen() {
  const settings = useSettings();
  const [choices, setChoices] = useState(DEFAULT_CHOICES);
  const [run, setRun] = useState<{ id: number; config: FreeTypingConfig } | null>(null);
  const [history, setHistory] = useState<FreeText[]>([]);
  const [error, setError] = useState<string | null>(null);

  if (run) {
    return (
      <FreeTypingRun
        key={run.id}
        config={run.config}
        settings={settings}
        onText={(text) => setHistory((h) => [text, ...h])}
        onExit={(err) => {
          setRun(null);
          setError(err);
        }}
      />
    );
  }

  return (
    <Page title="Free typing">
      {error && (
        <p className="fk-notice fk-notice--error" role="alert">
          {error}
        </p>
      )}
      <FreeTypingOptions
        choices={choices}
        settings={settings}
        onChange={setChoices}
        onStart={() => {
          sounds.unlock(); // this click is the user gesture that lets selection sounds play
          setError(null);
          setRun({ id: Date.now(), config: runConfig(choices, settings) });
        }}
      />
      <section className="fk-section" aria-labelledby="free-history">
        <div className="fk-section__head">
          <h2 id="free-history">Typed texts</h2>
          {history.length > 0 && (
            <button type="button" className="fk-btn fk-btn--small" onClick={() => setHistory([])}>
              Clear
            </button>
          )}
        </div>
        {history.length === 0 ? (
          <p className="fk-muted">Nothing yet. Texts you finish with Done appear here.</p>
        ) : (
          <ol className="fk-history">
            {history.map((t) => (
              <li key={t.id} className="fk-history__item">
                <p className="fk-history__text">{t.text}</p>
                {t.phrase && t.phrase !== t.text && <p className="fk-muted">target: {t.phrase}</p>}
                <p className="fk-muted fk-tabular">
                  {CHANNEL_LABELS[t.channel]} · {t.layoutId} · {DECODER_LABELS[t.decoder]} · {t.dwellMs} ms ·{' '}
                  {describeMetrics(t.metrics, t.phrase !== null)}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </Page>
  );
}
