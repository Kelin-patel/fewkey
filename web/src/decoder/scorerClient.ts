/**
 * HTTP client for the LLM scoring server (server/, ARCHITECTURE §9).
 *
 *   POST {baseUrl}/api/score   {context: string[], candidates: string[]} -> {logprobs: number[], ...}
 *   GET  {baseUrl}/api/health  -> {status, model, device, dtype, ready, version}
 *
 * DOM-free: it only needs `fetch`, `AbortController` and timers, which browsers and Node ≥ 18
 * both provide.
 */

/** Server-side cap on candidates per /api/score request; larger batches are split. */
export const MAX_CANDIDATES_PER_REQUEST = 2048;

/** Where the server listens when the client runs in Node (tools, tests). */
export const NODE_SCORER_URL = 'http://127.0.0.1:8765';

/** Hard per-request bound so a hung connection cannot stall a caller forever. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

/** Anything that can score candidate words given the committed context (mockable in tests). */
export interface Scorer {
  /**
   * Natural-log probability of each candidate word (followed by a word boundary) given the
   * committed `context` words; one number per candidate, in order.
   */
  score(context: readonly string[], candidates: readonly string[], signal?: AbortSignal): Promise<number[]>;
}

/** GET /api/health (server/fewkey_server/app.py `HealthResponse`). */
export interface ScorerHealth {
  status: string;
  /** Model id, device and dtype; null while the server has not resolved its configuration. */
  model: string | null;
  device: string | null;
  dtype: string | null;
  /** True once the model is loaded and warmed up; /api/score answers HTTP 503 until then. */
  ready: boolean;
  version: string;
  /** Context-formatting variant used by /api/score. */
  format?: string;
  /** Server cap on candidates per /api/score request (FEWKEY_MAX_CANDIDATES). */
  max_candidates?: number;
  /** Why the model failed to load, or null. */
  error?: string | null;
}

export interface ScoreResponse {
  logprobs: number[];
  model?: string;
  format?: string;
  elapsed_ms?: number;
  cache_hits?: number;
}

export type ScorerErrorKind = 'timeout' | 'aborted' | 'network' | 'http' | 'protocol';

export class ScorerError extends Error {
  readonly kind: ScorerErrorKind;
  /** HTTP status for kind 'http'. */
  readonly status: number | undefined;

  constructor(kind: ScorerErrorKind, message: string, opts: { status?: number; cause?: unknown } = {}) {
    super(message, { cause: opts.cause });
    this.name = 'ScorerError';
    this.kind = kind;
    this.status = opts.status;
  }
}

export interface ScorerClientOptions {
  /** Origin of the server; default `defaultScorerBaseUrl()`. No trailing slash needed. */
  baseUrl?: string;
  /** Per-request timeout in ms (default DEFAULT_REQUEST_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Injected fetch (tests); default the global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * '' in the browser, where the Vite dev/preview server proxies /api to the Python server
 * (same origin, no CORS); NODE_SCORER_URL in Node.
 */
export function defaultScorerBaseUrl(): string {
  return typeof window === 'undefined' ? NODE_SCORER_URL : '';
}

export class ScorerClient implements Scorer {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ScorerClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? defaultScorerBaseUrl()).replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    // Always call the fetch function detached (`this` undefined). Calling it as a method of this
    // client, e.g. an injected `window.fetch`, throws "Illegal invocation" in browsers.
    const fetchFn = opts.fetchImpl ?? fetch;
    this.fetchImpl = (input, init) => fetchFn(input, init);
  }

  async score(
    context: readonly string[],
    candidates: readonly string[],
    signal?: AbortSignal,
  ): Promise<number[]> {
    if (candidates.length === 0) return [];
    const chunks: (readonly string[])[] = [];
    for (let i = 0; i < candidates.length; i += MAX_CANDIDATES_PER_REQUEST) {
      chunks.push(candidates.slice(i, i + MAX_CANDIDATES_PER_REQUEST));
    }
    const parts = await Promise.all(
      chunks.map(async (chunk) => {
        const body = await this.request<ScoreResponse>('/api/score', { context, candidates: chunk }, signal);
        const lp = body?.logprobs;
        if (!Array.isArray(lp) || lp.length !== chunk.length || lp.some((x) => typeof x !== 'number')) {
          throw new ScorerError(
            'protocol',
            `/api/score returned ${Array.isArray(lp) ? lp.length : 'no'} logprobs for ${chunk.length} candidates`,
          );
        }
        return lp;
      }),
    );
    return parts.flat();
  }

  async health(signal?: AbortSignal): Promise<ScorerHealth> {
    const body = await this.request<ScorerHealth>('/api/health', undefined, signal);
    if (typeof body?.status !== 'string') {
      throw new ScorerError('protocol', '/api/health returned no status');
    }
    return body;
  }

  /** GET when `body` is undefined, otherwise POST it as JSON. Always resolves to parsed JSON. */
  private async request<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, this.timeoutMs);
    const forwardAbort = (): void => ctrl.abort();
    if (signal?.aborted) ctrl.abort();
    else signal?.addEventListener('abort', forwardAbort, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        throw new ScorerError('http', `${path}: HTTP ${res.status} ${detail}`.trim(), { status: res.status });
      }
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof ScorerError) throw err;
      if (timedOut) throw new ScorerError('timeout', `${path}: no response within ${this.timeoutMs} ms`, { cause: err });
      if (signal?.aborted) throw new ScorerError('aborted', `${path}: aborted by caller`, { cause: err });
      if (err instanceof SyntaxError) throw new ScorerError('protocol', `${path}: invalid JSON`, { cause: err });
      throw new ScorerError('network', `${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }
}
