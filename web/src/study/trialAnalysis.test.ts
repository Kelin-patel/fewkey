import { describe, expect, it } from 'vitest';
import type { LetterLayout, LogEvent, TargetRole } from '../core/types.ts';
import { createKeymap } from '../decoder/keymap.ts';
import { analyzeTrial } from './trialAnalysis.ts';

/** acd-3 (ARCHITECTURE §3): the=[2,1,0], cat=[0,0,2], no=in=on=[1,1]. */
const ACD3: LetterLayout = {
  id: 'acd-3',
  name: 'ACD 3',
  groups: ['abcdefg', 'hijklmno', 'pqrstuvwxyz'],
};
const keymap = createKeymap(ACD3);

/**
 * Emits a trial's events the way the runner and Composer log them (ARCHITECTURE §7, §10):
 * every dwell selection is `step` ms after the previous one, and the Composer events it
 * causes share its timestamp.
 */
class TrialLog {
  readonly events: LogEvent[] = [];
  t = 0;
  private committed: string[] = [];
  private keys: number[] = [];
  private top: string[] = [];
  private sel = 0;
  private readonly step: number;

  constructor(step = 1000) {
    this.step = step;
    this.emit('trial_start', { trial: { index: 0, phrase: '', practice: false } });
  }

  emit(type: string, data: Record<string, unknown> = {}): this {
    this.events.push({ t: this.t, type, ...data });
    return this;
  }

  private select(role: TargetRole, index?: number): void {
    this.t += this.step;
    const id = role === 'letter' ? `letter-${index}` : role;
    this.emit('dwell', { ev: 'select', id, role, index, repeat: false });
  }

  private decode(top: string[], latencyMs: number, fallback: boolean): void {
    this.top = top;
    this.sel = 0;
    this.emit('decode', {
      wordIndex: this.committed.length,
      keys: [...this.keys],
      n: top.length,
      top: top.slice(0, 5),
      stem: top[0] ?? null,
      latencyMs,
      cached: false,
      fallback,
    });
  }

  private commit(): void {
    const word = this.top[this.sel];
    this.emit('accept', { word, rank: this.sel, keys: [...this.keys], top: this.top.slice(0, 5) });
    this.committed.push(word);
    this.keys = [];
    this.top = [];
    this.sel = 0;
  }

  /** One letter key; the decode for the keys so far returns `top` (best first). */
  key(group: number, top: string[] = [], latencyMs = 5, fallback = false): this {
    this.select('letter', group);
    this.emit('key', { group, wordIndex: this.committed.length, keyIndex: this.keys.length });
    this.keys.push(group);
    this.decode(top, latencyMs, fallback);
    return this;
  }

  /** Types `w` with its correct keys; the decode of the full code returns `top`. */
  word(w: string, top: string[] = [w]): this {
    const code = keymap.code(w);
    code.forEach((g, i) => this.key(g, i === code.length - 1 ? top : []));
    return this;
  }

  next(): this {
    this.select('next');
    this.sel = (this.sel + 1) % this.top.length;
    return this.emit('next', { sel: this.sel, n: this.top.length });
  }

  accept(): this {
    this.select('accept');
    this.commit();
    return this;
  }

  deleteKey(top: string[] = []): this {
    this.select('delete');
    this.keys.pop();
    this.emit('delete', { mode: 'key' });
    if (this.keys.length > 0) this.decode(top, 5, false);
    return this;
  }

  /** Delete with no pending keys: restores the last word, re-decodes, selects that word. */
  uncommit(top: string[]): this {
    this.select('delete');
    const word = this.committed.pop() as string;
    this.emit('delete', { mode: 'uncommit', word });
    this.keys = keymap.code(word);
    this.decode(top, 5, false);
    this.sel = Math.max(0, top.indexOf(word));
    return this;
  }

  done(): this {
    this.select('done');
    if (this.keys.length > 0) this.commit();
    return this.emit('done', { text: this.committed.join(' ') });
  }

  end(): this {
    this.t += 50;
    return this.emit('trial_end', { trial: { index: 0, phrase: '', practice: false }, metrics: {} });
  }
}

