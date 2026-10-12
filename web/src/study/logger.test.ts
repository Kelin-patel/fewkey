import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionLogPayload, TrialLogPayload, TrialMetrics } from '../core/types.ts';
import {
  HttpUploader,
  IndexedDbStore,
  MAX_UPLOAD_NAME_LENGTH,
  MemoryStore,
  SessionLogger,
  trialUploadName,
  type LogUploadBody,
  type SessionLoggerOptions,
  type Uploader,
} from './logger.ts';

/** Records bodies; rejects every call while `down` is true. */
class FakeUploader implements Uploader {
  readonly stored: LogUploadBody[] = [];
  calls = 0;
  down = false;

  async upload(body: LogUploadBody): Promise<void> {
    this.calls++;
    if (this.down) throw new Error('server down');
    this.stored.push(body);
  }
}

const trialPayload = (index: number, practice = false): TrialLogPayload => ({
  sessionId: 'S-1',
  participantId: 'P07',
  session: 1,
  blockIndex: 1,
  conditionIndex: 2,
  condition: { channel: 'head', keys: 5, decoder: 'llm', layoutId: 'acd-5' },
  decoderLabel: 'B',
  trial: { index, phrase: 'my watch fell in the water', practice },
  events: [],
  metrics: {} as TrialMetrics, // contents are irrelevant to the transport
});

const makeLogger = (opts: Partial<SessionLoggerOptions> = {}): SessionLogger =>
  new SessionLogger({ sessionId: 'S-1', participantId: 'P07', session: 1, ...opts });

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SessionLogger: events', () => {
  it('appends {t, type, ...data} with the injected clock; t and type are reserved', () => {
    let now = 100;
    const logger = makeLogger({ now: () => now });
    logger.log('key', { group: 1, wordIndex: 0, keyIndex: 0 });
    now = 150.5;
    logger.log('done', { text: 'hi', t: 5, type: 'spoofed' });
    logger.log('pause');
    const events = logger.events();
    expect(events).toEqual([
      { t: 100, type: 'key', group: 1, wordIndex: 0, keyIndex: 0 },
      { t: 150.5, type: 'done', text: 'hi' },
      { t: 150.5, type: 'pause' },
    ]);
    expect(Object.keys(events[0]).slice(0, 2)).toEqual(['t', 'type']);
  });

  it('logs pointer samples compactly, rounded to 0.1 px', () => {
    const logger = makeLogger({ now: () => 0 });
    logger.logPointer({ x: 10.26, y: 5.04, t: 0, valid: false, rawX: 11.111, rawY: 3.36 });
    logger.logPointer({ x: 1.01, y: 2, t: 0, valid: true });
    expect(logger.events()).toEqual([
      { t: 0, type: 'p', x: 10.3, y: 5, v: 0, rx: 11.1, ry: 3.4 },
      { t: 0, type: 'p', x: 1, y: 2, v: 1, rx: 1, ry: 2 },
    ]);
  });

  it('returns copies, and the events since the last trial mark', () => {
    const logger = makeLogger({ now: () => 0 });
    logger.log('condition_start');
    logger.markTrialStart();
    logger.log('trial_start');
    logger.log('key');
    const trial = logger.trialEvents();
    expect(trial.map((e) => e.type)).toEqual(['trial_start', 'key']);
    trial.pop();
    logger.events().pop();
    expect(logger.events()).toHaveLength(3);
    logger.markTrialStart();
    expect(logger.trialEvents()).toEqual([]);
  });
});

