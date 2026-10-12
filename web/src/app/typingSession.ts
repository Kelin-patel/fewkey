/**
 * The interaction logic behind TypingSurface, without React or the DOM: one DwellEngine and one
 * Composer for one text (a free-typing text or a study trial), the optional pre-trial start gate
 * with drift measurement, pointer logging, pausing and the autopilot.
 *
 * Lifecycle (TypingSurface does this):
 *   const s = new TypingSession(opts);       // once per mount
 *   s.setHandlers({...});                     // callbacks (forwarding to the latest props)
 *   s.setLayout(geometry, startRect);         // whenever the viewport changes
 *   s.setParams({...});                       // whenever live props change
 *   const detach = s.attach();                // in an effect
 *   s.frame(now);                             // every animation frame
 *
 * Phases: 'gate' (only the Start target is a dwell target) → 'typing' (the keyboard targets) →
 * 'done' (Done completed; nothing is fed or ticked any more).
 *
 * Start gate (ARCHITECTURE §5, §10). The Start target has role 'ui', so connectDwellToComposer
 * neither logs nor applies it, and this class does not log it either: the pre-trial dwell never
 * produces `dwell` events. On its selection the drift is measured from the valid samples of the
 * dwell (startGate.ts), applied to a head or gaze source above the threshold, and reported
 * through `onGateComplete` synchronously, before the keyboard targets are installed. Samples that
 * arrive while paused are not collected. The study runner logs `drift` and then `trial_start`
 * there, so every keyboard event follows `trial_start`.
 *
 * Pointer logging. With `logPointer`, every sample of the active pointer is passed to
 * `logger.logPointer` while the keyboard is active and not paused (after the gate, until done).
 *
 * A keyboard that appears under a resting pointer. The key the pointer is on when the keyboard
 * targets are first installed is disabled until a valid sample lies outside it: a key has to be
 * entered to be dwelled. In free typing the next text's keyboard appears under a pointer still
 * resting on Done; without this guard, a mouse, head or gaze pointer left there selected Done
 * again (an empty text, with a click) every two dwell times. After the Start gate the pointer is
 * on the non-reactive text panel, so study trials normally start with nothing disabled.
 *
 * Detaching. Events reach the logger only while the session is attached. A decode or a queued
 * composer action can settle after the owner has unmounted the surface (the experimenter skipped
 * or recalibrated the trial, or ended the session); its `decode`/`accept`/`done` event would
 * otherwise land in the session log after that trial's `trial_end`.
 */
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import type {
  Decoder,
  DisplayGeometry,
  DwellConfig,
  DwellEvent,
  DwellTargetSpec,
  EventLogger,
  Point,
  PointerSample,
  PointerSource,
  Rect,
} from '../core/types.ts';
import { DEFAULT_DISPLAY } from '../core/units.ts';
import { LLMDecoder } from '../decoder/LLMDecoder.ts';
import { DwellEngine, hysteresisPxFor } from '../dwell/DwellEngine.ts';
import { Composer } from '../keyboard/Composer.ts';
import { connectDwellToComposer } from '../keyboard/connect.ts';
import { buildTargets, type KeyboardGeometry } from '../keyboard/geometry.ts';
import { AutopilotSource, planPhrase, type AutopilotView, type SurfacePhase } from './autopilot.ts';
import {
  DriftCollector,
  START_TARGET_ID,
  measureDrift,
  rectCenter,
  startTargetSpec,
  type DriftMeasurement,
} from './startGate.ts';

/** An EventLogger that can also log pointer samples compactly (SessionLogger does). */
export interface SurfaceLogger extends EventLogger {
  logPointer?(sample: PointerSample): void;
}

export interface TypingSessionOptions {
  /** The participant's pointer. Ignored (not read) while the autopilot types. */
  source: PointerSource;
  decoder: Decoder;
  /** Engine configuration, normally from `surfaceDwellConfig`. */
  dwell: DwellConfig;
  logger?: SurfaceLogger;
  /** Target phrase (study trials, autopilot); null in free typing. */
  phrase?: string | null;
  /** Show the Start target before the keyboard. */
  startGate?: boolean;
  /** Type `phrase` with the simulated typist instead of `source`. */
  autopilot?: boolean;
  /** Random generator for the autopilot (tests). */
  random?: () => number;
}

/** Values that may change while the session runs. */
export interface TypingSessionParams {
  display: DisplayGeometry;
  driftThresholdDeg: number;
  logPointer: boolean;
  paused: boolean;
}

