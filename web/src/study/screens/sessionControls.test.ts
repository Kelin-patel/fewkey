// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enterFullscreen } from './sessionControls.ts';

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
