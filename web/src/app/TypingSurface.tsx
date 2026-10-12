/**
 * The typing surface shared by free typing and study trials: the dwell keyboard of one text,
 * optionally preceded by the pre-trial Start gate. The interaction logic lives in TypingSession
 * (DOM-free, unit-tested); this component sizes it to the window, runs its frame loop and
 * renders the keyboard, the gate, the cursor and the status overlays.
 *
 * One mount is one text. `source`, `layout`, `decoder`, `logger`, `phrase` (for the autopilot),
 * `startGate` and `autopilot` are read when the component mounts; give it a new `key` for the
 * next text or trial. The other props are live.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import type { Decoder, DisplayGeometry, DwellConfig, LetterLayout, PointerSource } from '../core/types.ts';
import type { DwellEngine } from '../dwell/DwellEngine.ts';
import { PointerCursor } from '../dwell/PointerCursor.tsx';
import { sounds } from '../dwell/sounds.ts';
import { useAnimationFrame } from '../dwell/useAnimationFrame.ts';
import type { Composer } from '../keyboard/Composer.ts';
import { computeKeyboardGeometry, type KeyboardGeometryOptions } from '../keyboard/geometry.ts';
import { KeyboardView } from '../keyboard/KeyboardView.tsx';
import { keyCountOf } from '../keyboard/layouts.ts';
import type { SurfacePhase } from './autopilot.ts';
import { startTargetRect, type DriftMeasurement } from './startGate.ts';
import { StartGateView } from './StartGateView.tsx';
import { TypingSession, surfaceDwellConfig, type FallbackReport, type SurfaceLogger } from './typingSession.ts';
import { useViewportSize } from './useViewportSize.ts';
import './typingSurface.css';

export interface TypingSurfaceHandles {
  composer: Composer;
  engine: DwellEngine;
}

export interface TypingSurfaceProps {
  /** The participant's pointer. The owner starts and stops it. Read at mount. */
  source: PointerSource;
  /** The letter layout; must be `decoder.layout`. Read at mount. */
  layout: LetterLayout;
  /** Read at mount. */
  decoder: Decoder;
  /** Dwell configuration; `hysteresisPx` is replaced by `hysteresisPxFor(display)`. */
  dwell: DwellConfig;
  /** Physical display, for the hysteresis, the Start target size and the drift in degrees. */
  display: DisplayGeometry;
  /** Keyboard geometry options (e.g. controlsPosition). Pass a memoised object. */
  geometryOptions?: Partial<KeyboardGeometryOptions>;
  /** Receives the composer and dwell events, and pointer samples with `logPointer`. Read at mount. */
  logger?: SurfaceLogger;
  /** Target phrase, shown on the gate and the text panel (study trials, autopilot). */
  phrase?: string | null;
  /** Draw the pointer cursor (always drawn while the autopilot types). */
  showCursor: boolean;
  /** Selection click and error tone. */
  sound: boolean;
  /** Show the Start target before the keyboard (study trials). Read at mount. */
  startGate?: boolean;
  /** Drift above this many degrees is corrected for head and gaze (default 1.5°). */
  driftThresholdDeg?: number;
  /** Start was selected: called with the drift BEFORE the keyboard becomes active. */
  onGateComplete?(drift: DriftMeasurement): void;
  /** Log every pointer sample while the keyboard is active (`logger.logPointer`). */
  logPointer?: boolean;
  /** Stop dwell progress and selections, and dim the surface. */
  paused?: boolean;
  /** Type `phrase` with the simulated typist (testing and demos only). Read at mount. */
  autopilot?: boolean;
  /** Dwell time while the autopilot types; default `dwell.dwellMs`. */
  autopilotDwellMs?: number;
  /** Height of a bar the owner draws at the top of the window; the keyboard is laid out below it. */
  topInsetPx?: number;
  /**
   * Show the "LLM unavailable" warning over the keyboard (default true). Study trials turn it off:
   * it names the decoder, which the participant knows only by its blind label; they report the
   * count through `onFallbacks` in a neutral form instead.
   */
  fallbackWarning?: boolean;
  /** The number of LLM fallbacks in this text grew (LLM decoder only). */
  onFallbacks?(report: FallbackReport): void;
  /** Done completed with the final text. */
  onDone(text: string): void;
  /** Called once after mount with the engine and composer (dev hooks, tests). */
  onReady?(handles: TypingSurfaceHandles): void;
}