export interface TypingSessionHandlers {
  /** The Start target was selected; called before the keyboard becomes active. */
  onGateComplete?(drift: DriftMeasurement): void;
  /** Done completed with the final text. */
  onDone?(text: string): void;
  /** The phase changed. */
  onPhase?(phase: SurfacePhase): void;
  /** A Start selection happened (selection feedback for the gate; KeyboardView handles keys). */
  onStartSelected?(): void;
}

export const DEFAULT_SESSION_PARAMS: Readonly<TypingSessionParams> = Object.freeze({
  display: DEFAULT_DISPLAY,
  driftThresholdDeg: DEFAULT_SETTINGS.driftThresholdDeg,
  logPointer: false,
  paused: false,
});

/**
 * The engine configuration of a surface: `dwell` with the hysteresis for `display`
 * (hysteresisPxFor, ARCHITECTURE §12) and, while the autopilot types, its own dwell time if set.
 */
export function surfaceDwellConfig(dwell: DwellConfig, display: DisplayGeometry, autopilotDwellMs?: number): DwellConfig {
  return { ...dwell, hysteresisPx: hysteresisPxFor(display), dwellMs: autopilotDwellMs ?? dwell.dwellMs };
}

/** Whether `r` contains `p`, half-open on the far edges like the dwell engine's hit test. */
function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
}

/** LLM fallbacks since the session started (the decoder's counter is cumulative across sessions). */
export interface FallbackReport {
  count: number;
  lastError: string | null;
}

export class TypingSession {
  readonly engine: DwellEngine;
  readonly composer: Composer;
  /** The simulated typist, when the autopilot is on and there is a phrase to type. */
  readonly autopilot: AutopilotSource | null;

  private readonly source: PointerSource;
  private readonly decoder: Decoder;
  private readonly logger: SurfaceLogger | null;
  private readonly fallbackBaseline: number;
  private params: TypingSessionParams = { ...DEFAULT_SESSION_PARAMS };
  private phaseValue: SurfacePhase;
  /** Bumped on every composer change, no-op and phase change (the autopilot's progress signal). */
  private version = 0;
  private geometry: KeyboardGeometry | null = null;
  private startRect: Rect | null = null;
  private readonly drift = new DriftCollector();
  private handlers: TypingSessionHandlers = {};
  /** Between attach() and its teardown; events are logged only then (see "Detaching"). */
  private attached = false;
  /** The keyboard targets have been installed (the resting key is found then, once). */
  private keyboardShown = false;
  /** The key the pointer rested on when the keyboard appeared; disabled until the pointer leaves it. */
  private restingOn: string | null = null;

  constructor(opts: TypingSessionOptions) {
    this.source = opts.source;
    this.decoder = opts.decoder;
    const logger = opts.logger;
    this.logger = logger
      ? {
          log: (type, data) => {
            if (this.attached) logger.log(type, data);
          },
          logPointer: (s) => {
            if (this.attached) logger.logPointer?.(s);
          },
        }
      : null;
    this.phaseValue = opts.startGate ? 'gate' : 'typing';
    this.engine = new DwellEngine(opts.dwell);
    this.composer = new Composer({ decoder: opts.decoder, logger: this.logger ?? undefined });
    this.fallbackBaseline = opts.decoder instanceof LLMDecoder ? opts.decoder.stats().fallbacks : 0;
    this.autopilot = opts.autopilot
      ? new AutopilotSource(planPhrase(opts.phrase, opts.decoder.layout), () => this.autopilotView(), {
          random: opts.random,
        })
      : null;
  }

  get phase(): SurfacePhase {
    return this.phaseValue;
  }

  /** The pointer that drives the engine: the autopilot when it is on, else the source. */
  get pointer(): PointerSource {
    return this.autopilot ?? this.source;
  }

  /** Wire engine, composer and pointer together; returns the teardown. */
  attach(): () => void {
    this.attached = true;
    const offs = [
      connectDwellToComposer(this.engine, this.composer, { logger: this.logger ?? undefined }),
      this.engine.onEvent((ev) => this.onDwell(ev)),
      this.composer.subscribe(() => this.version++),
      this.composer.onNoop(() => this.version++),
      this.composer.onDone((text) => this.finish(text)),
      this.pointer.subscribe((s) => this.onSample(s)),
    ];
    void this.autopilot?.start();
    return () => {
      this.attached = false;
      for (const off of offs) off();
      this.autopilot?.stop();
    };
  }

