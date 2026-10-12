import { beforeEach, describe, expect, it } from 'vitest';
import type { DecodeRequest, DecodeResult, Decoder, EventLogger, LetterLayout } from '../core/types.ts';
import { Composer } from './Composer.ts';
import type { ComposerNoop } from './Composer.ts';
import { getLayout } from './layouts.ts';

/** Word list in frequency order. Under T9: he = if = [2,1]; good = home = gone = hood = [2,4,4,1]. */
const WORDS = ['the', 'he', 'if', 'good', 'home', 'gone', 'hood', 'hello', 'a', 'i', 'in', 'go'];

function codeOf(layout: LetterLayout, word: string): number[] {
  return [...word].map((ch) => layout.groups.findIndex((g) => g.includes(ch)));
}

function lookup(layout: LetterLayout, keys: number[], words = WORDS): DecodeResult {
  const codes = words.map((w) => [w, codeOf(layout, w)] as const);
  const prefixOf = (code: number[]) => keys.every((k, i) => code[i] === k);
  const exact = codes.filter(([, c]) => c.length === keys.length && prefixOf(c)).map(([w]) => w);
  const stemWord = codes.find(([, c]) => c.length >= keys.length && prefixOf(c))?.[0];
  return {
    candidates: exact.map((word, i) => ({ word, score: -i })),
    stem: stemWord ? stemWord.slice(0, keys.length) : null,
    latencyMs: 12.34,
    cached: false,
    fallback: false,
  };
}

/** Async decoder whose results are released by the test, in any order. */
class ManualDecoder implements Decoder {
  readonly kind = 'ngram' as const;
  readonly layout: LetterLayout;
  words: string[];
  pending: { req: DecodeRequest; release: () => void }[] = [];
  prefetches: DecodeRequest[] = [];
  failNext = false;

  constructor(layout = getLayout('t9-8'), words = WORDS) {
    this.layout = layout;
    this.words = words;
  }

  init(): Promise<void> {
    return Promise.resolve();
  }

  decode(req: DecodeRequest): Promise<DecodeResult> {
    const fail = this.failNext;
    this.failNext = false;
    return new Promise((resolve, reject) => {
      this.pending.push({
        req: { context: [...req.context], keys: [...req.keys] },
        release: () => (fail ? reject(new Error('boom')) : resolve(lookup(this.layout, req.keys, this.words))),
      });
    });
  }

  prefetch(req: DecodeRequest): void {
    this.prefetches.push({ context: [...req.context], keys: [...req.keys] });
  }

  /** Release the i-th outstanding decode (default: the oldest). */
  release(i = 0): void {
    const [p] = this.pending.splice(i, 1);
    if (!p) throw new Error('no pending decode');
    p.release();
  }

  releaseAll(): void {
    while (this.pending.length) this.release();
  }
}

class MemoryLogger implements EventLogger {
  events: Record<string, unknown>[] = [];
  log(type: string, data: Record<string, unknown> = {}): void {
    this.events.push({ type, ...data });
  }
  ofType(type: string): Record<string, unknown>[] {
    return this.events.filter((e) => e.type === type);
  }
  types(): string[] {
    return this.events.map((e) => e.type as string);
  }
}

/** Let queued promise callbacks run. */
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const T9 = getLayout('t9-8');
const G = (word: string) => codeOf(T9, word);

let decoder: ManualDecoder;
let logger: MemoryLogger;
let composer: Composer;

/** Type a word's keys and let all decodes finish. */
async function type(word: string): Promise<void> {
  for (const g of G(word)) void composer.pressKey(g);
  await flush();
  decoder.releaseAll();
  await flush();
}

beforeEach(() => {
  decoder = new ManualDecoder();
  logger = new MemoryLogger();
  composer = new Composer({ decoder, logger });
});

describe('initial state', () => {
  it('starts empty and prefetches the first word', () => {
    expect(composer.state()).toEqual({ committed: [], keys: [], result: null, sel: 0, pending: false });
    expect(composer.text()).toBe('');
    expect(composer.layout).toBe(T9);
    expect(decoder.prefetches).toEqual([{ context: [], keys: [] }]);
  });

  it('state() is a stable snapshot between changes', async () => {
    const s0 = composer.state();
    expect(composer.state()).toBe(s0);
    await composer.pressKey(2);
    const s1 = composer.state();
    expect(s1).not.toBe(s0);
    expect(s0.keys).toEqual([]); // old snapshots are never mutated
  });
});

