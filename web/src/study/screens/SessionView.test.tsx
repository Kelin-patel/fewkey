// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../core/settings.ts';
import type { CalibrationPointResult, LogEvent } from '../../core/types.ts';
import { createFakeDecoder } from '../../dev/fakeDecoder.ts';
import type { CalibrationOutcome } from '../../input/calibratable.ts';
import { BaseSource } from '../../input/sourceBase.ts';
import { getLayout } from '../../keyboard/layouts.ts';
import { SessionLogger } from '../logger.ts';
import { generateSessionPlan } from '../protocol.ts';
import { conditionDetails } from '../runner/conditionConfig.ts';
import { SessionResources } from '../runner/resources.ts';
import { StudySession } from '../runner/session.ts';
import { NO_TEST_OPTIONS, protocolFor } from '../runner/setup.ts';
import { SessionView } from './SessionView.tsx';
import type { StudyRun } from './studyRun.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A mouse-like source that records starts and stops; `failWith` makes start() fail like a blocked camera. */
class FakePointer extends BaseSource {
  readonly kind = 'mouse' as const;
  starts = 0;
  stops = 0;
  failWith: string | null = null;
  async start(): Promise<void> {
    this.starts++;
    if (this.failWith) {
      this.setStatus('error', this.failWith);
      throw new Error('NotAllowedError');
    }
    this.setStatus('ready');
  }
  stop(): void {
    this.stops++;
    this.setStatus('idle');
  }
  applyOffset(): void {}
  info(): Record<string, unknown> {
    return { kind: 'mouse', fake: true };
  }
}

/** A FakePointer with the calibration protocol (input/calibratable.ts), so channel setup calibrates it. */
class FakeCalibratable extends FakePointer {
  readonly calls: string[] = [];
  beginCalibration(): void {
    this.calls.push('begin');
  }
  beginPoint(): void {}
  endPoint(): CalibrationPointResult {
    return { target: { x: 0, y: 0 }, mean: { x: 0, y: 0 }, n: 30, errPx: 0, sdPx: 0 };
  }
  async finishCalibration(): Promise<CalibrationOutcome> {
    return { ok: true, summary: {} };
  }
  cancelCalibration(): void {
    this.calls.push('cancel');
  }
  resetCalibration(): void {}
}

const PHRASES = Array.from({ length: 478 }, (_, i) => `the phrase ${i}`);
const TEST_OPTIONS = { ...NO_TEST_OPTIONS, reducedProtocol: true };
const PROTOCOL = protocolFor(TEST_OPTIONS);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // Animation frames are not run: no dwell progress happens unless a test drives it.
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function makeRun(failFirstSource: string | null = null, calibratable = false) {
  const plan = generateSessionPlan('TEST1', 1, 1, PHRASES, PROTOCOL);
  const logger = new SessionLogger({ sessionId: 'TEST1-S1-x', participantId: 'TEST1', session: 1 });
  const app = sanitizeSettings({ ...DEFAULT_SETTINGS, sound: { enabled: false, volume: 0 } });
  const session = new StudySession(
    {
      sessionId: 'TEST1-S1-x',
      participantId: 'TEST1',
      participantNumber: 1,
      session: 1,
      appVersion: '0.1.0',
      display: app.display,
      settings: { testMode: { reducedProtocol: true } },
      plan,
      warmupPerBlock: 0,
      testMode: true,
    },
    logger,
  );
  const sources: FakePointer[] = [];
  const resources = new SessionResources({
    createSource: () => {
      const s = calibratable ? new FakeCalibratable() : new FakePointer();
      if (sources.length === 0) s.failWith = failFirstSource;
      sources.push(s);
      return s;
    },
    prepareDecoder: async (c) => createFakeDecoder(getLayout(c.layoutId), { latencyMs: 0 }),
  });
  session.start({ wall: '2026-10-06T10:00:00.000Z', userAgent: 'jsdom', viewport: { w: 1024, h: 768 } });
  const condition = { protocol: PROTOCOL, display: app.display, geometryOptions: {} };
  const run: StudyRun = { session, resources, config: { app, protocol: PROTOCOL, testOptions: TEST_OPTIONS, geometryOptions: {}, condition } };
  return { run, session, logger, sources };
}