describe('analyzeTrial', () => {
  it('scores a perfectly typed phrase', () => {
    const log = new TrialLog().word('the').accept().word('cat').accept().done();
    const m = analyzeTrial(log.events, 'the cat', ACD3);
    expect(m).toEqual({
      presented: 'the cat',
      transcribed: 'the cat',
      durationS: 8, // 9 selections, 1 s apart
      chars: 7,
      wpm: 9, // (7 − 1) / 8 s × 60 / 5
      msdErrorRate: 0,
      wer: 0,
      selections: 9,
      letterSelections: 6,
      accepts: 2,
      nexts: 0,
      deletes: 0,
      noops: 0,
      kspc: 9 / 7,
      keyErrors: 0,
      keyErrorRate: 0,
      abortedDwells: 0,
      wordsCommitted: 2,
      wordsCorrect: 2,
      top1Rate: 1,
      meanRankCorrect: 0,
      decodeLatencyP50: 5,
      decodeLatencyP95: 5,
      fallbacks: 0,
      trackingLostMs: 0,
    });
  });

  it('counts a wrong key that is then deleted as one key error', () => {
    // 't' ok, wrong group for 'h', delete, then 'h' and 'e'.
    const log = new TrialLog()
      .key(2)
      .key(2)
      .deleteKey(['p'])
      .key(1)
      .key(0, ['the'])
      .accept()
      .word('cat')
      .accept()
      .done();
    const m = analyzeTrial(log.events, 'the cat', ACD3);
    expect(m.keyErrors).toBe(1);
    expect(m.letterSelections).toBe(7);
    expect(m.keyErrorRate).toBeCloseTo(1 / 7);
    expect(m.deletes).toBe(1);
    expect(m.selections).toBe(11);
    expect(m.transcribed).toBe('the cat');
    expect(m.msdErrorRate).toBe(0);
    expect(m.top1Rate).toBe(1);
  });

  it('records rank 2 reached with two Next presses', () => {
    const log = new TrialLog().key(1).key(1, ['in', 'on', 'no']).next().next().accept().done();
    const m = analyzeTrial(log.events, 'no', ACD3);
    expect(m.transcribed).toBe('no');
    expect(m.nexts).toBe(2);
    expect(m.meanRankCorrect).toBe(2);
    expect(m.top1Rate).toBe(0);
    expect(m.wordsCorrect).toBe(1);
    expect(m.selections).toBe(6);
  });

  it('follows an un-commit and only ranks accepts of the intended word', () => {
    const candidates = ['in', 'on', 'no'];
    const log = new TrialLog()
      .key(1)
      .key(1, candidates)
      .accept() // commits the wrong word "in"
      .uncommit(candidates)
      .next()
      .next()
      .accept()
      .done();
    const m = analyzeTrial(log.events, 'no', ACD3);
    expect(m.transcribed).toBe('no');
    expect(m.accepts).toBe(2);
    expect(m.deletes).toBe(1);
    expect(m.meanRankCorrect).toBe(2);
    expect(m.top1Rate).toBe(0); // the first full-code decode ranked "in" first
    expect(m.keyErrors).toBe(0);
  });

  it('replays accepts and un-commits when the trial has no done event', () => {
    const candidates = ['in', 'on', 'no'];
    const base = new TrialLog().key(1).key(1, candidates).accept();
    expect(analyzeTrial(base.events, 'no', ACD3).transcribed).toBe('in');
    base.uncommit(candidates).next().next().accept();
    expect(analyzeTrial(base.events, 'no', ACD3).transcribed).toBe('no');
  });

  it('scores a wrong committed word', () => {
    const log = new TrialLog().key(1).key(1, ['in', 'no']).accept().done();
    const m = analyzeTrial(log.events, 'no', ACD3);
    expect(m.transcribed).toBe('in');
    expect(m.msdErrorRate).toBe(100);
    expect(m.wer).toBe(100);
    expect(m.wordsCorrect).toBe(0);
    expect(m.wordsCommitted).toBe(1);
    expect(m.meanRankCorrect).toBeNaN();
    expect(m.keyErrors).toBe(0); // the keys were right; the decoder ranking was not
  });

  it('counts the accept performed by Done without counting a selection of Accept', () => {
    const log = new TrialLog().key(1).key(1, ['no']).done();
    const m = analyzeTrial(log.events, 'no', ACD3);
    expect(m.accepts).toBe(1);
    expect(m.selections).toBe(3);
    expect(m.transcribed).toBe('no');
    expect(m.wpm).toBeCloseTo(((2 - 1) / 2) * 12);
  });

  it('uses only the first full-code decode of each word for top-1', () => {
    const log = new TrialLog()
      .key(1)
      .key(1, ['in', 'no']) // miss
      .deleteKey(['n'])
      .key(1, ['no', 'in']) // hit, but not the first
      .accept()
      .done();
    expect(analyzeTrial(log.events, 'no', ACD3).top1Rate).toBe(0);
  });

  it('treats keys beyond the word or the phrase as key errors', () => {
    const log = new TrialLog().key(1).key(1).key(1, ['non']); // "no" has two letters
    expect(analyzeTrial(log.events, 'no', ACD3).keyErrors).toBe(1);
    log.accept().key(0); // a key for a second word that the phrase does not have
    expect(analyzeTrial(log.events, 'no', ACD3).keyErrors).toBe(2);
    // Words with characters outside a–z cannot be typed at all.
    expect(analyzeTrial(new TrialLog().key(0).events, "don't", ACD3).keyErrors).toBe(1);
  });

  it('counts dwell exits at or above 50% progress as aborted', () => {
    const log = new TrialLog();
    for (const progress of [0.2, 0.49, 0.5, 0.95]) {
      log.emit('dwell', { ev: 'exit', id: 'letter-0', role: 'letter', index: 0, progress });
    }
    log.emit('dwell', { ev: 'enter', id: 'next', role: 'next' });
    expect(analyzeTrial(log.events, 'no', ACD3).abortedDwells).toBe(2);
  });

  it('measures tracking loss by sample-and-hold over p events', () => {
    const log = new TrialLog();
    for (const [t, v] of [
      [0, 1],
      [100, 0],
      [200, 0],
      [300, 1],
      [400, 0],
    ]) {
      log.t = t;
      log.emit('p', { x: 10, y: 10, v, rx: 10, ry: 10 });
    }
    log.t = 450;
    log.emit('dwell', { ev: 'enter', id: 'next', role: 'next' });
    // 100→300 and 400→450 (the last sample holds until the window's last event).
    expect(analyzeTrial(log.events, 'no', ACD3).trackingLostMs).toBe(250);
    // trial_end is outside the window, so logging it does not change the result.
    expect(analyzeTrial(log.end().events, 'no', ACD3).trackingLostMs).toBe(250);
  });

  it('reports decode latency percentiles (numpy linear) and fallbacks', () => {
    const log = new TrialLog()
      .key(1, [], 10)
      .key(1, [], 100, true)
      .key(1, [], 30)
      .key(1, [], 40, true)
      .key(1, [], 20);
    const m = analyzeTrial(log.events, 'no', ACD3);
    expect(m.decodeLatencyP50).toBe(30);
    expect(m.decodeLatencyP95).toBeCloseTo(88); // 40 + 0.8 × (100 − 40)
    expect(m.fallbacks).toBe(2);
  });

  it('ignores events outside trial_start … trial_end', () => {
    const log = new TrialLog().word('the').accept().word('cat').accept().done();
    const before: LogEvent[] = [
      { t: -500, type: 'drift', dx: 3, dy: -2, distDeg: 0.1, applied: false },
      { t: -400, type: 'dwell', ev: 'select', id: 'start', role: 'ui' },
    ];
    const ended = log.end().emit('tlx', { rtlx: 40 }).emit('dwell', { ev: 'select', id: 'x', role: 'ui' });
    const reference = analyzeTrial(log.events.slice(0, log.events.length - 3), 'the cat', ACD3);
    expect(analyzeTrial([...before, ...ended.events], 'the cat', ACD3)).toEqual(reference);
    expect(reference.selections).toBe(9);
  });

  it('handles an empty trial', () => {
    const m = analyzeTrial([], '  The  Cat ', ACD3);
    expect(m).toMatchObject({
      presented: 'the cat',
      transcribed: '',
      durationS: 0,
      chars: 0,
      wpm: 0,
      msdErrorRate: 100,
      wer: 100,
      selections: 0,
      kspc: 0,
      keyErrors: 0,
      abortedDwells: 0,
      wordsCommitted: 0,
      wordsCorrect: 0,
      fallbacks: 0,
      trackingLostMs: 0,
    });
    for (const k of [
      'keyErrorRate',
      'top1Rate',
      'meanRankCorrect',
      'decodeLatencyP50',
      'decodeLatencyP95',
    ] as const) {
      expect(m[k]).toBeNaN();
    }
    // Undefined rates travel as null in uploaded JSON.
    expect(JSON.parse(JSON.stringify(m)).top1Rate).toBeNull();
  });

  it('gives zero duration and speed for a single selection', () => {
    const m = analyzeTrial(new TrialLog().key(1, ['in']).events, 'no', ACD3);
    expect(m.durationS).toBe(0);
    expect(m.wpm).toBe(0);
    expect(m.selections).toBe(1);
  });

  it('ignores malformed events instead of throwing', () => {
    const junk: LogEvent[] = [
      { t: 1, type: 'trial_start' },
      { t: 2, type: 'key' },
      { t: 3, type: 'decode', keys: 'x', latencyMs: '5' },
      { t: 4, type: 'accept' },
      { t: 5, type: 'p' },
    ];
    const m = analyzeTrial(junk, 'no', ACD3);
    expect(m.keyErrors).toBe(1);
    expect(m.accepts).toBe(1);
    expect(m.decodeLatencyP50).toBeNaN();
  });
});
