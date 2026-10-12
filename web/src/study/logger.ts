/**
 * Session event log (ARCHITECTURE §10 "Logger").
 *
 * - Every event is `{t, type, ...data}` with `t` = performance.now() ms.
 * - Events are kept in memory (the source of truth for this tab), persisted in batches to an
 *   optional `LogStore` (IndexedDB in the browser) so a crashed tab can be recovered, and
 *   uploaded to the log server at every trial end and at session end.
 * - A failed upload is queued and retried with exponential backoff until it succeeds, so a
 *   server restart mid-session loses nothing. `flush()` retries immediately (end of session).
 *
 * Uses no DOM APIs at import time: `IndexedDbStore` checks for `indexedDB` before use, and
 * `HttpUploader` only needs `fetch`, so the module also runs under Node/vitest.
 */
import { Emitter } from '../core/emitter.ts';
import type {
  EventLogger,
  LogEvent,
  PointerSample,
  SessionLogPayload,
  TrialLogPayload,
} from '../core/types.ts';

// ---------------------------------------------------------------------------
// Upload adapters
// ---------------------------------------------------------------------------

/** Request body of `POST /api/logs` (ARCHITECTURE §9). */
export type LogUploadBody =
  | { participantId: string; session: number; kind: 'trial'; name: string; payload: TrialLogPayload }
  | { participantId: string; session: number; kind: 'session'; name: string; payload: SessionLogPayload };

export interface Uploader {
  /** Resolves when the server has stored the body; rejects on any failure. */
  upload(body: LogUploadBody): Promise<void>;
}

export interface HttpUploaderOptions {
  /** Default '/api/logs' (proxied to the Python server by Vite). */
  url?: string;
  /** Abort a request after this long. Default 30 s (a session payload can be several MB). */
  timeoutMs?: number;
  /** Injected for tests; defaults to the global fetch. */
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
}

export class HttpUploader implements Uploader {
  readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: (url: string, init: RequestInit) => Promise<Response>;

  constructor(opts: HttpUploaderOptions = {}) {
    this.url = opts.url ?? '/api/logs';
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    // Wrapped so fetch is never called with a foreign `this` ("Illegal invocation").
    this.fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
  }

  async upload(body: LogUploadBody): Promise<void> {
    const res = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`POST ${this.url} (${body.kind}) failed: HTTP ${res.status}`);
  }
}

// ---------------------------------------------------------------------------
// Local persistence adapters
// ---------------------------------------------------------------------------

export interface StoredSession {
  sessionId: string;
  participantId: string;
  session: number;
  /** Wall-clock start, ISO 8601. */
  startedWall: string;
}

/**
 * Local event persistence. Implementations must never reject: persistence is a safety net,
 * and a failure must not interrupt a trial.
 */
export interface LogStore {
  putSession(meta: StoredSession): Promise<void>;
  /** Stores `events` as sequence numbers fromSeq, fromSeq+1, ... (re-writing a seq overwrites). */
  putEvents(sessionId: string, fromSeq: number, events: readonly LogEvent[]): Promise<void>;
  /** Every stored event of the session in sequence order ([] if unknown or unavailable). */
  loadEvents(sessionId: string): Promise<LogEvent[]>;
  listSessions(): Promise<StoredSession[]>;
}

export class MemoryStore implements LogStore {
  private readonly sessions = new Map<string, StoredSession>();
  private readonly events = new Map<string, LogEvent[]>();

  async putSession(meta: StoredSession): Promise<void> {
    this.sessions.set(meta.sessionId, { ...meta });
  }

  async putEvents(sessionId: string, fromSeq: number, events: readonly LogEvent[]): Promise<void> {
    const stored = this.events.get(sessionId) ?? [];
    events.forEach((e, i) => {
      stored[fromSeq + i] = e;
    });
    this.events.set(sessionId, stored);
  }

  async loadEvents(sessionId: string): Promise<LogEvent[]> {
    // filter() skips the holes a gap in sequence numbers would leave.
    return (this.events.get(sessionId) ?? []).filter((e) => e !== undefined);
  }

  async listSessions(): Promise<StoredSession[]> {
    return [...this.sessions.values()];
  }
}

const SESSIONS = 'sessions';
const EVENTS = 'events';

/**
 * IndexedDB persistence. Object stores: `sessions` (key sessionId) and `events`
 * (key [sessionId, seq], value {sessionId, seq, event}). Every failure, including a browser
 * without IndexedDB (or Node), is swallowed with a console warning.
 */
export class IndexedDbStore implements LogStore {
  readonly dbName: string;
  private db: Promise<IDBDatabase | null> | null = null;

  constructor(dbName = 'fewkey-logs') {
    this.dbName = dbName;
  }

  async putSession(meta: StoredSession): Promise<void> {
    await this.write(SESSIONS, (store) => store.put(meta));
  }

  async putEvents(sessionId: string, fromSeq: number, events: readonly LogEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.write(EVENTS, (store) => {
      events.forEach((event, i) => store.put({ sessionId, seq: fromSeq + i, event }));
    });
  }