const types = (events: LogEvent[]) => events.map((e) => e.type);
const text = () => container.textContent ?? '';
const press = (key: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
const settle = () => act(async () => {});

function button(label: string): HTMLButtonElement {
  const b = [...container.querySelectorAll('button')].find((el) => el.textContent?.trim().startsWith(label));
  if (!b) throw new Error(`no button "${label}" in: ${text()}`);
  return b;
}
const click = (label: string) => act(() => button(label).click());

describe('SessionView', () => {
  it('walks block intro → pointer check → condition intro → trial, pauses, and ends early', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('connection refused'))); // the LLM server is down
    const { run, logger, sources } = makeRun();
    act(() => root.render(<SessionView run={run} onFinish={() => undefined} />));
    expect(text()).toContain('Block 1 of 3');

    press(' '); // Space continues the block intro
    await settle(); // the source starts
    expect(text()).toContain('Pointer check');
    expect(sources[0].starts).toBe(1);

    click('Continue');
    await settle(); // the fake decoder is prepared
    expect(text()).toContain('Keys');
    // The first condition uses the LLM: the experimenter is told the server is down, without naming it.
    expect(run.session.snapshot().step).toMatchObject({ cell: { condition: { decoder: 'llm' } } });
    await act(() => new Promise((r) => setTimeout(r, 20))); // the health check fails
    expect(text()).toContain('The decoder server is not ready');
    expect(text()).not.toContain('LLM');
    click('Continue'); // the (clickable) dwell Continue target

    const trial = run.session.snapshot().step;
    expect(trial.kind).toBe('trial');
    if (trial.kind !== 'trial') return;
    expect(container.querySelector('.fk-gate__phrase')?.textContent).toBe(trial.trial.phrase);
    expect(container.querySelector('.fk-trialbar')?.textContent).toContain('Phrase 1 of 18');
    expect(types(logger.events())).toEqual(['session_start', 'block_start', 'source_info', 'condition_start']);
    expect(logger.events()[3]).toMatchObject(conditionDetails(trial.cell.condition, { w: 1024, h: 768 }, run.config.condition));

    press('Escape');
    expect(container.querySelector('.fk-pause')?.textContent).toContain('Paused by the experimenter');
    press('Escape'); // Esc in the pause menu resumes
    expect(container.querySelector('.fk-pause')).toBeNull();
    expect(types(logger.events()).slice(-2)).toEqual(['pause', 'resume']);

    press('Escape');
    click('End session…');
    expect(text()).toContain('End the session?');
    click('End session');
    expect(text()).toContain('Session ended early');
    expect(logger.events().at(-1)).toMatchObject({ type: 'session_end', summary: { endedEarly: true } });
    expect(sources[0].stops).toBeGreaterThanOrEqual(1); // released at the summary

    // The participant may still see the summary: decoders by their blind labels until revealed.
    expect(text()).not.toMatch(/LLM|n-gram/);
    click('Show decoder names');
    expect(text()).toMatch(/\((LLM|n-gram)\)/);
  });

  it('camera blocked: the readable error, Try again, and Skip block on to the next block', async () => {
    const { run, logger, sources } = makeRun('Camera access was denied. Allow the camera and try again.');
    act(() => root.render(<SessionView run={run} onFinish={() => undefined} />));
    press(' ');
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Camera access was denied. Allow the camera and try again.');
    click('Try again');
    await settle();
    expect(sources[0].starts).toBe(2);
    expect(text()).toContain('could not start');

    press('Escape');
    click('Skip block…');
    expect(text()).toContain('The 6 remaining phrases of block 1 are skipped');
    click('Skip block');
    expect(text()).toContain('Block 2 of 3');
    expect(types(logger.events()).slice(-2)).toEqual(['skip_block', 'block_start']);
    expect(logger.events().at(-2)).toMatchObject({ step: 'channel_setup', blockIndex: 0, skippedTrials: 6 });
    expect(run.session.snapshot().progress).toMatchObject({ skipped: 6, trialsDone: 6 });
  });

  it('pauses when fullscreen is left at any step (the browser keeps Esc there)', () => {
    const { run, logger } = makeRun();
    act(() => root.render(<SessionView run={run} onFinish={() => undefined} />));
    act(() => void document.dispatchEvent(new Event('fullscreenchange')));
    expect(container.querySelector('.fk-pause')?.textContent).toContain('Fullscreen was left');
    expect(logger.events().at(-1)).toMatchObject({ type: 'pause', reason: 'fullscreen_exit', step: 'block_intro' });
  });

  it('keeps Esc for the pause menu in fullscreen with the Keyboard Lock API, and releases it at the summary', () => {
    const lock = vi.fn(async (_codes?: string[]) => undefined);
    const unlock = vi.fn();
    Object.defineProperty(navigator, 'keyboard', { configurable: true, value: { lock, unlock } });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => document.documentElement });
    try {
      const { run, logger } = makeRun();
      act(() => root.render(<SessionView run={run} onFinish={() => undefined} />)); // Start entered fullscreen
      expect(lock).toHaveBeenCalledExactlyOnceWith(['Escape']);

      press('Escape'); // reaches the page in fullscreen now
      expect(container.querySelector('.fk-pause')?.textContent).toContain('Paused by the experimenter');
      // Holding Esc (how Chrome leaves a keyboard-locked fullscreen) auto-repeats the key: the
      // repeats must not resume the menu the first press opened.
      for (let i = 0; i < 3; i++) {
        act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true })));
      }
      expect(container.querySelector('.fk-pause')).not.toBeNull();
      expect(types(logger.events()).at(-1)).toBe('pause');
      expect(unlock).not.toHaveBeenCalled(); // still locked while paused
      click('End session…');
      click('End session');
      expect(text()).toContain('Session ended early');
      expect(unlock).toHaveBeenCalledTimes(1); // Esc leaves fullscreen normally at the summary
      expect(types(logger.events()).slice(-2)).toEqual(['pause', 'session_end']);
    } finally {
      Reflect.deleteProperty(navigator, 'keyboard');
      Reflect.deleteProperty(document, 'fullscreenElement');
    }
  });

  it('stops a calibration while paused and starts it over on resume', async () => {
    const { run, sources } = makeRun(null, true);
    act(() => root.render(<SessionView run={run} onFinish={() => undefined} />));
    press(' ');
    await settle();
    click('Start calibration');
    expect(container.querySelector('.fk-cal-overlay')).not.toBeNull();
    press(' '); // skip the intro countdown: the calibration run begins
    await settle();
    const source = sources[0] as FakeCalibratable;
    expect(source.calls).toEqual(['begin']);

    act(() => void document.dispatchEvent(new Event('fullscreenchange'))); // e.g. Esc left fullscreen
    expect(container.querySelector('.fk-cal-overlay')).toBeNull();
    expect(source.calls).toEqual(['begin', 'cancel']);
    expect(text()).toContain('Calibration stopped');

    press('Escape'); // resume
    expect(container.querySelector('.fk-cal-overlay')).not.toBeNull(); // a new run, from its intro
    expect(container.querySelector('.fk-pause')).toBeNull();
  });

  it('keeps the study on screen when the hash changes mid-session (Back button) and pauses', async () => {
    const tick = () => act(() => new Promise((r) => setTimeout(r, 0))); // jsdom navigates in tasks
    window.location.hash = '#/';
    await tick();
    window.location.hash = '#/study';
    await tick();
    // The app's router: a hashchange listener on window registered before the session view.
    const routerSaw: string[] = [];
    const router = () => routerSaw.push(window.location.hash);
    window.addEventListener('hashchange', router);
    try {
      const { run, logger } = makeRun();
      act(() => root.render(<SessionView run={run} onFinish={() => undefined} />));
      history.back(); // to '#/'
      await tick();
      await tick();
      expect(window.location.hash).toBe('#/study');
      expect(routerSaw.length).toBeGreaterThan(0);
      expect(routerSaw.every((h) => h === '#/study')).toBe(true); // the router never saw '#/'
      expect(container.querySelector('.fk-pause')?.textContent).toContain('Leaving the study page was blocked');
      expect(logger.events().at(-1)).toMatchObject({ type: 'pause', reason: 'navigation' });
    } finally {
      window.removeEventListener('hashchange', router);
    }
  });

  it('TLX: Continue needs all six scales; a click on the middle of a scale counts', async () => {
    const { run, session, logger } = makeRun();
    // Drive the session to the first TLX through its API (what the screens do).
    session.continueIntro(session.snapshot().position);
    session.finishChannelSetup(session.snapshot().position);
    const intro = session.snapshot().step;
    if (intro.kind !== 'condition_intro') throw new Error('expected a condition intro');
    session.startCondition(session.snapshot().position, conditionDetails(intro.cell.condition, { w: 1024, h: 768 }, run.config.condition));
    session.beginTrial(session.snapshot().position, { dx: 0, dy: 0, distDeg: 0, applied: false });
    session.finishTrial(session.snapshot().position);
    expect(session.snapshot().step.kind).toBe('tlx');

    act(() => root.render(<SessionView run={run} onFinish={() => undefined} />));
    const sliders = [...container.querySelectorAll<HTMLInputElement>('input[type="range"]')];
    expect(sliders).toHaveLength(6);
    expect(button('Continue').disabled).toBe(true);

    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(sliders[0], '73');
      sliders[0].dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (const s of sliders.slice(1)) act(() => void s.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })));
    expect(button('Continue').disabled).toBe(false);
    press('Enter');

    expect(logger.events().at(-1)).toMatchObject({
      type: 'tlx',
      blockIndex: 0,
      conditionIndex: 0,
      ratings: { mental: 75, physical: 50, temporal: 50, performance: 50, effort: 50, frustration: 50 },
      rtlx: 325 / 6,
    });
    expect(session.snapshot().step.kind).toBe('condition_intro');
  });

  it('stops the block’s source when the view unmounts', async () => {
    const { run, sources } = makeRun();
    act(() => root.render(<SessionView run={run} onFinish={() => undefined} />));
    press('Enter');
    await settle();
    expect(sources[0].status()).toBe('ready');
    act(() => root.render(<div />));
    expect(sources[0].status()).toBe('idle');
  });
});