  /** Install the rects of the current viewport (keyboard geometry and Start target). */
  setLayout(geometry: KeyboardGeometry, startRect: Rect): void {
    const first = this.geometry === null;
    this.geometry = geometry;
    this.startRect = startRect;
    // The simulated hand starts at rest on the (non-dwellable) text panel.
    if (first) this.autopilot?.placeAt(rectCenter(geometry.textPanel));
    this.installTargets();
  }

  setHandlers(handlers: TypingSessionHandlers): void {
    this.handlers = handlers;
  }

  setParams(params: Partial<TypingSessionParams>): void {
    this.params = { ...this.params, ...params };
  }

  setDwell(dwell: DwellConfig): void {
    this.engine.setConfig(dwell);
  }

  /** One animation frame: advance the autopilot, feed the latest sample, tick the engine. */
  frame(now: number): void {
    if (this.params.paused || this.phaseValue === 'done' || !this.geometry) return;
    this.autopilot?.step(now);
    const s = this.pointer.latest();
    if (s) this.engine.feed(s);
    this.engine.tick(now);
  }

  /** LLM decoder fallbacks during this session, or null for other decoders. */
  fallbacks(): FallbackReport | null {
    if (!(this.decoder instanceof LLMDecoder)) return null;
    const stats = this.decoder.stats();
    return { count: stats.fallbacks - this.fallbackBaseline, lastError: stats.lastError };
  }

  // -------------------------------------------------------------------------

  private installTargets(): void {
    if (!this.geometry || !this.startRect) return;
    if (this.phaseValue === 'gate') this.engine.setTargets([startTargetSpec(this.startRect)]);
    else if (this.phaseValue === 'typing') this.engine.setTargets(this.keyboardTargets(this.geometry));
  }

  /** The keyboard targets, with the key under a resting pointer disabled (see the file comment). */
  private keyboardTargets(geometry: KeyboardGeometry): DwellTargetSpec[] {
    const targets = buildTargets(geometry);
    if (!this.keyboardShown) {
      this.keyboardShown = true;
      const s = this.pointer.latest();
      this.restingOn = (s && targets.find((t) => t.enabled && contains(t.rect, s))?.id) ?? null;
    }
    return this.restingOn === null ? targets : targets.map((t) => (t.id === this.restingOn ? { ...t, enabled: false } : t));
  }

  /** Re-enable the resting key once a valid sample lies outside it. */
  private releaseRestingKey(s: PointerSample): void {
    const rect = this.engine.targetSpecs().find((t) => t.id === this.restingOn)?.rect;
    if (!s.valid || (rect && contains(rect, s))) return;
    this.restingOn = null;
    this.installTargets();
  }

  private onDwell(ev: DwellEvent): void {
    if (ev.type === 'select') this.autopilot?.noteSelection(ev.t);
    if (ev.targetId !== START_TARGET_ID || this.phaseValue !== 'gate') return;
    if (ev.type === 'enter') this.drift.enter(this.engine.progress(START_TARGET_ID) > 0);
    else if (ev.type === 'exit') this.drift.exit();
    else this.completeGate();
  }

  private onSample(s: PointerSample): void {
    // Nothing is collected or logged while paused. The engine is not ticked then, so the Start
    // target stays active, and samples from the pause (the participant looking at the pause menu)
    // would otherwise enter the drift median.
    if (this.params.paused) return;
    if (this.phaseValue === 'gate') {
      this.drift.add(s);
    } else if (this.phaseValue === 'typing') {
      if (this.restingOn !== null) this.releaseRestingKey(s);
      if (this.params.logPointer) this.logger?.logPointer?.(s);
    }
  }

  private completeGate(): void {
    const { display, driftThresholdDeg } = this.params;
    const pointer = this.pointer;
    const drift = measureDrift(this.drift.samples(), rectCenter(this.startRect!), display, driftThresholdDeg, pointer.kind !== 'mouse');
    if (drift.applied) pointer.applyOffset(-drift.dx, -drift.dy);
    this.handlers.onStartSelected?.();
    this.handlers.onGateComplete?.(drift);
    this.setPhase('typing');
  }

  private finish(text: string): void {
    this.setPhase('done');
    this.handlers.onDone?.(text);
  }

  private setPhase(phase: SurfacePhase): void {
    this.phaseValue = phase;
    this.version++;
    this.installTargets();
    this.handlers.onPhase?.(phase);
  }

  private autopilotView(): AutopilotView {
    const g = this.geometry!;
    return {
      phase: this.phaseValue,
      state: this.composer.state(),
      version: this.version,
      rects: { start: this.phaseValue === 'gate' ? this.startRect : null, letters: g.letters, controls: g.controls },
    };
  }
}
