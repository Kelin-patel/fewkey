// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enterFullscreen, keyboardLockApi, useEscapeKeyLock } from './sessionControls.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
});

describe('enterFullscreen', () => {
  it('does not wait forever when the browser never answers (regression: Start hung in an embedded pane)', async () => {
    document.documentElement.requestFullscreen = () => new Promise<void>(() => undefined);
    let done = false;
    void enterFullscreen().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('resolves when the request is refused', async () => {
    document.documentElement.requestFullscreen = () => Promise.reject(new TypeError('not allowed'));
    await expect(enterFullscreen()).resolves.toBeUndefined();
  });
});

describe('keyboardLockApi', () => {
  it('detects navigator.keyboard.lock/unlock and nothing else', () => {
    const kb = { lock: async () => undefined, unlock: () => undefined };
    expect(keyboardLockApi({ keyboard: kb })).toBe(kb);
    expect(keyboardLockApi({ keyboard: { getLayoutMap: () => undefined } })).toBeNull();
    expect(keyboardLockApi({})).toBeNull();
    expect(keyboardLockApi(undefined)).toBeNull();
    expect(keyboardLockApi(null)).toBeNull();
  });
});

describe('useEscapeKeyLock (regression: in fullscreen the browser took Esc, so it never opened the pause menu)', () => {
  let fullscreenElement: Element | null;
  let lock: ReturnType<typeof vi.fn<(codes?: string[]) => Promise<void>>>;
  let unlock: ReturnType<typeof vi.fn<() => void>>;
  let container: HTMLDivElement;
  let root: Root;

  function Probe({ active }: { active: boolean }) {
    useEscapeKeyLock(active);
    return null;
  }
  const render = (active: boolean) => act(() => root.render(createElement(Probe, { active })));
  const setFullscreen = (on: boolean) => {
    fullscreenElement = on ? document.documentElement : null;
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'));
    });
  };

  beforeEach(() => {
    fullscreenElement = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement });
    lock = vi.fn<(codes?: string[]) => Promise<void>>(async () => undefined);
    unlock = vi.fn<() => void>();
    Object.defineProperty(navigator, 'keyboard', { configurable: true, value: { lock, unlock } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, 'fullscreenElement');
    Reflect.deleteProperty(navigator, 'keyboard');
  });

  it('locks Esc when mounted in fullscreen (the session starts in fullscreen) and unlocks on unmount', () => {
    fullscreenElement = document.documentElement;
    render(true);
    expect(lock).toHaveBeenCalledExactlyOnceWith(['Escape']);
    expect(unlock).not.toHaveBeenCalled();
    act(() => root.unmount());
    expect(unlock).toHaveBeenCalledTimes(1);
    root = createRoot(container); // for afterEach
  });

  it('follows fullscreen: locks on entering, unlocks on leaving, locks again on re-entering', () => {
    render(true);
    expect(lock).not.toHaveBeenCalled();
    setFullscreen(true);
    expect(lock).toHaveBeenCalledTimes(1);
    setFullscreen(true); // a repeated event does not lock twice
    expect(lock).toHaveBeenCalledTimes(1);
    setFullscreen(false); // e.g. Esc held, or F
    expect(unlock).toHaveBeenCalledTimes(1);
    setFullscreen(true);
    expect(lock).toHaveBeenCalledTimes(2);
  });

  it('releases the lock when it becomes inactive (the summary) and takes none while inactive', () => {
    fullscreenElement = document.documentElement;
    render(true);
    render(false);
    expect(unlock).toHaveBeenCalledTimes(1);
    setFullscreen(false);
    setFullscreen(true);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it('never unlocks a lock it did not take', () => {
    render(true);
    setFullscreen(false);
    act(() => root.unmount());
    expect(unlock).not.toHaveBeenCalled();
    root = createRoot(container);
  });

  it('ignores a refused or throwing lock and a browser without the API', async () => {
    lock.mockImplementation(() => Promise.reject(new DOMException('not allowed', 'InvalidStateError')));
    fullscreenElement = document.documentElement;
    render(true);
    await vi.advanceTimersByTimeAsync(0); // the rejection is handled, not unhandled
    expect(console.warn).toHaveBeenCalled();

    act(() => root.unmount());
    root = createRoot(container);
    lock.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => render(true)).not.toThrow();

    act(() => root.unmount());
    root = createRoot(container);
    Reflect.deleteProperty(navigator, 'keyboard');
    expect(() => render(true)).not.toThrow();
    setFullscreen(false);
  });
});