  async loadEvents(sessionId: string): Promise<LogEvent[]> {
    const rows = await this.read<{ event: LogEvent }[]>(EVENTS, (store) =>
      store.getAll(IDBKeyRange.bound([sessionId, 0], [sessionId, Infinity])),
    );
    return rows ? rows.map((r) => r.event) : [];
  }

  async listSessions(): Promise<StoredSession[]> {
    return (await this.read<StoredSession[]>(SESSIONS, (store) => store.getAll())) ?? [];
  }

  private open(): Promise<IDBDatabase | null> {
    this.db ??= openDatabase(this.dbName);
    return this.db;
  }

  private async write(storeName: string, fill: (store: IDBObjectStore) => void): Promise<void> {
    const db = await this.open();
    if (!db) return;
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
        fill(tx.objectStore(storeName));
      });
    } catch (err) {
      console.warn(`[logger] IndexedDB write to "${storeName}" failed`, err);
    }
  }

  private async read<T>(
    storeName: string,
    query: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T | null> {
    const db = await this.open();
    if (!db) return null;
    try {
      return await new Promise<T>((resolve, reject) => {
        const req = query(db.transaction(storeName, 'readonly').objectStore(storeName));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn(`[logger] IndexedDB read from "${storeName}" failed`, err);
      return null;
    }
  }
}

function openDatabase(name: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    console.warn('[logger] IndexedDB is unavailable; events are kept in memory only');
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SESSIONS)) {
          db.createObjectStore(SESSIONS, { keyPath: 'sessionId' });
        }
        if (!db.objectStoreNames.contains(EVENTS)) {
          db.createObjectStore(EVENTS, { keyPath: ['sessionId', 'seq'] });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        console.warn('[logger] IndexedDB open failed; events are kept in memory only', req.error);
        resolve(null);
      };
    } catch (err) {
      console.warn('[logger] IndexedDB open threw; events are kept in memory only', err);
      resolve(null);
    }
  });
}

// ---------------------------------------------------------------------------
// SessionLogger
// ---------------------------------------------------------------------------

export interface SessionLoggerOptions {
  /**
   * Unique per run (e.g. include the start time). The local store is keyed by it, so a reused id
   * (say, the same participant and session restarted after a crash) overwrites the stored events
   * of the earlier run, which are exactly the ones crash recovery needs.
   */
  sessionId: string;
  participantId: string;
  session: number;
  /** Omit to keep logs local (free-typing demo, tests). */
  uploader?: Uploader;
  store?: LogStore;
  /** Clock for event timestamps. Default performance.now. */
  now?: () => number;
  /** Delay before the first retry of a failed upload; doubles per consecutive failure. Default 2 s. */
  retryBaseMs?: number;
  /** Upper bound on the retry delay. Default 60 s. */
  retryMaxMs?: number;
  /** Persist to the store once this many events are unsaved. Default 250 (≈ 8 s of 30 Hz samples). */
  persistBatch?: number;
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * Longest upload `name` the log server accepts: `LogUpload.name` has `max_length=64`
 * (server/fewkey_server/app.py) and a longer one is rejected with HTTP 422. Such a rejection
 * would never succeed on retry, so every name is cut to this length before it is sent.
 */
export const MAX_UPLOAD_NAME_LENGTH = 64;

/** A server-safe upload name: only [A-Za-z0-9_-], at most MAX_UPLOAD_NAME_LENGTH characters. */
function uploadName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, MAX_UPLOAD_NAME_LENGTH);
}

/** Server file-name suffix for a trial upload: only [A-Za-z0-9_-], sortable by trial index. */
export function trialUploadName(p: TrialLogPayload): string {
  const c = p.condition;
  return uploadName(
    `t${String(p.trial.index).padStart(3, '0')}_b${p.blockIndex}c${p.conditionIndex}_` +
      `${c.channel}-k${c.keys}-${c.decoder}${p.trial.practice ? '_practice' : ''}`,
  );
}

export class SessionLogger implements EventLogger {
  readonly sessionId: string;
  readonly participantId: string;
  readonly session: number;

  private readonly uploader: Uploader | null;
  private readonly store: LogStore | null;
  private readonly now: () => number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly persistBatch: number;

  private readonly buffer: LogEvent[] = [];
  private trialStart = 0;
  /** Number of leading events already handed to the store. */
  private persisted = 0;
  /** Serialises store writes so batches land in order. */
  private storeChain: Promise<void> = Promise.resolve();

  private readonly queue: LogUploadBody[] = [];
  private consecutiveFailures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;
  private disposed = false;
  private readonly pending = new Emitter<number>();

  constructor(opts: SessionLoggerOptions) {
    this.sessionId = opts.sessionId;
    this.participantId = opts.participantId;
    this.session = opts.session;
    this.uploader = opts.uploader ?? null;
    this.store = opts.store ?? null;
    this.now = opts.now ?? (() => performance.now());
    this.retryBaseMs = opts.retryBaseMs ?? 2_000;
    this.retryMaxMs = opts.retryMaxMs ?? 60_000;
    this.persistBatch = opts.persistBatch ?? 250;
    if (this.store) {
      const meta: StoredSession = {
        sessionId: this.sessionId,
        participantId: this.participantId,
        session: this.session,
        startedWall: new Date().toISOString(),
      };
      this.enqueueStoreWrite((store) => store.putSession(meta));
    }
  }

