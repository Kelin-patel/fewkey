/**
 * One free-typing run: start the channel and the decoder, calibrate (head/gaze), optionally
 * validate, then type texts until Esc. The source is stopped whenever the run ends or unmounts.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings } from '../../core/settings.ts';
import type { Decoder } from '../../core/types.ts';
import { isCalibratable } from '../../input/calibratable.ts';
import { CalibrationScreen } from '../../input/calibration/CalibrationScreen.tsx';
import { ValidationScreen } from '../../input/calibration/ValidationScreen.tsx';
import { createSource } from '../../input/createSource.ts';
import { SourcePreview } from '../../input/SourcePreview.tsx';
import { CHANNEL_LABELS, geometryOptionsFrom, startChannel, validationAcceptPx } from '../channel.ts';
import { prepareDecoder } from '../services.ts';
import { useViewportSize } from '../useViewportSize.ts';
import type { FreeText, FreeTypingConfig } from './freeTyping.ts';
import { FreeTypingTexts } from './FreeTypingTexts.tsx';

export interface FreeTypingRunProps {
  /** Read at mount: a new configuration is a new run (remount). */
  config: FreeTypingConfig;
  settings: AppSettings;
  onText(text: FreeText): void;
  /** The run ended: by the user (null) or with an error message. */
  onExit(error: string | null): void;
}

type Stage = 'starting' | 'calibrating' | 'validating' | 'typing';

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function FreeTypingRun({ config, settings, onText, onExit }: FreeTypingRunProps) {
  const [stage, setStage] = useState<Stage>('starting');
  const [source] = useState(() => createSource(config.channel));
  const [decoder, setDecoder] = useState<Decoder | null>(null);
  const viewport = useViewportSize();
  const geometryOptions = useMemo(() => geometryOptionsFrom(settings), [settings]);

  const onExitRef = useRef(onExit);
  useEffect(() => {
    onExitRef.current = onExit;
  });

  // Start the channel and the decoder together; the source is stopped when the run ends.
  const { llmTimeoutMs } = settings;
  useEffect(() => {
    const ac = new AbortController();
    Promise.all([startChannel(source, ac.signal), prepareDecoder(config.decoder, config.layoutId, { llmTimeoutMs })]).then(
      ([, d]) => {
        if (ac.signal.aborted) return;
        setDecoder(d);
        setStage(config.channel !== 'mouse' && isCalibratable(source) ? 'calibrating' : 'typing');
      },
      (err: unknown) => {
        if (!ac.signal.aborted) onExitRef.current(errorText(err));
      },
    );
    return () => {
      ac.abort();
      source.stop();
    };
  }, [source, config, llmTimeoutMs]);

  // Esc leaves the run. CalibrationScreen handles its own Esc (cancel) in the capture phase.
  useEffect(() => {
    if (stage === 'calibrating') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onExitRef.current(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage]);

  if (stage === 'starting' || !decoder) {
    return (
      <main className="fk-page fk-starting">
        <h1>Starting {CHANNEL_LABELS[config.channel].toLowerCase()}…</h1>
        <p className="fk-muted">
          {config.channel === 'mouse' ? 'Loading the decoder.' : 'Opening the camera and loading the tracker. This can take a few seconds.'}
        </p>
        {config.channel !== 'mouse' && <SourcePreview source={source} width={320} />}
        <p>
          <button type="button" className="fk-btn" onClick={() => onExit(null)}>
            Cancel <kbd>Esc</kbd>
          </button>
        </p>
      </main>
    );
  }

  if (stage === 'calibrating' && isCalibratable(source)) {
    return (
      <CalibrationScreen
        source={source}
        channel={config.channel}
        onDone={(outcome) => {
          if (outcome.ok) setStage(config.validate ? 'validating' : 'typing');
          else onExit(`Calibration failed: ${String(outcome.summary.reason ?? 'unknown reason')}. Start again to retry.`);
        }}
        onCancel={() => onExit(null)}
      />
    );
  }
  if (stage === 'validating') {
    return (
      <ValidationScreen
        source={source}
        channel={config.channel}
        display={settings.display}
        acceptPx={validationAcceptPx(viewport, geometryOptions, settings.display)}
        showPointer={settings.cursorVisible[config.channel]}
        onAccept={() => setStage('typing')}
        onRecalibrate={() => setStage('calibrating')}
      />
    );
  }
  return (
    <FreeTypingTexts
      config={config}
      settings={settings}
      source={source}
      decoder={decoder}
      geometryOptions={geometryOptions}
      onText={onText}
    />
  );
}
