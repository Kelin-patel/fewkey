import { describe, expect, it } from 'vitest';
import {
  defaultScorerBaseUrl,
  MAX_CANDIDATES_PER_REQUEST,
  NODE_SCORER_URL,
  ScorerClient,
  ScorerError,
} from './scorerClient.ts';

interface Seen {
  url: string;
  method: string;
  body: { context: string[]; candidates: string[] } | null;
}

/** Fake fetch that records requests and answers /api/score with logprob = -word.length. */
function fakeFetch(seen: Seen[], respond?: (s: Seen) => Response | Promise<Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const s: Seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    };
    seen.push(s);
    if (respond) return respond(s);
    const logprobs = s.body?.candidates.map((w) => -w.length) ?? [];
    return new Response(JSON.stringify({ logprobs, model: 'mock' }), { status: 200 });
  }) as typeof fetch;
}

/** Fake fetch that never answers but rejects when its signal aborts, like the real one. */
const hangingFetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  })) as typeof fetch;

async function errorOf(p: Promise<unknown>): Promise<ScorerError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ScorerError);
    return err as ScorerError;
  }
  throw new Error('expected a rejection');
}

describe('ScorerClient', () => {
  it('defaults to the local server URL in Node', () => {
    expect(defaultScorerBaseUrl()).toBe(NODE_SCORER_URL);
    expect(new ScorerClient().baseUrl).toBe('http://127.0.0.1:8765');
  });

  it('POSTs {context, candidates} to /api/score and returns the logprobs', async () => {
    const seen: Seen[] = [];
    const client = new ScorerClient({ baseUrl: 'http://host:1/', fetchImpl: fakeFetch(seen) });
    await expect(client.score(['the', 'cat'], ['sat', 'on'])).resolves.toEqual([-3, -2]);
    expect(seen).toEqual([
      { url: 'http://host:1/api/score', method: 'POST', body: { context: ['the', 'cat'], candidates: ['sat', 'on'] } },
    ]);
  });

  it('uses a same-origin relative URL with baseUrl ""', async () => {
    const seen: Seen[] = [];
    await new ScorerClient({ baseUrl: '', fetchImpl: fakeFetch(seen) }).score([], ['a']);
    expect(seen[0].url).toBe('/api/score');
  });

  it('sends nothing for an empty candidate list', async () => {
    const seen: Seen[] = [];
    await expect(new ScorerClient({ fetchImpl: fakeFetch(seen) }).score([], [])).resolves.toEqual([]);
    expect(seen).toHaveLength(0);
  });

  it('splits batches above the server limit and keeps the order', async () => {
    const seen: Seen[] = [];
    const words = Array.from({ length: MAX_CANDIDATES_PER_REQUEST + 5 }, (_, i) => 'w'.repeat((i % 7) + 1));
    const out = await new ScorerClient({ fetchImpl: fakeFetch(seen) }).score([], words);
    expect(seen.map((s) => s.body?.candidates.length)).toEqual([MAX_CANDIDATES_PER_REQUEST, 5]);
    expect(out).toEqual(words.map((w) => -w.length));
  });

  it('reports HTTP errors with the status', async () => {
    const client = new ScorerClient({ fetchImpl: fakeFetch([], () => new Response('model not ready', { status: 503 })) });
    const err = await errorOf(client.score([], ['a']));
    expect(err.kind).toBe('http');
    expect(err.status).toBe(503);
    expect(err.message).toMatch(/model not ready/);
  });

  it('rejects responses whose logprobs do not match the candidates', async () => {
    const short = () => new Response(JSON.stringify({ logprobs: [-1] }), { status: 200 });
    const err = await errorOf(new ScorerClient({ fetchImpl: fakeFetch([], short) }).score([], ['a', 'b']));
    expect(err.kind).toBe('protocol');
    const junk = () => new Response('not json', { status: 200 });
    expect((await errorOf(new ScorerClient({ fetchImpl: fakeFetch([], junk) }).score([], ['a']))).kind).toBe('protocol');
  });

  it('reports network failures', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const err = await errorOf(new ScorerClient({ fetchImpl: down }).score([], ['a']));
    expect(err.kind).toBe('network');
    expect(err.message).toMatch(/fetch failed/);
  });

  it('aborts a request that exceeds timeoutMs', async () => {
    const client = new ScorerClient({ timeoutMs: 20, fetchImpl: hangingFetch });
    const err = await errorOf(client.score([], ['a']));
    expect(err.kind).toBe('timeout');
  });

  it('forwards a caller abort', async () => {
    const client = new ScorerClient({ timeoutMs: 5000, fetchImpl: hangingFetch });
    const ctrl = new AbortController();
    const p = client.score([], ['a'], ctrl.signal);
    ctrl.abort();
    expect((await errorOf(p)).kind).toBe('aborted');
  });

  it('calls an injected fetch detached, as browsers require for window.fetch', async () => {
    // Browsers throw "Illegal invocation" when fetch runs with `this` set to another object,
    // e.g. when it is called as a method of the client that stores it.
    function windowLikeFetch(this: unknown, _input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        return Promise.reject(new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation"));
      }
      const { candidates } = JSON.parse(String(init?.body)) as { candidates: string[] };
      return Promise.resolve(new Response(JSON.stringify({ logprobs: candidates.map(() => -1) })));
    }
    const client = new ScorerClient({ baseUrl: 'http://h', fetchImpl: windowLikeFetch as typeof fetch });
    await expect(client.score([], ['a', 'b'])).resolves.toEqual([-1, -1]);
  });

  it('passes through the health of a server that is still loading its model', async () => {
    const loading = {
      status: 'ok',
      model: null,
      device: null,
      dtype: null,
      ready: false,
      version: '1',
      format: 'doc-cap',
      max_candidates: 2048,
      error: null,
    };
    const client = new ScorerClient({
      fetchImpl: fakeFetch([], () => new Response(JSON.stringify(loading), { status: 200 })),
    });
    await expect(client.health()).resolves.toEqual(loading);
  });

  it('GETs /api/health', async () => {
    const seen: Seen[] = [];
    const health = { status: 'ok', model: 'm', device: 'cuda', dtype: 'bfloat16', ready: true, version: '1' };
    const client = new ScorerClient({
      baseUrl: 'http://h',
      fetchImpl: fakeFetch(seen, () => new Response(JSON.stringify(health), { status: 200 })),
    });
    await expect(client.health()).resolves.toEqual(health);
    expect(seen[0]).toMatchObject({ url: 'http://h/api/health', method: 'GET', body: null });
  });
});