export function TypingSurface(props: TypingSurfaceProps) {
  const {
    layout,
    dwell,
    display,
    geometryOptions,
    phrase = null,
    showCursor,
    sound,
    driftThresholdDeg = DEFAULT_SETTINGS.driftThresholdDeg,
    logPointer = false,
    paused = false,
    autopilotDwellMs,
    topInsetPx = 0,
    fallbackWarning = true,
    onDone,
    onGateComplete,
    onReady,
  } = props;

  const [session] = useState(() => {
    if (props.decoder.layout.id !== props.layout.id) {
      throw new Error(`TypingSurface: layout ${props.layout.id} does not match the decoder's ${props.decoder.layout.id}`);
    }
    return new TypingSession({
      source: props.source,
      decoder: props.decoder,
      logger: props.logger,
      phrase: props.phrase,
      startGate: props.startGate,
      autopilot: props.autopilot,
      dwell: surfaceDwellConfig(props.dwell, props.display, props.autopilot ? props.autopilotDwellMs : undefined),
    });
  });
  const autopilot = session.autopilot !== null;
  const [phase, setPhase] = useState<SurfacePhase>(session.phase);
  const [fallbacks, setFallbacks] = useState<FallbackReport | null>(null);

  const viewport = useViewportSize();
  const geometry = useMemo(
    () =>
      computeKeyboardGeometry(
        { x: 0, y: topInsetPx, w: viewport.w, h: Math.max(0, viewport.h - topInsetPx) },
        keyCountOf(layout),
        geometryOptions,
        display,
      ),
    [viewport.w, viewport.h, topInsetPx, layout, geometryOptions, display],
  );
  const startRect = useMemo(() => startTargetRect(geometry.viewport, geometry.textPanel, display), [geometry, display]);

  // The session is wired once; its callbacks forward to the latest props.
  const { onFallbacks } = props;
  const latest = useRef({ onDone, onGateComplete, onFallbacks, sound });
  useEffect(() => {
    latest.current = { onDone, onGateComplete, onFallbacks, sound };
  });
  useEffect(() => {
    session.setHandlers({
      onDone: (text) => latest.current.onDone(text),
      onGateComplete: (drift) => latest.current.onGateComplete?.(drift),
      onPhase: setPhase,
      onStartSelected: () => {
        if (latest.current.sound) sounds.click();
      },
    });
  }, [session]);

  useEffect(() => {
    session.setLayout(geometry, startRect);
  }, [session, geometry, startRect]);
  useEffect(() => {
    session.setParams({ display, driftThresholdDeg, logPointer, paused });
  }, [session, display, driftThresholdDeg, logPointer, paused]);
  useEffect(() => {
    session.setDwell(surfaceDwellConfig(dwell, display, autopilot ? autopilotDwellMs : undefined));
  }, [session, dwell, display, autopilot, autopilotDwellMs]);
  useEffect(() => session.attach(), [session]); // returns the teardown

  // Warn when the LLM decoder falls back to n-gram ranking (the text panel badge only shows the
  // current word; this counts the whole text).
  useEffect(() => {
    let reported = 0;
    return session.composer.subscribe(() => {
      const f = session.fallbacks();
      if (!f || f.count === reported) return;
      reported = f.count;
      setFallbacks(f);
      latest.current.onFallbacks?.(f);
    });
  }, [session]);

  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onReadyRef.current?.({ composer: session.composer, engine: session.engine });
  }, [session]);

  useAnimationFrame((now) => session.frame(now), phase !== 'done' && !paused);

  return (
    <div className="fk-surface" data-phase={phase}>
      {phase === 'gate' ? (
        <StartGateView
          region={geometry.viewport}
          target={startRect}
          phrase={phrase}
          channel={props.source.kind}
          autopilot={autopilot}
          engine={session.engine}
        />
      ) : (
        <KeyboardView
          geometry={geometry}
          layout={layout}
          engine={session.engine}
          composer={session.composer}
          phrase={phrase}
          sound={sound}
        />
      )}
      {fallbacks && fallbackWarning && (
        <div className="fk-surface__warning" role="status" style={{ top: topInsetPx + 8 }}>
          ⚠ LLM unavailable: {fallbacks.count} {fallbacks.count === 1 ? 'decode' : 'decodes'} ranked by the n-gram model
          {fallbacks.lastError ? ` (${fallbacks.lastError})` : ''}
        </div>
      )}
      {paused && (
        <div className="fk-surface__paused" style={{ top: topInsetPx }}>
          <span>Paused</span>
        </div>
      )}
      <PointerCursor getSample={() => session.pointer.latest()} visible={showCursor || autopilot} />
    </div>
  );
}
