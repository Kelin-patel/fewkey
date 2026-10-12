// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelKind, Point } from '../core/types.ts';
import { createDecoder } from '../decoder/createDecoder.ts';
import { ACD3, makeLexiconJSON } from '../decoder/fixtures.ts';
import { Lexicon } from '../decoder/lexicon.ts';
import { createFakeDecoder } from '../dev/fakeDecoder.ts';
import { DEFAULT_DWELL_CONFIG } from '../dwell/DwellEngine.ts';
import { BaseSource } from '../input/sourceBase.ts';
import { computeKeyboardGeometry } from '../keyboard/geometry.ts';
import { getLayout } from '../keyboard/layouts.ts';
import { rectCenter, startTargetRect, type DriftMeasurement } from './startGate.ts';
import { TypingSurface, type TypingSurfaceHandles, type TypingSurfaceProps } from './TypingSurface.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSource extends BaseSource {
  readonly kind: ChannelKind = 'head';
  readonly offsets: [number, number][] = [];
  async start(): Promise<void> {}
  stop(): void {}
  applyOffset(dx: number, dy: number): void {
    this.offsets.push([dx, dy]);
  }
  info(): Record<string, unknown> {
    return {};
  }
  emit(p: Point, t: number): void {
    this.emitSample({ x: p.x, y: p.y, t, valid: true });
  }
}

const DISPLAY = { pxPerCm: 40, viewingDistanceCm: 60 };
const LAYOUT = getLayout('acd-5');
const DWELL = { ...DEFAULT_DWELL_CONFIG, dwellMs: 300 };
const PHRASE = 'hello world';

let frames = new Map<number, FrameRequestCallback>();
let nextHandle = 1;
let container: HTMLDivElement;
let root: Root;
let source: FakeSource;

/** Run the animation-frame callbacks queued so far. */
const frame = (t: number) => {
  const run = [...frames.values()];
  frames = new Map();
  run.forEach((cb) => cb(t));
};

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(nextHandle, cb);
    return nextHandle++;
  });
  vi.stubGlobal('cancelAnimationFrame', (h: number) => frames.delete(h));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  source = new FakeSource();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(over: Partial<TypingSurfaceProps> = {}) {
  const props: TypingSurfaceProps = {
    source,
    layout: LAYOUT,
    decoder: createFakeDecoder(LAYOUT, { latencyMs: 0 }),
    dwell: DWELL,
    display: DISPLAY,
    phrase: PHRASE,
    showCursor: true,
    sound: false,
    startGate: true,
    driftThresholdDeg: 1,
    onDone: () => undefined,
    ...over,
  };
  act(() => root.render(<TypingSurface {...props} />));
  return props;
}

/** The Start target's centre for the jsdom window (1024 × 768). */
function startCenter(): Point {
  const g = computeKeyboardGeometry({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }, 5, undefined, DISPLAY);
  return rectCenter(startTargetRect(g.viewport, g.textPanel, DISPLAY));
}

function hold(p: Point, fromT: number, ms: number): number {
  let t = fromT;
  for (; t < fromT + ms; t += 16) {
    act(() => {
      source.emit(p, t);
      frame(t);
    });
  }
  return t;
}