describe('SessionLogger: uploads', () => {
  it('posts trial and session bodies in the /api/logs shape', async () => {
    const uploader = new FakeUploader();
    const logger = makeLogger({ uploader, sessionId: 'P07 S1/2026' });
    expect(await logger.uploadTrial(trialPayload(7))).toBe(true);
    const session = { sessionId: 'P07 S1/2026' } as SessionLogPayload;
    expect(await logger.uploadSession(session)).toBe(true);
    expect(uploader.stored).toEqual([
      {
        participantId: 'P07',
        session: 1,
        kind: 'trial',
        name: 't007_b1c2_head-k5-llm',
        payload: trialPayload(7),
      },
      { participantId: 'P07', session: 1, kind: 'session', name: 'P07-S1-2026', payload: session },
    ]);
    expect(logger.pendingUploads()).toBe(0);
  });

  it('names practice trials distinctly', () => {
    expect(trialUploadName(trialPayload(12, true))).toBe('t012_b1c2_head-k5-llm_practice');
  });

  it('keeps upload names within the server limit, so a long sessionId is not rejected forever', async () => {
    // Mirrors the server's validation: LogUpload.name has max_length=64 (HTTP 422 otherwise).
    const uploader = new FakeUploader();
    const strict: Uploader = {
      upload: (body) =>
        body.name.length > MAX_UPLOAD_NAME_LENGTH
          ? Promise.reject(new Error('HTTP 422'))
          : uploader.upload(body),
    };
    const sessionId = `P07 S1 ${'x'.repeat(100)}`;
    const logger = makeLogger({ uploader: strict, sessionId });
    expect(await logger.uploadSession({ sessionId } as SessionLogPayload)).toBe(true);
    expect(logger.pendingUploads()).toBe(0);
    expect(uploader.stored[0].name).toBe(`P07-S1-${'x'.repeat(57)}`);
    expect(MAX_UPLOAD_NAME_LENGTH).toBe(64);
    // The longest trial name the protocol can produce fits without being cut.
    const longest = { ...trialPayload(99_999, true), blockIndex: 99, conditionIndex: 99 };
    longest.condition = { ...longest.condition, channel: 'mouse', decoder: 'ngram' };
    expect(trialUploadName(longest)).toBe('t99999_b99c99_mouse-k5-ngram_practice');
  });

  it('resolves false and queues nothing without an uploader', async () => {
    const logger = makeLogger();
    expect(await logger.uploadTrial(trialPayload(0))).toBe(false);
    expect(logger.pendingUploads()).toBe(0);
  });

  it('retries a failed upload with exponential backoff until it succeeds', async () => {
    vi.useFakeTimers();
    const uploader = new FakeUploader();
    uploader.down = true;
    const logger = makeLogger({ uploader, retryBaseMs: 1000, retryMaxMs: 3000 });
    const pending: number[] = [];
    logger.onPendingChange((n) => pending.push(n));

    expect(await logger.uploadTrial(trialPayload(0))).toBe(false);
    expect(logger.pendingUploads()).toBe(1);
    // Retries after 1 s, then 2 s, then the 3 s cap.
    for (const [wait, callsAfter] of [
      [999, 1],
      [1, 2],
      [1999, 2],
      [1, 3],
      [2999, 3],
      [1, 4],
      [3000, 5],
    ]) {
      await vi.advanceTimersByTimeAsync(wait);
      expect(uploader.calls).toBe(callsAfter);
    }
    uploader.down = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(uploader.calls).toBe(6);
    expect(uploader.stored.map((b) => b.kind)).toEqual(['trial']);
    expect(logger.pendingUploads()).toBe(0);
    expect(pending).toEqual([1, 0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('flush() retries immediately and reports what is still pending', async () => {
    vi.useFakeTimers();
    const uploader = new FakeUploader();
    uploader.down = true;
    const logger = makeLogger({ uploader, retryBaseMs: 60_000 });
    await logger.uploadTrial(trialPayload(0));
    await logger.uploadTrial(trialPayload(1));
    expect(await logger.flush()).toBe(2);
    uploader.down = false;
    expect(await logger.flush()).toBe(0);
    expect(uploader.stored.map((b) => (b.payload as TrialLogPayload).trial.index)).toEqual([0, 1]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sends the backlog as soon as a fresh upload succeeds', async () => {
    vi.useFakeTimers();
    const uploader = new FakeUploader();
    uploader.down = true;
    const logger = makeLogger({ uploader, retryBaseMs: 60_000 });
    await logger.uploadTrial(trialPayload(0));
    uploader.down = false;
    expect(await logger.uploadTrial(trialPayload(1))).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.pendingUploads()).toBe(0);
    expect(uploader.stored).toHaveLength(2);
  });

  it('stops retrying after dispose() but keeps the queue for flush()', async () => {
    vi.useFakeTimers();
    const uploader = new FakeUploader();
    uploader.down = true;
    const logger = makeLogger({ uploader, retryBaseMs: 1000 });
    await logger.uploadTrial(trialPayload(0));
    logger.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(uploader.calls).toBe(1);
    uploader.down = false;
    expect(await logger.flush()).toBe(0);
  });
});

describe('SessionLogger: local persistence', () => {
  it('persists events in batches and on flush, in order', async () => {
    const store = new MemoryStore();
    const logger = makeLogger({ store, persistBatch: 3, now: () => 1 });
    for (let i = 0; i < 4; i++) logger.log('p', { i });
    await new Promise((resolve) => setTimeout(resolve, 0)); // let the store chain settle
    expect((await store.loadEvents('S-1')).map((e) => e.i)).toEqual([0, 1, 2]);
    logger.log('p', { i: 4 });
    await logger.flush();
    expect(await store.loadEvents('S-1')).toEqual(logger.events());
    expect(await store.listSessions()).toEqual([
      expect.objectContaining({ sessionId: 'S-1', participantId: 'P07', session: 1 }),
    ]);
  });

  it('persists before every upload', async () => {
    const store = new MemoryStore();
    const logger = makeLogger({ store, uploader: new FakeUploader() });
    logger.log('trial_end');
    await logger.uploadTrial(trialPayload(0));
    await logger.flush();
    expect(await store.loadEvents('S-1')).toHaveLength(1);
  });
});

describe('IndexedDbStore', () => {
  it('degrades to a silent no-op where IndexedDB does not exist', async () => {
    expect(typeof indexedDB).toBe('undefined'); // vitest's node environment
    const store = new IndexedDbStore();
    await store.putSession({ sessionId: 's', participantId: 'p', session: 1, startedWall: '' });
    await store.putEvents('s', 0, [{ t: 0, type: 'x' }]);
    expect(await store.loadEvents('s')).toEqual([]);
    expect(await store.listSessions()).toEqual([]);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });
});

describe('HttpUploader', () => {
  it('POSTs the body as JSON to /api/logs', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const uploader = new HttpUploader({
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return new Response('{"saved":"x"}', { status: 200 });
      },
    });
    const body: LogUploadBody = {
      participantId: 'P07',
      session: 1,
      kind: 'trial',
      name: 't000',
      payload: trialPayload(0),
    };
    await uploader.upload(body);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/logs');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual(body);
  });

  it('rejects on an HTTP error status', async () => {
    const uploader = new HttpUploader({
      url: '/x',
      fetchFn: async () => new Response('', { status: 500 }),
    });
    await expect(
      uploader.upload({
        participantId: 'P',
        session: 1,
        kind: 'session',
        name: 's',
        payload: {} as SessionLogPayload,
      }),
    ).rejects.toThrow(/HTTP 500/);
  });
});
