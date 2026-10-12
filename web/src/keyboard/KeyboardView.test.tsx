// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Emitter } from '../core/emitter.ts';
import type { DwellEvent } from '../core/types.ts';
import { createFakeDecoder } from '../dev/fakeDecoder.ts';
import type { Sounds } from '../dwell/sounds.ts';
import { Composer } from './Composer.ts';
import { keyFontSizes } from './display.ts';
import { CONTROL_NAMES, computeKeyboardGeometry, controlTargetId, letterTargetId } from './geometry.ts';
import { KeyboardView } from './KeyboardView.tsx';
import { getLayout } from './layouts.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The read side of a DwellEngine, set directly by the test. */
class FakeEngine {
  readonly progresses = new Map<string, number>();
  active: string | null = null;
  lock: string | null = null;
  readonly events = new Emitter<DwellEvent>();
  progress = (id: string) => this.progresses.get(id) ?? 0;
  activeId = () => this.active;
  lockOnId = () => this.lock;
  onEvent = (cb: (ev: DwellEvent) => void) => this.events.on(cb);
}

const T9 = getLayout('t9-8');
const code = (word: string) => [...word].map((ch) => T9.groups.findIndex((g) => g.includes(ch)));
const REGION = { x: 0, y: 40, w: 1280, h: 680 };

let frames = new Map<number, FrameRequestCallback>();
let nextHandle = 1;
/** Run the animation-frame callbacks queued so far. */
const frame = (t: number) => {
  const run = [...frames.values()];
  frames = new Map();
  run.forEach((cb) => cb(t));
};

let container: HTMLDivElement;
let root: Root;
let engine: FakeEngine;
let composer: Composer;
let sounds: { click: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(nextHandle, cb);
    return nextHandle++;
  });
  vi.stubGlobal('cancelAnimationFrame', (h: number) => frames.delete(h));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  engine = new FakeEngine();
  composer = new Composer({
    decoder: createFakeDecoder(T9, { latencyMs: 0, words: ['he', 'if', 'hello', 'good', 'home'] }),
  });
  sounds = { click: vi.fn(), error: vi.fn() };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const geometry = computeKeyboardGeometry(REGION, 8);
const el = (id: string) => container.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const text = (selector: string) => container.querySelector(selector)?.textContent ?? null;

function render(phrase: string | null = null) {
  act(() =>
    root.render(
      <KeyboardView
        geometry={geometry}
        layout={T9}
        engine={engine}
        composer={composer}
        phrase={phrase}
        sounds={sounds as unknown as Sounds}
      />,
    ),
  );
}

/** Run a composer action and let the fake decoder's setTimeout(0) results land. */
async function settle(action: () => Promise<unknown>) {
  await act(async () => {
    await action();
    await new Promise((r) => setTimeout(r, 5));
  });
}

describe('KeyboardView', () => {
  it('places every key at its geometry rect, relative to a root at the region', () => {
    render();
    const rootEl = container.querySelector<HTMLElement>('.fk-keyboard')!;
    expect([rootEl.style.left, rootEl.style.top, rootEl.style.width, rootEl.style.height]).toEqual(['0px', '40px', '1280px', '680px']);
    const fonts = keyFontSizes(geometry, T9);
    expect(rootEl.style.getPropertyValue('--fk-control-sub-font')).toBe(`${fonts.controlSub}px`);
    expect(rootEl.style.getPropertyValue('--fk-letter-font')).toBe(`${fonts.letter}px`);
    geometry.letters.forEach((r, i) => {
      const key = el(letterTargetId(i));
      expect([key.style.left, key.style.top, key.style.width]).toEqual([`${r.x}px`, `${r.y - 40}px`, `${r.w}px`]);
      expect(key.textContent).toBe(T9.groups[i]);
    });
    for (const name of CONTROL_NAMES) expect(el(controlTargetId(name)).style.top).toBe(`${geometry.controls[name].y - 40}px`);
  });

  it('writes --progress and the dwell state to the DOM every frame', () => {
    render();
    engine.progresses.set('letter-2', 0.5);
    engine.progresses.set('letter-6', 0.25); // remembered progress of a key the pointer left
    engine.active = 'letter-2';
    engine.lock = 'ctl-next';
    frame(16);
    expect(el('letter-2').style.getPropertyValue('--progress')).toBe('0.500');
    expect(el('letter-6').style.getPropertyValue('--progress')).toBe('0.250');
    expect(el('letter-2').dataset.dwell).toBe('active');
    expect(el('ctl-next').dataset.dwell).toBe('lock');
    expect(el('letter-0').dataset.dwell).toBe('idle');
    engine.active = null;
    engine.lock = null;
    engine.progresses.clear();
    frame(32);
    expect(el('letter-2').dataset.dwell).toBe('idle');
    expect(el('letter-2').style.getPropertyValue('--progress')).toBe('0.000');
  });

  it('clicks on selections of its own keys only', () => {
    render();
    engine.events.emit({ type: 'select', targetId: 'letter-0', role: 'letter', index: 0, t: 0, repeat: false });
    engine.events.emit({ type: 'enter', targetId: 'letter-1', role: 'letter', index: 1, t: 0 });
    engine.events.emit({ type: 'select', targetId: 'start', role: 'ui', t: 0, repeat: false });
    expect(sounds.click).toHaveBeenCalledTimes(1);
  });

  it('shows the candidate, the n-best list and the Next position, and dims controls that would no-op', async () => {
    render('he is here');
    expect(text('.fk-text__phrase')).toBe('he is here');
    const available = () => CONTROL_NAMES.map((n) => el(controlTargetId(n)).dataset.available);
    expect(available()).toEqual(['false', 'false', 'false', 'true']); // delete, accept, next, done

    for (const g of code('he')) await settle(() => composer.pressKey(g));
    expect(text('.fk-word--cand')).toBe('he');
    expect([...container.querySelectorAll('.fk-nbest__item')].map((e) => e.textContent)).toEqual(['he', 'if']);
    expect(text('.fk-nbest__item--sel')).toBe('he');
    expect(text('.fk-key--next .fk-key__sub')).toBe('1/2');
    expect(available()).toEqual(['true', 'true', 'true', 'true']);

    await settle(() => composer.next());
    expect(text('.fk-word--cand')).toBe('if');
    expect(text('.fk-key--next .fk-key__sub')).toBe('2/2');

    await settle(() => composer.accept());
    expect(text('.fk-text__line')).toBe('if ');
    expect(available()).toEqual(['true', 'false', 'false', 'true']);
  });

  it('shows a grey stem for a prefix, and a red "?" plus the error tone for an invalid code', async () => {
    render();
    for (const g of code('hel')) await settle(() => composer.pressKey(g));
    expect(text('.fk-word--stem')).toBe('hel');
    await settle(() => composer.pressKey(0)); // "hel" + abc: no word
    expect(container.querySelector('.fk-word--invalid .fk-word__q')?.textContent).toBe('?');
    expect([...container.querySelectorAll('.fk-glyph')].map((e) => e.textContent)).toEqual(['ghi', 'def', 'jkl', 'abc']);
    await settle(() => composer.accept());
    expect(sounds.error).toHaveBeenCalledTimes(1);
  });
});
