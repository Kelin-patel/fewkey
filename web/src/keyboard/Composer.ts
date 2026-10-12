/**
 * Composer: the word-level editing state machine (ARCHITECTURE §7). DOM-free.
 *
 * Candidate selection is Accept + Next cycling (keyboard-design.md §2.6, option A): the n-best list
 * is displayed but not dwellable, so the control set is the same for every K and a word costs
 * `length + rank + 1` selections.
 *
 *  - Letter key g: push g, sel = 0, decode.
 *  - Next: sel = (sel + 1) mod n when more than one candidate exists; otherwise a logged no-op.
 *  - Accept: commit candidates[sel] (rank = sel) and clear keys/sel. No-op with empty keys, and a
 *    no-op (plus the error tone, via `onNoop`) when the code matches no word.
 *  - Delete: pop the last key and re-decode; with no keys, un-commit the previous word: restore
 *    its keys, re-decode, and re-select it in the new list (or at its stored rank) so Next can fix
 *    a wrong pick (keyboard-design.md §2.7).
 *  - Done: Accept pending keys first, then report the text (committed words joined by spaces).
 *
 * Concurrency. Actions run strictly in call order on an internal queue. Accept, Next, Delete and
 * Done first wait for any in-flight decode, so a fast Accept right after a key never commits a stale
 * candidate. Key presses do not wait: each starts a new decode, and every decode carries a sequence
 * number so that a result for out-of-date keys is dropped. While a decode is pending, `result` keeps
 * the previous result of the same word (so the display does not flicker) and `pending` is true.
 *
 * Logging goes to an injected EventLogger with the exact §10 event names and fields:
 * `key`, `next`, `accept`, `delete`, `decode`, `noop`, `done`.
 */

import { Emitter } from '../core/emitter.ts';
import type {
  CommittedWord,
  ComposerState,
  DecodeRequest,
  DecodeResult,
  Decoder,
  EventLogger,
  LetterLayout,
} from '../core/types.ts';

/** Number of candidate words logged in `top` fields (ARCHITECTURE §10: ≤5 words). */
export const LOG_TOP_N = 5;

export type NoopAction = 'next' | 'accept' | 'delete';
export type NoopReason =
  /** No keys typed for the current word. */
  | 'no-keys'
  /** The key code matches no lexicon word (usually a selection error). */
  | 'no-candidates'
  /** Next with exactly one candidate. */
  | 'single-candidate'
  /** Delete with no keys and no committed words. */
  | 'empty';

export interface ComposerNoop {
  action: NoopAction;
  reason: NoopReason;
}

export interface ComposerOptions {
  decoder: Decoder;
  /** Receives §10 events; omit for no logging. */
  logger?: EventLogger;
}

const EMPTY_STATE: ComposerState = Object.freeze({
  committed: [],
  keys: [],
  result: null,
  sel: 0,
  pending: false,
}) as ComposerState;