  /**
   * Appends `{t: now(), type, ...data}`. `t` and `type` are owned by the logger: same-named keys
   * in `data` are overwritten, so timestamps stay monotonic and the type is never spoofed.
   */
  log(type: string, data?: Record<string, unknown>): void {
    const event: LogEvent = Object.assign({ t: 0, type }, data);
    event.t = this.now();
    event.type = type;
    this.buffer.push(event);
    if (this.buffer.length - this.persisted >= this.persistBatch) this.persist();
  }

  /** Logs a pointer sample compactly as `p {x, y, v, rx, ry}`, rounded to 0.1 px. */
  logPointer(sample: PointerSample): void {
    this.log('p', {
      x: round1(sample.x),
      y: round1(sample.y),
      v: sample.valid ? 1 : 0,
      rx: round1(sample.rawX ?? sample.x),
      ry: round1(sample.rawY ?? sample.y),
    });
  }

  /** A copy of the whole session log. */
  events(): LogEvent[] {
    return this.buffer.slice();
  }

  /** Marks the start of a trial; call it right before logging `trial_start`. */
  markTrialStart(): void {
    this.trialStart = this.buffer.length;
  }

  /** Events since the last `markTrialStart()` (or since construction). */
  trialEvents(): LogEvent[] {
    return this.buffer.slice(this.trialStart);
  }

  /** Uploads one finished trial. Resolves true if stored now, false if queued or no uploader. */
  uploadTrial(payload: TrialLogPayload): Promise<boolean> {
    return this.send({
      participantId: this.participantId,
      session: this.session,
      kind: 'trial',
      name: trialUploadName(payload),
      payload,
    });
  }

  /** Uploads the whole session log (name = sanitised sessionId). Resolves like `uploadTrial`. */
  uploadSession(payload: SessionLogPayload): Promise<boolean> {
    return this.send({
      participantId: this.participantId,
      session: this.session,
      kind: 'session',
      name: uploadName(this.sessionId),
      payload,
    });
  }

  /** Number of uploads waiting for a retry. */
  pendingUploads(): number {
    return this.queue.length;
  }

  /** Notified with the new pending-upload count whenever it changes. */
  onPendingChange(cb: (pending: number) => void): () => void {
    return this.pending.on(cb);
  }

  /**
   * Persists unsaved events, then retries every queued upload immediately.
   * Resolves with the number of uploads still pending.
   */
  async flush(): Promise<number> {
    this.persist();
    await this.storeChain;
    await this.drain();
    return this.queue.length;
  }

  /** Stops the retry timer (queued uploads stay queued; `flush()` can still send them). */
  dispose(): void {
    this.disposed = true;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private async send(body: LogUploadBody): Promise<boolean> {
    this.persist();
    if (!this.uploader) return false;
    try {
      await this.uploader.upload(body);
    } catch (err) {
      console.warn(`[logger] ${body.kind} upload failed; queued for retry`, err);
      this.queue.push(body);
      this.consecutiveFailures++;
      this.pending.emit(this.queue.length);
      this.scheduleRetry();
      return false;
    }
    this.consecutiveFailures = 0;
    // The server is reachable again: send the backlog now instead of waiting for the timer.
    if (this.queue.length > 0) void this.drain();
    return true;
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer !== null || this.draining || this.queue.length === 0) {
      return;
    }
    const delay = Math.min(
      this.retryMaxMs,
      this.retryBaseMs * 2 ** Math.max(0, this.consecutiveFailures - 1),
    );
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.drain();
    }, delay);
  }

  /** Sends queued uploads in order until the queue is empty or one fails. */
  private drain(): Promise<void> {
    if (this.draining) return this.draining;
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const uploader = this.uploader;
    this.draining = (async () => {
      while (uploader && this.queue.length > 0) {
        try {
          await uploader.upload(this.queue[0]);
        } catch (err) {
          this.consecutiveFailures++;
          console.warn(`[logger] retry failed (${this.queue.length} pending)`, err);
          return;
        }
        this.queue.shift();
        this.consecutiveFailures = 0;
        this.pending.emit(this.queue.length);
      }
    })().finally(() => {
      this.draining = null;
      this.scheduleRetry();
    });
    return this.draining;
  }

  private persist(): void {
    if (!this.store || this.persisted === this.buffer.length) return;
    const from = this.persisted;
    const batch = this.buffer.slice(from);
    this.persisted = this.buffer.length;
    this.enqueueStoreWrite((store) => store.putEvents(this.sessionId, from, batch));
  }

  private enqueueStoreWrite(write: (store: LogStore) => Promise<void>): void {
    const store = this.store;
    if (!store) return;
    this.storeChain = this.storeChain
      .then(() => write(store))
      .catch((err: unknown) => console.warn('[logger] local persistence failed', err));
  }
}
