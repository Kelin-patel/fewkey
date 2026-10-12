/** Decoders for ambiguous key sequences (docs/ARCHITECTURE.md §8). DOM-free. */
export { createKeymap, keysKey, type Keymap } from './keymap.ts';
export { Lexicon, loadLexicon, START, LEXICON_FORMAT_VERSION, type LexiconJSON } from './lexicon.ts';
export { KeyTrie, TOP_PER_NODE } from './trie.ts';
export { BigramLM, STUPID_BACKOFF_ALPHA, UNKNOWN_PREV } from './ngram.ts';
export { ngramRank, ngramStem } from './ranking.ts';
export { NgramDecoder, DEFAULT_MAX_CANDIDATES, type NgramDecoderOptions } from './NgramDecoder.ts';
export {
  LLMDecoder,
  DEFAULT_POOL_SIZE,
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_CACHE_LIMIT,
  type LLMDecoderOptions,
  type LLMDecoderStats,
} from './LLMDecoder.ts';
export {
  ScorerClient,
  ScorerError,
  defaultScorerBaseUrl,
  NODE_SCORER_URL,
  MAX_CANDIDATES_PER_REQUEST,
  DEFAULT_REQUEST_TIMEOUT_MS,
  type Scorer,
  type ScorerClientOptions,
  type ScorerErrorKind,
  type ScorerHealth,
  type ScoreResponse,
} from './scorerClient.ts';
export { createDecoder, getTrie, getBigramLM, type CreateDecoderOptions } from './createDecoder.ts';
