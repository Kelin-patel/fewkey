import { describe, expect, it, vi } from 'vitest';
import type { ChannelKind, Condition, Decoder } from '../../core/types.ts';
import { BaseSource } from '../../input/sourceBase.ts';
import { SessionResources, type ResourceFactories } from './resources.ts';

class FakeSource extends BaseSource {
  readonly kind: ChannelKind;
  stops = 0;
  constructor(kind: ChannelKind) {
    super();
    this.kind = kind;
  }
  async start(): Promise<void> {}
  stop(): void {
    this.stops++;
  }
  applyOffset(): void {}
  info(): Record<string, unknown> {
    return {};
  }
}

const COND: Condition = { channel: 'head', keys: 5, decoder: 'llm', layoutId: 'acd-5' };

function factories() {
  const sources: FakeSource[] = [];
  const f: ResourceFactories = {
    createSource: (kind) => {
      const s = new FakeSource(kind);
      sources.push(s);
      return s;
    },
    prepareDecoder: vi.fn(async (c: Condition) => ({ kind: c.decoder }) as unknown as Decoder),
  };
  return { f, sources };
}

describe('SessionResources', () => {
  it('creates one source per block and stops it when the next block asks', () => {
    const { f, sources } = factories();
    const r = new SessionResources(f);
    const a = r.source(0, 'head');
    expect(r.source(0, 'head')).toBe(a);
    const b = r.source(1, 'gaze');
    expect(b).not.toBe(a);
    expect(sources.map((s) => [s.kind, s.stops])).toEqual([
      ['head', 1],
      ['gaze', 0],
    ]);
  });

  it('substitutes the mouse for every channel in test mode', () => {
    const { f } = factories();
    const r = new SessionResources(f, { mouseForAllChannels: true });
    expect(r.source(0, 'gaze').kind).toBe('mouse');
  });

  it('keeps one decoder: the same promise per condition, a new one for the next condition', async () => {
    const { f } = factories();
    const r = new SessionResources(f);
    const p = r.decoder(0, 1, COND);
    expect(r.decoder(0, 1, COND)).toBe(p);
    const q = r.decoder(0, 2, { ...COND, decoder: 'ngram' });
    expect(q).not.toBe(p);
    expect(r.decoder(0, 1, COND)).not.toBe(p); // the earlier condition's decoder was dropped
    expect(f.prepareDecoder).toHaveBeenCalledTimes(3);
    await expect(q).resolves.toMatchObject({ kind: 'ngram' });
  });

  it('forgets a failed preparation so that asking again retries', async () => {
    const { f } = factories();
    vi.mocked(f.prepareDecoder).mockRejectedValueOnce(new Error('lexicon missing'));
    const r = new SessionResources(f);
    await expect(r.decoder(0, 0, COND)).rejects.toThrow('lexicon missing');
    await expect(r.decoder(0, 0, COND)).resolves.toMatchObject({ kind: 'llm' });
  });

  it('release stops the source, drops the decoder and leaves the object usable (StrictMode)', () => {
    const { f, sources } = factories();
    const r = new SessionResources(f);
    r.source(0, 'head');
    const p = r.decoder(0, 0, COND);
    r.release();
    r.release(); // idempotent
    expect(sources[0].stops).toBe(1);
    expect(r.decoder(0, 0, COND)).not.toBe(p);
    expect(r.source(0, 'head')).not.toBe(sources[0]);
  });
});
