import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelKind, LogEvent, Point, PointerSample } from '../core/types.ts';
import { pxToDeg } from '../core/units.ts';
import { createDecoder } from '../decoder/createDecoder.ts';
import { ACD3, makeLexiconJSON } from '../decoder/fixtures.ts';
import { Lexicon } from '../decoder/lexicon.ts';
import { createFakeDecoder } from '../dev/fakeDecoder.ts';
import { DEFAULT_DWELL_CONFIG } from '../dwell/DwellEngine.ts';
import { BaseSource } from '../input/sourceBase.ts';
import { computeKeyboardGeometry, letterTargetId } from '../keyboard/geometry.ts';
import { getLayout } from '../keyboard/layouts.ts';
import { mulberry32 } from '../study/rng.ts';
import { START_TARGET_ID, rectCenter, startTargetRect, type DriftMeasurement } from './startGate.ts';
import { TypingSession, surfaceDwellConfig, type SurfaceLogger, type TypingSessionOptions } from './typingSession.ts';

class FakeSource extends BaseSource {
  readonly kind: ChannelKind;
  readonly offsets: [number, number][] = [];
  constructor(kind: ChannelKind) {
    super();
    this.kind = kind;
  }
  async start(): Promise<void> {}
  stop(): void {}
  applyOffset(dx: number, dy: number): void {
    this.offsets.push([dx, dy]);
  }
  info(): Record<string, unknown> {
    return {};
  }
  emit(p: Point, t: number, valid = true): void {
    this.emitSample({ x: p.x, y: p.y, t, valid });
  }
}

class RecordingLogger implements SurfaceLogger {
  readonly events: LogEvent[] = [];
  readonly pointer: PointerSample[] = [];
  t = 0;
  log(type: string, data: Record<string, unknown> = {}): void {
    this.events.push({ ...data, t: this.t, type });
  }
  logPointer(s: PointerSample): void {
    this.pointer.push(s);
  }
  types(): string[] {
    return this.events.map((e) => e.type);
  }
}

const DISPLAY = { pxPerCm: 40, viewingDistanceCm: 60 };
const LAYOUT = getLayout('acd-5');
const REGION = { x: 0, y: 0, w: 1600, h: 1000 };
const GEOMETRY = computeKeyboardGeometry(REGION, 5, {}, DISPLAY);
const START_RECT = startTargetRect(REGION, GEOMETRY.textPanel, DISPLAY);
const START = rectCenter(START_RECT);
const DWELL = surfaceDwellConfig({ ...DEFAULT_DWELL_CONFIG, dwellMs: 300 }, DISPLAY);

let src: FakeSource;
let logger: RecordingLogger;
let now: number;

beforeEach(() => {
  vi.useFakeTimers();
  now = 0;
});
afterEach(() => vi.useRealTimers());

/** `restAt`: where the pointer already rests when the session is created (e.g. on Done after the previous text). */
function makeSession(over: Partial<TypingSessionOptions> = {}, kind: ChannelKind = 'head', restAt?: Point) {
  src = new FakeSource(kind);
  if (restAt) src.emit(restAt, now);
  logger = new RecordingLogger();
  const session = new TypingSession({
    source: src,
    decoder: createFakeDecoder(LAYOUT, { latencyMs: 5 }),
    dwell: DWELL,
    logger,
    phrase: 'hello world',
    startGate: true,
    ...over,
  });
  session.setParams({ display: DISPLAY, driftThresholdDeg: 1, logPointer: true });
  session.setLayout(GEOMETRY, START_RECT);
  const detach = session.attach();
  return { session, detach };
}

/** Hold the pointer at `p` for `ms`, one 16 ms frame at a time. */
async function hold(session: TypingSession, p: Point, ms: number, valid = true): Promise<void> {
  for (const end = now + ms; now < end; now += 16) {
    logger.t = now;
    src.emit(p, now, valid);
    session.frame(now);
    await vi.advanceTimersByTimeAsync(16);
  }
}

const keyCenter = (i: number) => rectCenter(GEOMETRY.letters[i]);
const targetIds = (s: TypingSession) => s.engine.targetSpecs().map((t) => t.id);