describe('TypingSurface', () => {
  it('shows the phrase and Start first, then the keyboard after the gate', () => {
    const seen: { drift: DriftMeasurement; keyboardShown: boolean }[] = [];
    let handles: TypingSurfaceHandles | null = null;
    render({
      onGateComplete: (drift) => seen.push({ drift, keyboardShown: container.querySelector('.fk-keyboard') !== null }),
      onReady: (h) => (handles = h),
    });
    expect(container.querySelector('.fk-gate__phrase')?.textContent).toBe(PHRASE);
    expect(container.querySelector('.fk-gate__target')).not.toBeNull();
    expect(container.querySelector('.fk-keyboard')).toBeNull();
    expect(handles).not.toBeNull();

    const c = startCenter();
    hold({ x: c.x + 30, y: c.y + 10 }, 0, 700);

    expect(seen).toHaveLength(1);
    expect(seen[0].keyboardShown).toBe(false); // reported before the keyboard appeared
    expect(seen[0].drift).toMatchObject({ dx: 30, dy: 10 });
    expect(container.querySelector('.fk-gate')).toBeNull();
    expect(container.querySelector('.fk-keyboard')).not.toBeNull();
    expect(container.querySelector('.fk-text__phrase')?.textContent).toBe(PHRASE);
  });

  it('starts with the keyboard without a gate, and dims while paused', () => {
    const props = render({ startGate: false, phrase: null });
    expect(container.querySelector('.fk-keyboard')).not.toBeNull();
    expect(container.querySelector('.fk-surface__paused')).toBeNull();
    act(() => root.render(<TypingSurface {...props} paused />));
    expect(container.querySelector('.fk-surface__paused')?.textContent).toBe('Paused');
  });

  it('free typing: the next text’s surface ignores Done while the pointer still rests on it (regression: empty Dones every 2 dwells)', async () => {
    // FreeTypingTexts remounts the surface (a new key) after every Done, with the same source.
    const texts: string[] = [];
    const decoder = createFakeDecoder(LAYOUT, { latencyMs: 0 });
    function Texts() {
      const [index, setIndex] = useState(0);
      return (
        <TypingSurface
          key={index}
          source={source}
          layout={LAYOUT}
          decoder={decoder}
          dwell={DWELL}
          display={DISPLAY}
          showCursor
          sound={false}
          onDone={(text) => {
            texts.push(text);
            setIndex((i) => i + 1);
          }}
        />
      );
    }
    act(() => root.render(<Texts />));
    const g = computeKeyboardGeometry({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }, 5, undefined, DISPLAY);
    const done = rectCenter(g.controls.done);
    const away = rectCenter(g.textPanel); // not dwellable
    const doneMs = DWELL.lockOnMs + 2 * DWELL.dwellMs + 100; // lock-on + Done's double dwell

    // Composer actions settle asynchronously: flush them after every frame.
    let t = 0;
    const holdAsync = async (p: Point, ms: number) => {
      for (const end = t + ms; t < end; t += 16) {
        await act(async () => {
          source.emit(p, t);
          frame(t);
        });
      }
    };

    await holdAsync(away, 100);
    await holdAsync(done, doneMs);
    expect(texts).toEqual(['']); // the next text's surface is now mounted under the resting pointer
    await holdAsync(done, 3000); // without the guard: another empty Done every ~2 dwells
    expect(texts).toEqual(['']);

    await holdAsync(away, 100); // leaving Done once re-enables it
    await holdAsync(done, doneMs);
    expect(texts).toEqual(['', '']);
  });

  it('rejects a decoder built for another layout', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render({ decoder: createFakeDecoder(getLayout('acd-3')) })).toThrow(/does not match/);
    quiet.mockRestore();
  });

  it('warns when the LLM decoder falls back to n-gram ranking', async () => {
    const failing = { score: () => Promise.reject(new Error('server down')) };
    const decoder = createDecoder('llm', ACD3, Lexicon.fromJSON(makeLexiconJSON()), { scorer: failing, timeoutMs: 20 });
    let handles: TypingSurfaceHandles | null = null;
    render({ layout: ACD3, decoder, startGate: false, phrase: null, onReady: (h) => (handles = h) });
    expect(container.querySelector('.fk-surface__warning')).toBeNull();
    await act(async () => {
      await handles!.composer.pressKey(1); // [1, 0]: of, he, if
      await handles!.composer.pressKey(0);
      await new Promise((r) => setTimeout(r, 60));
    });
    const warning = container.querySelector('.fk-surface__warning')?.textContent ?? '';
    expect(warning).toContain('LLM unavailable: 1 decode ranked by the n-gram model');
    expect(warning).toContain('server down');
    expect(container.querySelector('.fk-text__badge')).not.toBeNull(); // the text panel's own badge
  });

  it('reports fallbacks without naming the decoder when the warning is off (study blinding)', async () => {
    const failing = { score: () => Promise.reject(new Error('server down')) };
    const decoder = createDecoder('llm', ACD3, Lexicon.fromJSON(makeLexiconJSON()), { scorer: failing, timeoutMs: 20 });
    let handles: TypingSurfaceHandles | null = null;
    const onFallbacks = vi.fn();
    render({ layout: ACD3, decoder, startGate: false, phrase: null, fallbackWarning: false, onFallbacks, onReady: (h) => (handles = h) });
    await act(async () => {
      await handles!.composer.pressKey(1);
      await handles!.composer.pressKey(0);
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(onFallbacks).toHaveBeenCalledExactlyOnceWith({ count: 1, lastError: 'server down' });
    expect(container.querySelector('.fk-surface__warning')).toBeNull();
    expect(container.textContent).not.toContain('LLM');
  });
});