describe('letter keys and decoding', () => {
  it('pushes the key, resets sel, logs `key`, and decodes', async () => {
    await composer.pressKey(2);
    expect(composer.state()).toMatchObject({ keys: [2], sel: 0, pending: true, result: null });
    expect(logger.events).toEqual([{ type: 'key', group: 2, wordIndex: 0, keyIndex: 0 }]);
    expect(decoder.pending.map((p) => p.req)).toEqual([{ context: [], keys: [2] }]);

    decoder.release();
    await flush();
    const s = composer.state();
    expect(s.pending).toBe(false);
    expect(s.result?.candidates.map((c) => c.word)).toEqual(['i']);
    expect(s.result?.stem).toBe('h');
    expect(logger.ofType('decode')).toEqual([
      {
        type: 'decode',
        wordIndex: 0,
        keys: [2],
        n: 1,
        top: ['i'],
        stem: 'h',
        latencyMs: 12.3,
        cached: false,
        fallback: false,
      },
    ]);
  });

  it('prefetches the next key after each applied decode', async () => {
    await type('he');
    expect(decoder.prefetches.slice(1)).toEqual([{ context: [], keys: [2, 1] }]);
  });

  it('keyIndex / wordIndex count keys and committed words before the push', async () => {
    await type('he');
    await composer.accept();
    await composer.pressKey(4);
    expect(logger.ofType('key').at(-1)).toEqual({ type: 'key', group: 4, wordIndex: 1, keyIndex: 0 });
    expect(logger.ofType('key').map((e) => e.keyIndex)).toEqual([0, 1, 0]);
  });

  it('ignores a decode result for out-of-date keys (sequence numbers)', async () => {
    void composer.pressKey(2);
    void composer.pressKey(1);
    await flush();
    expect(decoder.pending).toHaveLength(2);
    decoder.release(1); // the newer decode ([2,1]) lands first
    await flush();
    expect(composer.state().result?.candidates.map((c) => c.word)).toEqual(['he', 'if']);
    decoder.release(0); // then the stale [2] result
    await flush();
    expect(composer.state().result?.candidates.map((c) => c.word)).toEqual(['he', 'if']);
    expect(logger.ofType('decode')).toHaveLength(1);
    expect(logger.ofType('decode')[0].keys).toEqual([2, 1]);
  });

  it('keeps the previous result of the word while the next decode is pending', async () => {
    await type('he');
    const before = composer.state().result;
    await composer.pressKey(5);
    expect(composer.state()).toMatchObject({ keys: [2, 1, 5], pending: true, sel: 0 });
    expect(composer.state().result).toBe(before);
  });

  it('rejects an out-of-range group synchronously', () => {
    expect(() => composer.pressKey(8)).toThrow(RangeError);
    expect(() => composer.pressKey(-1)).toThrow(RangeError);
    expect(() => composer.pressKey(1.5)).toThrow(RangeError);
  });

  it('treats a throwing decoder as an invalid code and logs the error', async () => {
    decoder.failNext = true;
    void composer.pressKey(2);
    await flush();
    decoder.release();
    await flush();
    expect(composer.state()).toMatchObject({ pending: false, result: { candidates: [], stem: null } });
    expect(logger.ofType('decode')[0]).toMatchObject({ n: 0, top: [], stem: null, error: 'boom' });
  });

  it('survives a throwing prefetch', async () => {
    decoder.prefetch = () => {
      throw new Error('prefetch failed');
    };
    const origError = console.error;
    console.error = () => undefined;
    try {
      await type('he');
      await composer.accept();
    } finally {
      console.error = origError;
    }
    expect(composer.text()).toBe('he');
  });
});

describe('next', () => {
  it('cycles sel through the candidates and wraps, logging {sel, n}', async () => {
    await type('good'); // good, home, gone, hood
    await composer.next();
    expect(composer.state().sel).toBe(1);
    await composer.next();
    await composer.next();
    await composer.next();
    expect(composer.state().sel).toBe(0);
    expect(logger.ofType('next')).toEqual([
      { type: 'next', sel: 1, n: 4 },
      { type: 'next', sel: 2, n: 4 },
      { type: 'next', sel: 3, n: 4 },
      { type: 'next', sel: 0, n: 4 },
    ]);
  });

  it('is a logged no-op with no keys, no candidates, or a single candidate', async () => {
    const noops: ComposerNoop[] = [];
    composer.onNoop((n) => noops.push(n));
    await composer.next();
    await type('hel'); // stem of "hello", no exact match
    await composer.next();
    for (let i = 0; i < 2; i++) {
      await composer.delete(); // each pop starts a decode that Delete/Next will wait for
      decoder.releaseAll();
      await flush();
    }
    expect(composer.state().result?.candidates.map((c) => c.word)).toEqual(['i']);
    await composer.next();
    expect(noops).toEqual([
      { action: 'next', reason: 'no-keys' },
      { action: 'next', reason: 'no-candidates' },
      { action: 'next', reason: 'single-candidate' },
    ]);
    expect(logger.ofType('noop')).toEqual(noops.map((n) => ({ type: 'noop', ...n })));
    expect(composer.state().sel).toBe(0);
  });

  it('awaits the in-flight decode before cycling', async () => {
    void composer.pressKey(2);
    void composer.pressKey(1);
    const nextDone = composer.next();
    await flush();
    expect(logger.ofType('next')).toEqual([]);
    decoder.releaseAll();
    await nextDone;
    expect(composer.state().sel).toBe(1);
    expect(logger.ofType('next')).toEqual([{ type: 'next', sel: 1, n: 2 }]);
  });
});

