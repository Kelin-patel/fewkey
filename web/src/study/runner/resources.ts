/**
 * The live resources of a running session: the current block's pointer source and the current
 * condition's decoder. DOM-free (the factories are injected; the app passes createSource and
 * prepareDecoder).
 *
 * Lifetimes:
 *  - a source is created on first use in its block and stopped when another block asks for its
 *    own, and by `release()` (a break, the summary, the runner unmounting);
 *  - one decoder is kept, for the condition being run; asking for another condition drops it
 *    (decoders hold only memory: caches and a trie shared through createDecoder's memo). A failed
 *    preparation is forgotten so that asking again retries.
 * `release()` leaves the object usable, because React StrictMode runs an unmount cleanup and then
 * mounts again; anything needed later is simply created again.
 */
import type { ChannelKind, Condition, Decoder, PointerSource } from '../../core/types.ts';

export interface ResourceFactories {
  createSource(kind: ChannelKind): PointerSource;
  /** Build and warm up (init) a decoder. */
  prepareDecoder(condition: Condition): Promise<Decoder>;
}

export interface SessionResourcesOptions {
  /** Test mode: every block uses the mouse, whatever its channel. */
  mouseForAllChannels?: boolean;
}

export class SessionResources {
  private readonly factories: ResourceFactories;
  private readonly mouseForAll: boolean;
  private block: { index: number; source: PointerSource } | null = null;
  private decoderEntry: { key: string; promise: Promise<Decoder> } | null = null;

  constructor(factories: ResourceFactories, opts: SessionResourcesOptions = {}) {
    this.factories = factories;
    this.mouseForAll = opts.mouseForAllChannels ?? false;
  }

  /** The pointer source of block `blockIndex` (not started: channel setup starts it). */
  source(blockIndex: number, channel: ChannelKind): PointerSource {
    if (this.block?.index !== blockIndex) {
      this.release();
      this.block = { index: blockIndex, source: this.factories.createSource(this.mouseForAll ? 'mouse' : channel) };
    }
    return this.block.source;
  }

  /** The prepared decoder of a condition; the same promise for the same condition. */
  decoder(blockIndex: number, conditionIndex: number, condition: Condition): Promise<Decoder> {
    const key = `${blockIndex}:${conditionIndex}`;
    if (this.decoderEntry?.key === key) return this.decoderEntry.promise;
    const promise = this.factories.prepareDecoder(condition);
    const entry = { key, promise };
    this.decoderEntry = entry;
    promise.catch(() => {
      if (this.decoderEntry === entry) this.decoderEntry = null;
    });
    return promise;
  }

  /** Stop the block's source and drop the decoder. The object can still be used afterwards. */
  release(): void {
    this.block?.source.stop();
    this.block = null;
    this.decoderEntry = null;
  }
}
