/**
 * A tiny in-memory Decoder for the dev playground and UI tests: ~400 frequent English words ranked
 * by frequency, matched by key code, with an artificial asynchronous latency. It implements the
 * Decoder contract (exact-length candidates best first; a display stem from the most frequent
 * word with the typed prefix; null stem for an impossible code) but has no language model, so its
 * rankings ignore context. The real decoders live in src/decoder/.
 */

import type { DecodeRequest, DecodeResult, Decoder, LetterLayout } from '../core/types.ts';

/** Common English words, most frequent first (rough order from general-English frequency lists). */
const WORD_LIST = `
the of and to a in is it you that he was for on are with as i his they be at one have this from
or had by not word but what some we can out other were all there when up use your how said an each
she which do their time if will way about many then them write would like so these her long make
thing see him two has look more day could go come did number sound no most people my over know
water than call first who may down side been now find any new work part take get place made live
where after back little only round man year came show every good me give our under name very
through just form sentence great think say help low line differ turn cause much mean before move
right boy old too same tell does set three want air well also play small end put home read hand
port large spell add even land here must big high such follow act why ask men change went light
kind off need house picture try us again animal point mother world near build self earth father
head stand own page should country found answer school grow study still learn plant cover food sun
four between state keep eye never last let thought city tree cross farm hard start might story saw
far sea draw left late run while press close night real life few north open seem together next
white children begin got walk example ease paper group always music those both mark often letter
until mile river car feet care second book carry took science eat room friend began idea fish
mountain stop once base hear horse cut sure watch color face wood main enough plain girl usual
young ready above ever red list though feel talk bird soon body dog family direct pose leave song
measure door product black short numeral class wind question happen complete ship area half rock
order fire south problem piece told knew pass since top whole king space heard best hour better
true during hundred five remember step early hold west ground interest reach fast verb sing listen
six table travel less morning ten simple several vowel toward war lay against pattern slow center
love person money serve appear road map rain rule govern pull cold notice voice unit power town
fine certain fly fall lead cry dark machine note wait plan figure star box noun field rest correct
able pound done beauty drive stood contain front teach week final gave green oh quick develop ocean
warm free minute strong special mind behind clear tail produce fact street inch multiply nothing
course stay wheel full force blue object decide surface deep moon island foot system busy test
record boat common gold possible plane age dry wonder laugh thousand ago ran check game shape
hello brown fox jumps lazy hood gone thank thanks please sorry yes okay today tomorrow tonight
`;

export const FAKE_WORDS: readonly string[] = [...new Set(WORD_LIST.split(/\s+/).filter(Boolean))];

export interface FakeDecoderOptions {
  /** Artificial latency in ms: a fixed value or a [min, max] range (default [10, 40]). */
  latencyMs?: number | [number, number];
  /** Word list, most frequent first (default FAKE_WORDS). */
  words?: readonly string[];
  /** Cap on returned candidates (default 20, like NgramDecoder). */
  maxCandidates?: number;
}

export function createFakeDecoder(layout: LetterLayout, opts: FakeDecoderOptions = {}): Decoder {
  const words = opts.words ?? FAKE_WORDS;
  const maxCandidates = opts.maxCandidates ?? 20;
  const [minLatency, maxLatency] = Array.isArray(opts.latencyMs)
    ? opts.latencyMs
    : [opts.latencyMs ?? 10, opts.latencyMs ?? 40];

  const groupOf = new Map<string, number>();
  layout.groups.forEach((g, i) => [...g].forEach((ch) => groupOf.set(ch, i)));
  const coded = words
    .map((word, rank) => ({ word, rank, code: [...word].map((ch) => groupOf.get(ch) ?? -1) }))
    .filter((c) => !c.code.includes(-1));

  const startsWith = (code: number[], keys: number[]) => keys.every((k, i) => code[i] === k);

  function lookup(keys: number[]): Omit<DecodeResult, 'latencyMs'> {
    const matches = coded.filter((c) => c.code.length >= keys.length && startsWith(c.code, keys));
    const exact = matches.filter((c) => c.code.length === keys.length).slice(0, maxCandidates);
    return {
      // Score = log of a Zipf-like weight from the word's rank, so higher is better.
      candidates: exact.map((c) => ({ word: c.word, score: -Math.log(c.rank + 1) })),
      stem: matches.length > 0 ? matches[0].word.slice(0, keys.length) : null,
      cached: false,
      fallback: false,
    };
  }

  return {
    kind: 'ngram',
    layout,
    init: () => Promise.resolve(),
    decode(req: DecodeRequest): Promise<DecodeResult> {
      const t0 = performance.now();
      const result = lookup(req.keys);
      const delay = minLatency + Math.random() * (maxLatency - minLatency);
      return new Promise((resolve) =>
        setTimeout(() => resolve({ ...result, latencyMs: performance.now() - t0 }), delay),
      );
    },
    prefetch: () => undefined,
  };
}