describe('accept', () => {
  it('commits candidates[sel] with its rank, logs `accept`, clears the word and prefetches', async () => {
    await type('good');
    await composer.next();
    await composer.next();
    await composer.accept();
    expect(composer.state()).toEqual({
      committed: [{ word: 'gone', keys: G('gone'), rank: 2 }],
      keys: [],
      result: null,
      sel: 0,
      pending: false,
    });
    expect(logger.ofType('accept')).toEqual([
      { type: 'accept', word: 'gone', rank: 2, keys: G('gone'), top: ['good', 'home', 'gone', 'hood'] },
    ]);
    expect(decoder.prefetches.at(-1)).toEqual({ context: ['gone'], keys: [] });
    expect(composer.text()).toBe('gone');
  });

  it('awaits the in-flight decode: a fast Accept never commits a stale candidate', async () => {
    await type('i'); // result for [2] = ["i"]
    void composer.pressKey(1); // now [2,1]: he / if
    const accepted = composer.accept();
    await flush();
    expect(composer.state().committed).toEqual([]);
    decoder.releaseAll();
    await accepted;
    expect(composer.state().committed.map((c) => c.word)).toEqual(['he']);
  });

  it('with no candidates is a no-op that keeps the keys and reports the error', async () => {
    const noops: ComposerNoop[] = [];
    composer.onNoop((n) => noops.push(n));
    await type('hel');
    await composer.accept();
    expect(composer.state().keys).toEqual(G('hel'));
    expect(composer.state().committed).toEqual([]);
    expect(noops).toEqual([{ action: 'accept', reason: 'no-candidates' }]);
    expect(logger.ofType('accept')).toEqual([]);
  });

  it('with empty keys is a logged no-op', async () => {
    await composer.accept();
    expect(logger.events).toEqual([{ type: 'noop', action: 'accept', reason: 'no-keys' }]);
  });

  it('passes the committed words as context to later decodes', async () => {
    await type('he');
    await composer.accept();
    void composer.pressKey(2);
    await flush();
    expect(decoder.pending[0].req).toEqual({ context: ['he'], keys: [2] });
  });
});

describe('delete', () => {
  it('pops the last key, resets sel and re-decodes', async () => {
    await type('good');
    await composer.next();
    await composer.delete();
    expect(composer.state()).toMatchObject({ keys: G('goo'), sel: 0, pending: true });
    expect(logger.ofType('delete')).toEqual([{ type: 'delete', mode: 'key' }]);
    decoder.releaseAll();
    await flush();
    expect(composer.state().result?.stem).toBe('goo');
  });

  it('deleting the last key clears the word and prefetches a fresh word', async () => {
    await type('i');
    await composer.delete();
    expect(composer.state()).toEqual({ committed: [], keys: [], result: null, sel: 0, pending: false });
    expect(decoder.pending).toHaveLength(0);
    expect(decoder.prefetches.at(-1)).toEqual({ context: [], keys: [] });
  });

  it('with no keys un-commits the previous word and re-selects it', async () => {
    await type('he');
    await composer.accept();
    await type('good');
    await composer.next(); // home
    await composer.accept();
    expect(composer.text()).toBe('he home');

    const deleted = composer.delete();
    await flush();
    expect(composer.state()).toMatchObject({ committed: [{ word: 'he' }], keys: G('home'), pending: true });
    expect(decoder.pending[0].req).toEqual({ context: ['he'], keys: G('home') });
    decoder.releaseAll();
    await deleted;
    expect(composer.state()).toMatchObject({ keys: G('home'), sel: 1, pending: false });
    expect(composer.state().result?.candidates[1].word).toBe('home');
    expect(logger.ofType('delete')).toEqual([{ type: 'delete', mode: 'uncommit', word: 'home' }]);

    // Next then fixes the pick, Accept re-commits.
    await composer.next();
    await composer.accept();
    expect(composer.text()).toBe('he gone');
  });

  it('falls back to the stored rank when the word is no longer a candidate', async () => {
    await type('good');
    await composer.next();
    await composer.next();
    await composer.next(); // hood, rank 3
    await composer.accept();
    decoder.words = WORDS.filter((w) => w !== 'hood' && w !== 'gone'); // e.g. a different decoder
    const deleted = composer.delete();
    await flush();
    decoder.releaseAll();
    await deleted;
    expect(composer.state().result?.candidates.map((c) => c.word)).toEqual(['good', 'home']);
    expect(composer.state().sel).toBe(1); // min(rank 3, n - 1)
  });

  it('on an empty composer is a logged no-op', async () => {
    const noops: ComposerNoop[] = [];
    composer.onNoop((n) => noops.push(n));
    await composer.delete();
    expect(noops).toEqual([{ action: 'delete', reason: 'empty' }]);
    expect(logger.events).toEqual([{ type: 'noop', action: 'delete', reason: 'empty' }]);
  });

  it('awaits the in-flight decode before popping', async () => {
    void composer.pressKey(2);
    void composer.pressKey(1);
    const deleted = composer.delete();
    await flush();
    expect(composer.state().keys).toEqual([2, 1]);
    decoder.release(1);
    decoder.release(0);
    await deleted;
    expect(composer.state().keys).toEqual([2]);
  });
});

