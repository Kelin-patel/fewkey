/**
 * The typing part of a free-typing run: a status bar and the typing surface, one text after
 * another. Each finished text is measured (trialAnalysis on its own events), reported to the
 * history and optionally read aloud; the surface then remounts for the next text. Events go to
 * an in-memory SessionLogger only, for these on-screen statistics; nothing is uploaded.
 */
import { useEffect, useMemo, useState } from 'react';
import type { AppSettings } from '../../core/settings.ts';
import type { Decoder, PointerSource } from '../../core/types.ts';
import { DEFAULT_DWELL_CONFIG } from '../../dwell/DwellEngine.ts';
import type { KeyboardGeometryOptions } from '../../keyboard/geometry.ts';
import { getLayout } from '../../keyboard/layouts.ts';
import { MemoryStore, SessionLogger } from '../../study/logger.ts';
import { analyzeTrial } from '../../study/trialAnalysis.ts';
import { CHANNEL_LABELS } from '../channel.ts';
import { ServerStatusPill } from '../components/ServerStatusPill.tsx';
import { getPhrases, useAsync } from '../services.ts';
import { TypingSurface } from '../TypingSurface.tsx';
import { DECODER_LABELS, speak, type FreeText, type FreeTypingConfig } from './freeTyping.ts';

/** Height of the status bar above the keyboard (outside every dwell target). */
const BAR_H = 44;

export interface FreeTypingTextsProps {
  config: FreeTypingConfig;
  settings: AppSettings;
  /** Started (and calibrated) by the run. */
  source: PointerSource;
  decoder: Decoder;
  geometryOptions: Partial<KeyboardGeometryOptions>;
  onText(text: FreeText): void;
}

export function FreeTypingTexts({ config, settings, source, decoder, geometryOptions, onText }: FreeTypingTextsProps) {
  const layout = getLayout(config.layoutId);
  const autopilot = settings.test.autopilot && config.autopilotPhrase !== null;
  const [logger] = useState(
    () => new SessionLogger({ sessionId: `free-${Date.now()}`, participantId: 'free', session: 0, store: new MemoryStore() }),
  );
  const [current, setCurrent] = useState({ index: 0, phrase: autopilot ? config.autopilotPhrase : null });
  const [last, setLast] = useState<FreeText | null>(null);
  const phrases = useAsync(autopilot ? getPhrases() : null);
  const dwell = useMemo(() => ({ ...DEFAULT_DWELL_CONFIG, dwellMs: config.dwellMs }), [config.dwellMs]);

  // Each text's metrics cover only its own events (analyzeTrial reads from `trial_start`).
  useEffect(() => {
    logger.markTrialStart();
    logger.log('trial_start', { text: current.index, phrase: current.phrase });
  }, [logger, current]);

  const onDone = (text: string) => {
    if (text !== '') {
      const entry: FreeText = {
        id: Date.now(),
        text,
        phrase: current.phrase,
        channel: config.channel,
        layoutId: config.layoutId,
        decoder: config.decoder,
        dwellMs: config.dwellMs,
        metrics: analyzeTrial(logger.trialEvents(), current.phrase ?? text, layout),
      };
      onText(entry);
      setLast(entry);
      if (config.speak) speak(text);
    }
    // The autopilot continues with a random study phrase (the same one until they are loaded).
    const pool = phrases.status === 'ok' ? phrases.value.eligible : [];
    const phrase = !autopilot ? null : pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : current.phrase;
    setCurrent({ index: current.index + 1, phrase });
  };

  return (
    <>
      <header className="fk-freebar" style={{ height: BAR_H }}>
        <span className="fk-freebar__cond">
          {CHANNEL_LABELS[config.channel]} · {layout.id} · {DECODER_LABELS[config.decoder]} · {config.dwellMs} ms
          {autopilot ? ' · autopilot' : ''}
        </span>
        <span className="fk-freebar__last">
          {last
            ? `“${last.text}” · ${last.metrics.wpm.toFixed(1)} wpm`
            : 'Dwell on the keys to type. Done (held twice as long) finishes a text.'}
        </span>
        {config.decoder === 'llm' && <ServerStatusPill />}
        <span className="fk-freebar__hint">
          <kbd>Esc</kbd> options
        </span>
      </header>
      <TypingSurface
        key={current.index}
        source={source}
        layout={layout}
        decoder={decoder}
        dwell={dwell}
        display={settings.display}
        geometryOptions={geometryOptions}
        logger={logger}
        phrase={current.phrase}
        showCursor={settings.cursorVisible[config.channel]}
        sound={settings.sound.enabled}
        startGate={autopilot}
        driftThresholdDeg={settings.driftThresholdDeg}
        autopilot={autopilot}
        autopilotDwellMs={settings.test.autopilotDwellMs}
        topInsetPx={BAR_H}
        onDone={onDone}
        onReady={(handles) => {
          // Console access while developing: window.fewkey.{composer, engine, source, decoder, logger}.
          if (import.meta.env.DEV) Object.assign(window, { fewkey: { ...handles, source, decoder, logger } });
        }}
      />
    </>
  );
}
