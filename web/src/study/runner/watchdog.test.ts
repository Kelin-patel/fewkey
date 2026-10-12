import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SourceStatus } from '../../core/types.ts';
import { BaseSource } from '../../input/sourceBase.ts';
import { SOURCE_PAUSE_GRACE_MS, watchSourceStatus } from './watchdog.ts';

class StatusSource extends BaseSource {
  readonly kind = 'head' as const;
  async start(): Promise<void> {}
  stop(): void {}
  applyOffset(): void {}
  info(): Record<string, unknown> {
    return {};
  }
  set(status: SourceStatus, detail?: string): void {
    this.setStatus(status, detail);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // BaseSource reports 'error'
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('watchSourceStatus', () => {
  it('trips after the grace period of continuous loss, with the status message', () => {
    const s = new StatusSource();
    s.set('ready');
    const trip = vi.fn();
    watchSourceStatus(s, trip);
    s.set('lost', 'Face not detected');
    vi.advanceTimersByTime(SOURCE_PAUSE_GRACE_MS - 1);
    expect(trip).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(trip).toHaveBeenCalledWith('lost', 'Face not detected');
  });

  it('a short dropout does not trip, and a new one starts a new wait', () => {
    const s = new StatusSource();
    const trip = vi.fn();
    watchSourceStatus(s, trip);
    s.set('lost');
    vi.advanceTimersByTime(1500);
    s.set('ready');
    s.set('lost');
    vi.advanceTimersByTime(1500);
    expect(trip).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(trip).toHaveBeenCalledTimes(1);
  });

  it('lost turning into error is one bad episode; it trips once', () => {
    const s = new StatusSource();
    const trip = vi.fn();
    watchSourceStatus(s, trip);
    s.set('lost');
    vi.advanceTimersByTime(1000);
    s.set('error', 'The camera failed.');
    vi.advanceTimersByTime(5000);
    expect(trip).toHaveBeenCalledTimes(1);
    expect(trip).toHaveBeenCalledWith('error', 'The camera failed.');
  });

  it('checks the status it starts with, and stops cleanly', () => {
    const s = new StatusSource();
    s.set('error', 'boom');
    const trip = vi.fn();
    const stop = watchSourceStatus(s, trip, 100);
    stop();
    vi.advanceTimersByTime(1000);
    expect(trip).not.toHaveBeenCalled();
    watchSourceStatus(s, trip, 100);
    vi.advanceTimersByTime(100);
    expect(trip).toHaveBeenCalledWith('error', 'boom');
  });
});