describe('start gate', () => {
  it('shows only the Start target, then measures, applies and reports drift before activating the keyboard', async () => {
    const { session } = makeSession();
    expect(session.phase).toBe('gate');
    expect(targetIds(session)).toEqual([START_TARGET_ID]);

    const seen: { drift: DriftMeasurement; phase: string; targets: string[] }[] = [];
    session.setHandlers({
      onGateComplete: (drift) => seen.push({ drift, phase: session.phase, targets: targetIds(session) }),
    });
    // A head pointer resting 50 px right and 20 px above the centre of Start.
    await hold(session, { x: START.x + 50, y: START.y - 20 }, 700);

    expect(seen).toHaveLength(1);
    const { drift, phase, targets } = seen[0];
    expect(phase).toBe('gate'); // reported before the keyboard became active
    expect(targets).toEqual([START_TARGET_ID]);
    expect(drift.dx).toBeCloseTo(50);
    expect(drift.dy).toBeCloseTo(-20);
    expect(drift.distDeg).toBeCloseTo(pxToDeg(Math.hypot(50, 20), DISPLAY), 2);
    expect(drift.applied).toBe(true);
    expect(src.offsets).toEqual([[-50, 20]]);

    expect(session.phase).toBe('typing');
    expect(targetIds(session)).toContain(letterTargetId(0));
    expect(targetIds(session)).not.toContain(START_TARGET_ID);
  });

  it('does not apply drift below the threshold', async () => {
    const { session } = makeSession();
    let drift: DriftMeasurement | null = null;
    session.setHandlers({ onGateComplete: (d) => (drift = d) });
    await hold(session, { x: START.x + 5, y: START.y }, 700);
    expect(drift).toMatchObject({ dx: 5, dy: 0, applied: false });
    expect(src.offsets).toEqual([]);
  });

  it('never applies drift to the mouse', async () => {
    const { session } = makeSession({}, 'mouse');
    let drift: DriftMeasurement | null = null;
    session.setHandlers({ onGateComplete: (d) => (drift = d) });
    await hold(session, { x: START.x + 50, y: START.y - 20 }, 700);
    expect(drift).toMatchObject({ dx: 50, dy: -20, applied: false });
    expect(src.offsets).toEqual([]);
  });

  it('logs nothing for the Start dwell and no pointer samples before the keyboard is active', async () => {
    const { session } = makeSession();
    let gateT = -1;
    session.setHandlers({ onGateComplete: () => (gateT = now) });
    await hold(session, START, 700);
    expect(session.phase).toBe('typing');
    expect(logger.events.filter((e) => e.type === 'dwell')).toEqual([]);
    expect(logger.pointer.length).toBeGreaterThan(0);
    expect(logger.pointer.every((s) => s.t > gateT)).toBe(true);

    await hold(session, keyCenter(1), 600);
    expect(logger.pointer.length).toBeGreaterThan(0);
    const dwell = logger.events.filter((e) => e.type === 'dwell');
    expect(dwell.map((e) => e.role)).toContain('letter');
    expect(dwell.every((e) => e.role !== 'ui')).toBe(true);
    expect(logger.types()).toContain('key');
  });

  it('leaves samples from a pause out of the drift (the Start target stays active meanwhile)', async () => {
    const { session } = makeSession();
    let drift: DriftMeasurement | null = null;
    session.setHandlers({ onGateComplete: (d) => (drift = d) });
    await hold(session, START, 300); // part of the dwell
    session.setParams({ paused: true });
    await hold(session, { x: START.x + 40, y: START.y + 40 }, 1500); // looking at the pause menu
    session.setParams({ paused: false });
    await hold(session, START, 700);
    expect(drift).toMatchObject({ dx: 0, dy: 0, applied: false });
    expect(src.offsets).toEqual([]);
  });

  it('starts typing at once without a gate', () => {
    const { session } = makeSession({ startGate: false });
    expect(session.phase).toBe('typing');
    expect(targetIds(session)).toContain('ctl-done');
  });
});