describe('done', () => {
  it('accepts the pending word first, then logs/emits the text and resolves with it', async () => {
    const finished: string[] = [];
    composer.onDone((t) => finished.push(t));
    await type('he');
    await composer.accept();
    await type('good');
    await composer.next();
    const text = await composer.done();
    expect(text).toBe('he home');
    expect(finished).toEqual(['he home']);
    expect(logger.types().slice(-2)).toEqual(['accept', 'done']);
    expect(logger.ofType('done')).toEqual([{ type: 'done', text: 'he home' }]);
  });

  it('awaits an in-flight decode before the implicit accept', async () => {
    void composer.pressKey(2);
    void composer.pressKey(1);
    const done = composer.done();
    await flush();
    decoder.releaseAll();
    expect(await done).toBe('he');
  });

  it('with an invalid pending code still completes, without the invalid word', async () => {
    await type('he');
    await composer.accept();
    await type('hel');
    expect(await composer.done()).toBe('he');
    expect(logger.ofType('noop')).toEqual([{ type: 'noop', action: 'accept', reason: 'no-candidates' }]);
  });

  it('with nothing typed reports an empty text', async () => {
    expect(await composer.done()).toBe('');
  });
});

describe('serialisation, reset and decoder swaps', () => {
  it('runs actions in call order even when issued faster than decodes', async () => {
    void composer.pressKey(G('good')[0]);
    void composer.pressKey(G('good')[1]);
    void composer.pressKey(G('good')[2]);
    void composer.pressKey(G('good')[3]);
    void composer.next();
    void composer.next();
    void composer.accept();
    void composer.pressKey(G('he')[0]);
    void composer.pressKey(G('he')[1]);
    const done = composer.done();
    for (let i = 0; i < 10; i++) {
      await flush();
      decoder.releaseAll();
    }
    expect(await done).toBe('gone he');
    expect(logger.types()).toEqual([
      'key', 'key', 'key', 'key', 'decode', 'next', 'next', 'accept', 'key', 'key', 'decode', 'accept', 'done',
    ]);
  });

  it('reset drops in-flight decodes and queued actions', async () => {
    void composer.pressKey(2);
    const accepted = composer.accept();
    void composer.pressKey(3);
    await flush();
    composer.reset();
    decoder.releaseAll();
    await accepted;
    await flush();
    expect(composer.state()).toEqual({ committed: [], keys: [], result: null, sel: 0, pending: false });
    expect(logger.types()).toEqual(['key']);
    // The composer keeps working afterwards.
    await type('he');
    await composer.accept();
    expect(composer.text()).toBe('he');
  });

  it('setDecoder with the same layout re-decodes the current word with the new decoder', async () => {
    await type('go');
    const other = new ManualDecoder(T9, ['in', 'go']);
    await composer.setDecoder(other);
    expect(other.pending.map((p) => p.req)).toEqual([{ context: [], keys: G('go') }]);
    other.releaseAll();
    await flush();
    expect(composer.state().result?.candidates.map((c) => c.word)).toEqual(['in', 'go']);
  });

  it('setDecoder with a different layout resets the composer', async () => {
    await type('he');
    await composer.accept();
    const acd = new ManualDecoder(getLayout('acd-3'));
    await composer.setDecoder(acd);
    expect(composer.state().committed).toEqual([]);
    expect(composer.layout.id).toBe('acd-3');
    expect(acd.prefetches).toEqual([{ context: [], keys: [] }]);
    expect(() => composer.pressKey(3)).toThrow(RangeError);
  });

  it('subscribe notifies every change and returns an unsubscribe function', async () => {
    const seen: number[] = [];
    const off = composer.subscribe((s) => seen.push(s.keys.length));
    await composer.pressKey(2);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(1);
    off();
    const n = seen.length;
    decoder.releaseAll();
    await flush();
    expect(seen).toHaveLength(n);
  });
});
