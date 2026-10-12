import { useEffect, useMemo, useRef, useState } from 'react';
import type { EventLogger, KeyCount, PointerSample } from '../core/types.ts';
import { KEY_COUNTS } from '../core/types.ts';
import { DEFAULT_DISPLAY } from '../core/units.ts';
import { DEFAULT_DWELL_CONFIG, DwellEngine, hysteresisPxFor } from '../dwell/DwellEngine.ts';
import { PointerCursor } from '../dwell/PointerCursor.tsx';
import { sounds } from '../dwell/sounds.ts';
import { useAnimationFrame } from '../dwell/useAnimationFrame.ts';
import { Composer } from '../keyboard/Composer.ts';
import { connectDwellToComposer } from '../keyboard/connect.ts';
import { buildTargets, computeKeyboardGeometry } from '../keyboard/geometry.ts';
import type { ControlsPosition } from '../keyboard/geometry.ts';
import { KeyboardView } from '../keyboard/KeyboardView.tsx';
import { DEFAULT_LAYOUT, getLayout, keyCountOf, layoutsForKeyCount } from '../keyboard/layouts.ts';
import { createFakeDecoder } from './fakeDecoder.ts';
import './playground.css';

/** Height of the settings bar above the keyboard; it is outside every dwell target. */
const TOOLBAR_H = 52;
const LOG_LINES = 4;
/** Shown on the text panel's phrase line when "phrase" is ticked (study-trial look). */
const SAMPLE_PHRASE = 'the quick brown fox jumps over the lazy dog';

function useViewportSize(): { w: number; h: number } {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

function formatEvent(type: string, data: Record<string, unknown>): string {
  return `${type} ${JSON.stringify(data)}`;
}

/**
 * Mouse-driven playground for the dwell keyboard: the mouse position is fed to the DwellEngine on
 * every animation frame (like MouseSource's heartbeat), selections drive a Composer backed by the
 * in-memory fake decoder, and a toolbar switches K, layout, dwell time and options. Dev only
 * (route #/playground).
 */
export function Playground() {
  const viewport = useViewportSize();
  const [layoutId, setLayoutId] = useState(DEFAULT_LAYOUT[5]);
  const [dwellMs, setDwellMs] = useState(DEFAULT_DWELL_CONFIG.dwellMs);
  const [controlsPosition, setControlsPosition] = useState<ControlsPosition>('bottom');
  const [sound, setSound] = useState(true);
  const [showCursor, setShowCursor] = useState(true);
  const [showPhrase, setShowPhrase] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [lastDone, setLastDone] = useState<string | null>(null);

  const layout = getLayout(layoutId);
  const k = keyCountOf(layout);

  const geometry = useMemo(
    () =>
      computeKeyboardGeometry(
        { x: 0, y: TOOLBAR_H, w: viewport.w, h: Math.max(0, viewport.h - TOOLBAR_H) },
        k,
        { controlsPosition },
        DEFAULT_DISPLAY,
      ),
    [viewport.w, viewport.h, k, controlsPosition],
  );

  const [engine] = useState(
    () => new DwellEngine({ ...DEFAULT_DWELL_CONFIG, hysteresisPx: hysteresisPxFor(DEFAULT_DISPLAY) }),
  );
  useEffect(() => engine.setTargets(buildTargets(geometry)), [engine, geometry]);
  useEffect(() => engine.setConfig({ dwellMs }), [engine, dwellMs]);

  const logger = useMemo<EventLogger>(
    () => ({
      log(type, data = {}) {
        const line = formatEvent(type, data);
        console.debug('[fewkey]', line);
        setLogLines((lines) => [line, ...lines].slice(0, LOG_LINES));
      },
    }),
    [],
  );

  const composer = useMemo(() => new Composer({ decoder: createFakeDecoder(layout), logger }), [layout, logger]);
  useEffect(() => connectDwellToComposer(engine, composer, { logger }), [engine, composer, logger]);
  useEffect(
    () =>
      composer.onDone((text) => {
        setLastDone(text);
        composer.reset();
      }),
    [composer],
  );

  // Mouse → heartbeat samples. The position comes from pointermove; every frame re-stamps it with
  // the frame time, so a resting mouse never goes stale. Leaving the window, or using the toolbar,
  // makes it invalid: otherwise a key's hysteresis band could reach into the toolbar and keep typing.
  const pointer = useRef<PointerSample | null>(null);
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, valid: e.clientY >= TOOLBAR_H };
    };
    const onLeave = () => {
      if (pointer.current) pointer.current = { ...pointer.current, valid: false };
    };
    const onDown = () => sounds.unlock(); // a click is the user gesture that lets WebAudio start
    const root = document.documentElement;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerdown', onDown);
    root.addEventListener('pointerleave', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      root.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  useAnimationFrame((now) => {
    const p = pointer.current;
    if (p) engine.feed({ ...p, t: now });
    engine.tick(now);
  });

  // Console access for debugging in the dev server: window.fewkey.{engine, composer, geometry}.
  useEffect(() => {
    if (import.meta.env.DEV) Object.assign(window, { fewkey: { engine, composer, geometry } });
  }, [engine, composer, geometry]);

  const s = geometry.summary;
  return (
    <div className="fk-playground">
      <header className="fk-toolbar" style={{ height: TOOLBAR_H }}>
        <a className="fk-toolbar__home" href="#/">
          ← Home
        </a>
        <strong>FewKey playground</strong>
        <label>
          K
          <span className="fk-seg">
            {KEY_COUNTS.map((kk: KeyCount) => (
              <button key={kk} type="button" aria-pressed={kk === k} onClick={() => setLayoutId(DEFAULT_LAYOUT[kk])}>
                {kk}
              </button>
            ))}
          </span>
        </label>
        <label>
          Layout
          <select value={layoutId} onChange={(e) => setLayoutId(e.target.value)}>
            {layoutsForKeyCount(k).map((l) => (
              <option key={l.id} value={l.id}>
                {l.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          Dwell
          <input
            type="range"
            min={300}
            max={2000}
            step={50}
            value={dwellMs}
            onChange={(e) => setDwellMs(Number(e.target.value))}
          />
          <span className="fk-num">{dwellMs} ms</span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={controlsPosition === 'top'}
            onChange={(e) => setControlsPosition(e.target.checked ? 'top' : 'bottom')}
          />
          controls on top
        </label>
        <label>
          <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} />
          sound
        </label>
        <label>
          <input type="checkbox" checked={showCursor} onChange={(e) => setShowCursor(e.target.checked)} />
          cursor
        </label>
        <label>
          <input type="checkbox" checked={showPhrase} onChange={(e) => setShowPhrase(e.target.checked)} />
          phrase
        </label>
        <button type="button" onClick={() => composer.reset()}>
          Clear
        </button>
        <span className="fk-num" title="smaller letter-key side (15.6-inch 1080p display at 60 cm assumed)">
          key {Math.round(s.letterW)}×{Math.round(s.letterH)} px · {s.minLetterSideDeg?.toFixed(1)}°
        </span>
        <span className="fk-toolbar__log" title={logLines.join('\n')}>
          {lastDone !== null && <span className="fk-toolbar__done">done: “{lastDone}”</span>}
          {logLines[0] ?? 'dwell on a key to type'}
        </span>
      </header>
      <KeyboardView
        geometry={geometry}
        layout={layout}
        engine={engine}
        composer={composer}
        phrase={showPhrase ? SAMPLE_PHRASE : null}
        sound={sound}
      />
      <PointerCursor getSample={() => pointer.current} visible={showCursor} />
    </div>
  );
}
