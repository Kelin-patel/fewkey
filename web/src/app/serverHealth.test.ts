import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScorerHealth } from '../decoder/scorerClient.ts';
import { HealthMonitor, classifyHealth, describeServer } from './serverHealth.ts';

const health = (over: Partial<ScorerHealth> = {}): ScorerHealth => ({
  status: 'ok',
  model: 'm',
  device: 'cuda',
  dtype: 'bf16',
  ready: true,
  version: '0.1.0',
  error: null,
  ...over,
});

describe('classifyHealth', () => {
  it('distinguishes ready, loading and failed models', () => {
    expect(classifyHealth(health()).state).toBe('ok');
    expect(classifyHealth(health({ ready: false })).state).toBe('loading');
    const failed = classifyHealth(health({ ready: false, error: 'CUDA OOM' }));
    expect(failed.state).toBe('down');
    expect(failed.error).toContain('CUDA OOM');
  });
});

describe('HealthMonitor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('polls while subscribed and reports state changes', async () => {
    const check = vi.fn<() => Promise<ScorerHealth>>().mockResolvedValueOnce(health({ ready: false }));
    check.mockResolvedValue(health());
    const m = new HealthMonitor(check, 5000);
    expect(m.snapshot().state).toBe('checking');

    const states: string[] = [];
    const off = m.subscribe((s) => states.push(s.state));
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(1);
    expect(m.snapshot().state).toBe('loading');

    await vi.advanceTimersByTimeAsync(5000);
    expect(check).toHaveBeenCalledTimes(2);
    expect(m.snapshot().state).toBe('ok');
    expect(m.snapshot().health?.model).toBe('m');

    await vi.advanceTimersByTimeAsync(5000); // same answer: no new snapshot
    expect(states).toEqual(['loading', 'ok']);

    off();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('reports errors as down and keeps the last health answer', async () => {
    const check = vi.fn<() => Promise<ScorerHealth>>().mockResolvedValueOnce(health());
    check.mockRejectedValue(new Error('connection refused'));
    const m = new HealthMonitor(check, 1000);
    const off = m.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(m.snapshot()).toMatchObject({ state: 'down', error: 'connection refused' });
    expect(m.snapshot().health?.ready).toBe(true);
    off();
  });

  it('does not re-check early when re-subscribed right after a check', async () => {
    const check = vi.fn<() => Promise<ScorerHealth>>().mockResolvedValue(health());
    const m = new HealthMonitor(check, 5000);
    let off = m.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    off();
    off = m.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(4000);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(check).toHaveBeenCalledTimes(2);
    off();
  });

  it('refresh() checks immediately and shares an in-flight check', async () => {
    let resolve!: (h: ScorerHealth) => void;
    const check = vi.fn(() => new Promise<ScorerHealth>((r) => (resolve = r)));
    const m = new HealthMonitor(check, 5000);
    const a = m.refresh();
    const b = m.refresh();
    expect(check).toHaveBeenCalledTimes(1);
    resolve(health());
    await Promise.all([a, b]);
    expect(m.snapshot().state).toBe('ok');
  });
});

describe('describeServer', () => {
  it('summarises each state', () => {
    const h = health({ model: 'HuggingFaceTB/SmolLM2-1.7B' });
    expect(describeServer({ state: 'ok', health: h, error: null })).toBe('LLM ready · SmolLM2-1.7B (cuda)');
    expect(describeServer({ state: 'loading', health: { ...h, ready: false }, error: null })).toBe('LLM loading · SmolLM2-1.7B (cuda)…');
    expect(describeServer({ state: 'checking', health: null, error: null })).toMatch(/checking/i);
    expect(describeServer({ state: 'down', health: null, error: 'connection refused' })).toBe(
      'LLM server unavailable: connection refused',
    );
  });
});
