import type { DecoderKind, LetterLayout } from '../core/types.ts';
import { createKeymap } from './keymap.ts';
import type { Lexicon } from './lexicon.ts';
import { LLMDecoder, type LLMDecoderOptions } from './LLMDecoder.ts';
import { BigramLM } from './ngram.ts';
import { NgramDecoder, type NgramDecoderOptions } from './NgramDecoder.ts';
import { ScorerClient, type Scorer } from './scorerClient.ts';
import { KeyTrie } from './trie.ts';

export interface CreateDecoderOptions extends NgramDecoderOptions, LLMDecoderOptions {
  /** LLM only: the scorer to use. Default: a new ScorerClient at `scorerBaseUrl`. */
  scorer?: Scorer;
  /** LLM only: server origin for the default ScorerClient ('' in the browser). */
  scorerBaseUrl?: string;
}

// Tries take a moment to build (50k words) and are identical for every decoder of a layout,
// so they are memoised per lexicon and layout. The key includes the groups so that two
// layouts that share an id but differ in grouping can never share a trie.
const trieMemo = new WeakMap<Lexicon, Map<string, KeyTrie>>();
const lmMemo = new WeakMap<Lexicon, BigramLM>();

/** The (memoised) key trie of `layout` over `lexicon`. */
export function getTrie(layout: LetterLayout, lexicon: Lexicon): KeyTrie {
  let perLexicon = trieMemo.get(lexicon);
  if (!perLexicon) trieMemo.set(lexicon, (perLexicon = new Map()));
  const key = `${layout.id}:${layout.groups.join('|')}`;
  let trie = perLexicon.get(key);
  if (!trie) perLexicon.set(key, (trie = KeyTrie.build(lexicon, createKeymap(layout))));
  return trie;
}

/** The (memoised) stupid-backoff bigram LM over `lexicon`. */
export function getBigramLM(lexicon: Lexicon): BigramLM {
  let lm = lmMemo.get(lexicon);
  if (!lm) lmMemo.set(lexicon, (lm = new BigramLM(lexicon)));
  return lm;
}

/** Builds a decoder of `kind` for `layout`. Both kinds share the memoised trie and LM. */
export function createDecoder(kind: 'ngram', layout: LetterLayout, lexicon: Lexicon, opts?: CreateDecoderOptions): NgramDecoder;
export function createDecoder(kind: 'llm', layout: LetterLayout, lexicon: Lexicon, opts?: CreateDecoderOptions): LLMDecoder;
export function createDecoder(
  kind: DecoderKind,
  layout: LetterLayout,
  lexicon: Lexicon,
  opts?: CreateDecoderOptions,
): NgramDecoder | LLMDecoder;
export function createDecoder(
  kind: DecoderKind,
  layout: LetterLayout,
  lexicon: Lexicon,
  opts: CreateDecoderOptions = {},
): NgramDecoder | LLMDecoder {
  const trie = getTrie(layout, lexicon);
  const lm = getBigramLM(lexicon);
  switch (kind) {
    case 'ngram':
      return new NgramDecoder(layout, trie, lm, opts);
    case 'llm': {
      const scorer = opts.scorer ?? new ScorerClient({ baseUrl: opts.scorerBaseUrl });
      return new LLMDecoder(layout, trie, lm, scorer, opts);
    }
    default:
      throw new Error(`unknown decoder kind: ${String(kind)}`);
  }
}