describe('typing', () => {
  it('makes no progress and logs no pointer samples while paused, and resumes', async () => {
    const { session } = makeSession({ startGate: false });
    session.setParams({ paused: true });
    await hold(session, keyCenter(0), 1000);
    expect(session.engine.progress(letterTargetId(0))).toBe(0);
    expect(logger.types()).not.toContain('key');
    expect(logger.pointer).toEqual([]);

    session.setParams({ paused: false });
    await hold(session, keyCenter(0), 600);
    expect(logger.types()).toContain('key');
  });

  it('does not log pointer samples unless asked', async () => {
    const { session } = makeSession({ startGate: false });
    session.setParams({ logPointer: false });
    await hold(session, keyCenter(0), 300);
    expect(logger.pointer).toEqual([]);
  });

  it('reports done once, then stops driving the engine', async () => {
    const { session } = makeSession({ startGate: false });
    const done = vi.fn();
    const phases: string[] = [];
    session.setHandlers({ onDone: done, onPhase: (p) => phases.push(p) });
    await session.composer.pressKey(1); // "he" = [1, 1] under acd-5
    await session.composer.pressKey(1);
    await vi.advanceTimersByTimeAsync(50);
    await session.composer.done();
    expect(done).toHaveBeenCalledExactlyOnceWith('he');
    expect(phases).toEqual(['done']);
    expect(session.phase).toBe('done');

    const before = logger.events.length;
    await hold(session, keyCenter(0), 1000);
    expect(logger.events.length).toBe(before);
  });

  it('detach() unsubscribes everything', async () => {
    const { session, detach } = makeSession({ startGate: false });
    detach();
    await hold(session, keyCenter(0), 600);
    expect(logger.types()).not.toContain('dwell');
    expect(logger.pointer).toEqual([]);
  });

  it('does not select the key a resting pointer is on when the keyboard appears, until the pointer has left it', async () => {
    // Free typing: the next text's keyboard appears under a pointer still resting on Done. Without
    // the guard it selected Done (an empty text) every 2 dwell times, with a click each time.
    const doneKey = rectCenter(GEOMETRY.controls.done);
    const { session } = makeSession({ startGate: false }, 'head', doneKey);
    const onDone = vi.fn();
    session.setHandlers({ onDone });
    await hold(session, doneKey, 3000);
    expect(onDone).not.toHaveBeenCalled();
    expect(logger.types()).not.toContain('dwell');

    // Invalid samples (tracking lost) at the same place do not count as leaving.
    await hold(session, doneKey, 200, false);
    await hold(session, doneKey, 1000);
    expect(onDone).not.toHaveBeenCalled();

    await hold(session, keyCenter(0), 50); // leaves Done (too briefly to lock on to the letter)
    await hold(session, doneKey, 150 + 2 * DWELL.dwellMs + 100); // lock-on, then Done's double dwell
    expect(onDone).toHaveBeenCalledExactlyOnceWith('');
  });

  it('keeps the resting-pointer guard on its key across a layout change', async () => {
    const { session } = makeSession({ startGate: false }, 'head', keyCenter(2));
    session.setLayout(GEOMETRY, START_RECT); // e.g. a window resize
    await hold(session, keyCenter(2), 1500);
    expect(logger.types()).not.toContain('key');
    await hold(session, keyCenter(1), 50);
    await hold(session, keyCenter(2), 150 + DWELL.dwellMs + 50);
    expect(logger.events.filter((e) => e.type === 'key').map((e) => e.group)).toEqual([2]);
  });

  it('logs nothing that settles after detach (a decode and a queued Done of a skipped trial)', async () => {
    const { session, detach } = makeSession({ startGate: false, decoder: createFakeDecoder(LAYOUT, { latencyMs: 500 }) });
    const done = vi.fn();
    session.setHandlers({ onDone: done });
    void session.composer.pressKey(1);
    void session.composer.done(); // waits for the slow decode
    await vi.advanceTimersByTimeAsync(10);
    expect(logger.types()).toEqual(['key']);

    detach(); // the experimenter skipped the trial: the surface unmounts
    await vi.advanceTimersByTimeAsync(1000);
    expect(logger.types()).toEqual(['key']); // no late decode, accept or done
    expect(done).not.toHaveBeenCalled();
  });
});

describe('autopilot', () => {
  it('types the phrase through the gate without touching the real source', async () => {
    const { session } = makeSession({ autopilot: true, random: mulberry32(3) });
    const done = vi.fn();
    let drift: DriftMeasurement | null = null;
    session.setHandlers({ onDone: done, onGateComplete: (d) => (drift = d) });
    for (; now < 120_000 && done.mock.calls.length === 0; now += 16) {
      logger.t = now;
      session.frame(now);
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(done).toHaveBeenCalledExactlyOnceWith('hello world');
    expect(drift).toMatchObject({ applied: false });
    expect(src.latest()).toBeNull();
    expect(src.offsets).toEqual([]);
    expect(logger.pointer.length).toBeGreaterThan(0); // the simulated pointer is logged
    expect(session.pointer).toBe(session.autopilot);
  });
});

describe('LLM fallbacks', () => {
  it('counts fallbacks since the session started', async () => {
    const lexicon = Lexicon.fromJSON(makeLexiconJSON());
    const failing = { score: () => Promise.reject(new Error('server down')) };
    const decoder = createDecoder('llm', ACD3, lexicon, { scorer: failing, timeoutMs: 50 });
    await decoder.decode({ context: [], keys: [1, 0] }); // one fallback before the session
    const { session } = makeSession({ decoder, startGate: false });
    expect(session.fallbacks()).toEqual({ count: 0, lastError: 'server down' });
    await session.composer.pressKey(1); // [1, 0]: of, he, if
    await session.composer.pressKey(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(session.fallbacks()?.count).toBe(1);

    const ngram = makeSession({ startGate: false }).session;
    expect(ngram.fallbacks()).toBeNull();
  });
});
