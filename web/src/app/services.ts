/**
 * Load-once application services shared by every screen: the lexicon and phrase set, the
 * LLM scorer client and its health monitor, the server's log listing, and decoder construction.
 */
import { useEffect, useReducer, useSyncExternalStore } from 'react';
import type { AppSettings } from '../core/settings.ts';
import type { DecoderKind } from '../core/types.ts';
import { createDecoder } from '../decoder/createDecoder.ts';
import { loadLexicon, type Lexicon } from '../decoder/lexicon.ts';
import type { LLMDecoder } from '../decoder/LLMDecoder.ts';
import type { NgramDecoder } from '../decoder/NgramDecoder.ts';
import { ScorerClient } from '../decoder/scorerClient.ts';
import { getLayout } from '../keyboard/layouts.ts';
import { IndexedDbStore } from '../study/logger.ts';
import { loadPhrases, type PhraseSet } from '../study/phrases.ts';
import { HealthMonitor, type ServerHealthSnapshot } from './serverHealth.ts';

// ---------------------------------------------------------------------------
// Data files
// ---------------------------------------------------------------------------

/**
 * Memoise an async loader: every call returns the same promise until it rejects, after which
 * the next call starts a new attempt (so a "Retry" works after a network error).
 */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | null = null;
  return () => {
    if (!promise) {
      const p = load();
      promise = p;
      p.catch(() => {
        if (promise === p) promise = null;
      });
    }
    return promise;
  };
}

/** The 50k-word decoder lexicon (`/data/lexicon.json`), fetched once. */
export const getLexicon: () => Promise<Lexicon> = once(() => loadLexicon());

/** The study phrase set (`/data/phrases.json`), fetched once. */
export const getPhrases: () => Promise<PhraseSet> = once(() => loadPhrases());

/**
 * The browser-side copy of study session logs (IndexedDB "fewkey-logs"): the study runner
 * persists to it and the Data screen exports from it. Opened on first use.
 */
export const localLogStore = new IndexedDbStore();

// ---------------------------------------------------------------------------
// LLM server
// ---------------------------------------------------------------------------

/** The one scorer client of the app (same-origin `/api`, proxied to the Python server by Vite). */
export const scorerClient = new ScorerClient();

const healthMonitor = new HealthMonitor(() => scorerClient.health());
const subscribeHealth = (cb: () => void) => healthMonitor.subscribe(cb);
const healthSnapshot = () => healthMonitor.snapshot();

/** Server and model state, polled every 5 s while a component uses it. */
export function useServerHealth(): ServerHealthSnapshot {
  return useSyncExternalStore(subscribeHealth, healthSnapshot);
}

/** Check the server now (e.g. from a Retry button). */
export function refreshServerHealth(): Promise<void> {
  return healthMonitor.refresh();
}

/** One saved log file, as listed by `GET /api/logs` (server/fewkey_server/app.py `LogEntry`). */
export interface ServerLogEntry {
  path: string;
  participantId: string;
  session: number;
  kind: string;
  name: string | null;
  bytes: number;
  /** ISO 8601 modification time. */
  modified: string;
}

function isLogEntry(v: unknown): v is ServerLogEntry {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.path === 'string' &&
    typeof e.participantId === 'string' &&
    typeof e.session === 'number' &&
    typeof e.kind === 'string' &&
    (e.name === null || typeof e.name === 'string') &&
    typeof e.bytes === 'number' &&
    typeof e.modified === 'string'
  );
}

/** The log files saved by the server, newest first. Rejects with a readable message. */
export async function fetchServerLogs(fetchFn: typeof fetch = (u, i) => fetch(u, i)): Promise<ServerLogEntry[]> {
  let res: Response;
  try {
    res = await fetchFn('/api/logs', { signal: AbortSignal.timeout(10_000) });
  } catch (err) {
    throw new Error(`the log server is unreachable (${err instanceof Error ? err.message : String(err)})`, { cause: err });
  }
  if (!res.ok) throw new Error(`GET /api/logs failed: HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!Array.isArray(body) || !body.every(isLogEntry)) throw new Error('GET /api/logs returned an unexpected shape');
  return [...body].sort((a, b) => b.modified.localeCompare(a.modified));
}

// ---------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------

/**
 * A decoder of `kind` for layout `layoutId`. LLM decoders share the app's scorer client and
 * use the configured decode timeout (fallback to n-gram ranking after `llmTimeoutMs`).
 */
export function makeDecoder(
  kind: DecoderKind,
  layoutId: string,
  lexicon: Lexicon,
  settings: Pick<AppSettings, 'llmTimeoutMs'>,
): NgramDecoder | LLMDecoder {
  return createDecoder(kind, getLayout(layoutId), lexicon, { timeoutMs: settings.llmTimeoutMs, scorer: scorerClient });
}

/**
 * Load the lexicon, build the decoder and warm it up. `init()` never rejects and is bounded by
 * the LLM timeout, so this only fails when the lexicon cannot be loaded.
 */
export async function prepareDecoder(
  kind: DecoderKind,
  layoutId: string,
  settings: Pick<AppSettings, 'llmTimeoutMs'>,
): Promise<NgramDecoder | LLMDecoder> {
  const decoder = makeDecoder(kind, layoutId, await getLexicon(), settings);
  await decoder.init();
  return decoder;
}

// ---------------------------------------------------------------------------
// useAsync
// ---------------------------------------------------------------------------

export type AsyncState<T> =
  | { status: 'idle' }
  | { status: 'pending' }
  | { status: 'ok'; value: T }
  | { status: 'error'; error: Error };

/** Settled outcomes by promise, so a remount with an already-settled promise renders it at once. */
const outcomes = new WeakMap<Promise<unknown>, AsyncState<unknown>>();
const tracked = new WeakMap<Promise<unknown>, Promise<void>>();

function track(p: Promise<unknown>): Promise<void> {
  let done = tracked.get(p);
  if (!done) {
    done = p.then(
      (value) => void outcomes.set(p, { status: 'ok', value }),
      (err: unknown) => void outcomes.set(p, { status: 'error', error: err instanceof Error ? err : new Error(String(err)) }),
    );
    tracked.set(p, done);
  }
  return done;
}

/**
 * The state of `promise` (idle for null). The promise's identity is the dependency: pass a
 * memoised promise (a load-once service such as `getLexicon()`, or one kept in state), not one
 * created during render.
 */
export function useAsync<T>(promise: Promise<T> | null): AsyncState<T> {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!promise || outcomes.has(promise)) return;
    let live = true;
    void track(promise).then(() => {
      if (live) rerender();
    });
    return () => {
      live = false;
    };
  }, [promise]);
  if (!promise) return { status: 'idle' };
  return (outcomes.get(promise) as AsyncState<T> | undefined) ?? { status: 'pending' };
}
