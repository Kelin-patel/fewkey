/**
 * Polls the LLM server's /api/health while anything is subscribed. DOM-free (timers + a check
 * function), so it is unit-tested with fake timers; app/services.ts wraps it in a React hook.
 */
import { Emitter } from '../core/emitter.ts';
import type { ScorerHealth } from '../decoder/scorerClient.ts';

/**
 * - checking: no answer yet;
 * - ok: the server answered and the model is loaded (`ready`);
 * - loading: the server answered but the model is still loading;
 * - down: no answer, an error answer, or the model failed to load.
 */
export type ServerState = 'checking' | 'ok' | 'loading' | 'down';

export interface ServerHealthSnapshot {
  state: ServerState;
  /** The last health answer, or null if the server never answered. */
  health: ScorerHealth | null;
  /** Why the state is 'down', else null. */
  error: string | null;
}

export const HEALTH_POLL_MS = 5000;

/** Classify one health answer. */
export function classifyHealth(h: ScorerHealth): { state: Exclude<ServerState, 'checking'>; error: string | null } {
  if (h.status === 'ok' && h.ready) return { state: 'ok', error: null };
  if (h.error) return { state: 'down', error: `model failed to load: ${h.error}` };
  return { state: 'loading', error: null };
}

/** One-line description of the server state, e.g. "LLM ready · SmolLM2-1.7B (cuda)". */
export function describeServer({ state, health, error }: ServerHealthSnapshot): string {
  const model = health?.model ? `${health.model.split('/').at(-1)}${health.device ? ` (${health.device})` : ''}` : '';
  switch (state) {
    case 'checking':
      return 'Checking the LLM server…';
    case 'ok':
      return `LLM ready · ${model}`;
    case 'loading':
      return `LLM loading${model ? ` · ${model}` : ''}…`;
    case 'down':
      return `LLM server unavailable${error ? `: ${error}` : ''}`;
  }
}

export class HealthMonitor {
  private snap: ServerHealthSnapshot = { state: 'checking', health: null, error: null };
  private readonly changes = new Emitter<ServerHealthSnapshot>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> | null = null;
  private lastCheckAt: number | null = null;
  private readonly check: () => Promise<ScorerHealth>;
  private readonly intervalMs: number;

  constructor(check: () => Promise<ScorerHealth>, intervalMs = HEALTH_POLL_MS) {
    this.check = check;
    this.intervalMs = intervalMs;
  }

  /** The latest snapshot; the same object until it changes (useSyncExternalStore). */
  snapshot(): ServerHealthSnapshot {
    return this.snap;
  }

  /**
   * Notified on every snapshot change. Polling runs while at least one subscriber exists; a
   * re-subscription soon after the last check (React StrictMode, screen changes) does not check
   * again early.
   */
  subscribe(cb: (s: ServerHealthSnapshot) => void): () => void {
    const off = this.changes.on(cb);
    if (this.changes.size === 1) this.schedule();
    return () => {
      off();
      if (this.changes.size === 0) this.cancel();
    };
  }

  /** Check now (e.g. a "Retry" button); resolves when the answer is in. */
  refresh(): Promise<void> {
    this.inflight ??= this.run();
    return this.inflight;
  }

  private async run(): Promise<void> {
    this.cancel();
    let next: ServerHealthSnapshot;
    try {
      const health = await this.check();
      next = { health, ...classifyHealth(health) };
    } catch (err) {
      next = { state: 'down', health: this.snap.health, error: err instanceof Error ? err.message : String(err) };
    }
    this.lastCheckAt = Date.now();
    this.inflight = null;
    this.set(next);
    if (this.changes.size > 0) this.schedule();
  }

  /** Queue the next check: immediately if the last one is older than the interval. */
  private schedule(): void {
    if (this.timer !== null || this.inflight) return;
    const since = this.lastCheckAt === null ? Infinity : Date.now() - this.lastCheckAt;
    const delay = Math.max(0, this.intervalMs - since);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, delay);
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private set(next: ServerHealthSnapshot): void {
    const s = this.snap;
    const same =
      s.state === next.state && s.error === next.error && JSON.stringify(s.health) === JSON.stringify(next.health);
    if (same) return;
    this.snap = next;
    this.changes.emit(next);
  }
}