function topWords(result: DecodeResult | null): string[] {
  return (result?.candidates ?? []).slice(0, LOG_TOP_N).map((c) => c.word);
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const noValue = (): void => undefined;

export class Composer {
  private decoder: Decoder;
  private readonly logger: EventLogger | null;
  private snapshot: ComposerState = EMPTY_STATE;

  /** Tail of the action queue. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Bumped by reset(); queued actions from an older epoch are dropped. */
  private epoch = 0;
  /** Sequence number of the decode whose result may still be applied. */
  private decodeSeq = 0;
  /** The most recently started decode, until it settles. */
  private inflight: Promise<void> | null = null;

  private readonly stateEmitter = new Emitter<ComposerState>();
  private readonly noopEmitter = new Emitter<ComposerNoop>();
  private readonly doneEmitter = new Emitter<string>();

  constructor(opts: ComposerOptions) {
    this.decoder = opts.decoder;
    this.logger = opts.logger ?? null;
    this.prefetch([]);
  }

  // ---------------------------------------------------------------- public API

  /** Snapshot of the current state; the same object until the next change. */
  state(): ComposerState {
    return this.snapshot;
  }

  /** Committed text: committed words joined by single spaces. */
  text(): string {
    return this.snapshot.committed.map((c) => c.word).join(' ');
  }

  /** The layout of the current decoder (group indices refer to it). */
  get layout(): LetterLayout {
    return this.decoder.layout;
  }

  /** Called with the new state after every change; returns an unsubscribe function. */
  subscribe(cb: (state: ComposerState) => void): () => void {
    return this.stateEmitter.on(cb);
  }

  /** Called for every logged no-op (e.g. to play the error tone on an invalid Accept). */
  onNoop(cb: (noop: ComposerNoop) => void): () => void {
    return this.noopEmitter.on(cb);
  }

  /** Called with the final text when Done completes. */
  onDone(cb: (text: string) => void): () => void {
    return this.doneEmitter.on(cb);
  }

  /** Letter key for group `group` (0..K-1). Throws synchronously for an out-of-range group. */
  pressKey(group: number): Promise<void> {
    const k = this.decoder.layout.groups.length;
    if (!Number.isInteger(group) || group < 0 || group >= k) {
      throw new RangeError(`group ${group} is outside 0..${k - 1} for layout ${this.decoder.layout.id}`);
    }
    return this.enqueue(async () => {
      const { committed, keys } = this.snapshot;
      this.log('key', { group, wordIndex: committed.length, keyIndex: keys.length });
      this.set({ keys: [...keys, group], sel: 0 });
      this.startDecode();
    }, noValue);
  }

  next(): Promise<void> {
    return this.enqueue(async (epoch) => {
      await this.settle();
      if (epoch !== this.epoch) return;
      const { keys, result, sel } = this.snapshot;
      const n = result?.candidates.length ?? 0;
      if (keys.length === 0) return this.noop('next', 'no-keys');
      if (n === 0) return this.noop('next', 'no-candidates');
      if (n === 1) return this.noop('next', 'single-candidate');
      const nextSel = (sel + 1) % n;
      this.log('next', { sel: nextSel, n });
      this.set({ sel: nextSel });
    }, noValue);
  }

  accept(): Promise<void> {
    return this.enqueue(async (epoch) => {
      await this.settle();
      if (epoch !== this.epoch) return;
      this.acceptNow();
    }, noValue);
  }

  delete(): Promise<void> {
    return this.enqueue(async (epoch) => {
      await this.settle();
      if (epoch !== this.epoch) return;
      const { keys, committed } = this.snapshot;

      if (keys.length > 0) {
        this.log('delete', { mode: 'key' });
        const rest = keys.slice(0, -1);
        this.set({ keys: rest, sel: 0 });
        if (rest.length > 0) {
          this.startDecode();
        } else {
          this.clearWord();
          this.prefetch(this.words());
        }
        return;
      }

      if (committed.length === 0) return this.noop('delete', 'empty');

      const word = committed[committed.length - 1];
      this.log('delete', { mode: 'uncommit', word: word.word });
      this.set({ committed: committed.slice(0, -1), keys: [...word.keys], result: null, sel: 0 });
      this.startDecode();
      await this.settle();
      if (epoch !== this.epoch) return;
      const candidates = this.snapshot.result?.candidates ?? [];
      const found = candidates.findIndex((c) => c.word === word.word);
      const sel = found >= 0 ? found : Math.max(0, Math.min(word.rank, candidates.length - 1));
      this.set({ sel });
    }, noValue);
  }

  /** Accept any pending keys, then log/emit `done` and resolve with the final text. */
  done(): Promise<string> {
    return this.enqueue(async (epoch) => {
      await this.settle();
      if (epoch !== this.epoch) return this.text();
      if (this.snapshot.keys.length > 0) this.acceptNow();
      const text = this.text();
      this.log('done', { text });
      this.doneEmitter.emit(text);
      return text;
    }, () => this.text());
  }

  /**
   * Swap the decoder (e.g. after it finished loading, or to change the condition). With the same
   * layout the current word is re-decoded; with a different layout the composer is reset, since
   * group indices are layout-specific.
   */
  setDecoder(decoder: Decoder): Promise<void> {
    if (decoder.layout.id !== this.decoder.layout.id) {
      this.decoder = decoder;
      this.reset();
      return Promise.resolve();
    }
    return this.enqueue(async () => {
      this.decoder = decoder;
      if (this.snapshot.keys.length > 0) this.startDecode();
      else this.prefetch(this.words());
    }, noValue);
  }

  /** Back to an empty composer. Queued actions and in-flight decodes are discarded. */
  reset(): void {
    this.epoch += 1;
    this.decodeSeq += 1;
    this.inflight = null;
    this.queue = Promise.resolve();
    this.set(EMPTY_STATE);
    this.prefetch([]);
  }

  // ---------------------------------------------------------------- internals

  /**
   * Run `fn` after every previously queued action. If reset() happens before it starts, it is
   * skipped and the promise resolves with `stale()`; actions that await a decode re-check the epoch.
   */
  private enqueue<T>(fn: (epoch: number) => Promise<T>, stale: () => T): Promise<T> {
    const epoch = this.epoch;
    const run = this.queue.then(() => (epoch === this.epoch ? fn(epoch) : stale()));
    this.queue = run.catch((err: unknown) => console.error('[Composer] action failed', err));
    return run;
  }

  /** Wait until no decode is in flight. */
  private async settle(): Promise<void> {
    while (this.inflight) await this.inflight;
  }

  private words(): string[] {
    return this.snapshot.committed.map((c) => c.word);
  }

  /** Commit candidates[sel] of the current (settled) result. */
  private acceptNow(): void {
    const { keys, result, sel, committed } = this.snapshot;
    if (keys.length === 0) return this.noop('accept', 'no-keys');
    const candidates = result?.candidates ?? [];
    if (candidates.length === 0) return this.noop('accept', 'no-candidates');
    const rank = Math.min(sel, candidates.length - 1);
    const word: CommittedWord = { word: candidates[rank].word, keys: [...keys], rank };
    this.log('accept', { word: word.word, rank, keys: [...keys], top: topWords(result) });
    this.set({ committed: [...committed, word], keys: [], sel: 0 });
    this.clearWord();
    this.prefetch(this.words());
  }

  /** Drop the current word's decode state (keys are already empty). */
  private clearWord(): void {
    this.decodeSeq += 1; // nothing in flight may land on the next word
    this.set({ result: null, pending: false });
  }

  private startDecode(): void {
    const seq = ++this.decodeSeq;
    const req: DecodeRequest = { context: this.words(), keys: [...this.snapshot.keys] };
    const wordIndex = this.snapshot.committed.length;
    const decoder = this.decoder;
    this.set({ pending: true });

    const run = async () => {
      const t0 = performance.now();
      let result: DecodeResult;
      let error: string | undefined;
      try {
        result = await decoder.decode(req);
      } catch (err) {
        // Decoders should not throw; if one does, show the code as invalid rather than hang.
        error = err instanceof Error ? err.message : String(err);
        result = { candidates: [], stem: null, latencyMs: performance.now() - t0, cached: false, fallback: false };
      }
      if (seq !== this.decodeSeq) return; // stale: the keys changed meanwhile
      this.log('decode', {
        wordIndex,
        keys: req.keys,
        n: result.candidates.length,
        top: topWords(result),
        stem: result.stem,
        latencyMs: round1(result.latencyMs),
        cached: result.cached,
        fallback: result.fallback,
        ...(error !== undefined ? { error } : {}),
      });
      this.set({ result, pending: false });
      this.prefetchFor(decoder, req);
    };
    const p: Promise<void> = run().finally(() => {
      if (this.inflight === p) this.inflight = null;
    });
    this.inflight = p;
  }

  private prefetch(context: string[]): void {
    this.prefetchFor(this.decoder, { context, keys: [] });
  }

  private prefetchFor(decoder: Decoder, req: DecodeRequest): void {
    try {
      decoder.prefetch({ context: [...req.context], keys: [...req.keys] });
    } catch (err) {
      console.error('[Composer] prefetch threw', err);
    }
  }

  private noop(action: NoopAction, reason: NoopReason): void {
    this.log('noop', { action, reason });
    this.noopEmitter.emit({ action, reason });
  }

  private set(patch: Partial<ComposerState>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.stateEmitter.emit(this.snapshot);
  }

  private log(type: string, data: Record<string, unknown>): void {
    this.logger?.log(type, data);
  }
}
