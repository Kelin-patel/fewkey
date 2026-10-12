/**
 * `npm run simulate`: offline decoder accuracy by oracle-key replay of the eligible phrases
 * (ARCHITECTURE §11; method in tools/lib/simulation.ts).
 *
 *   npm run simulate -- [--decoders ngram,llm] [--layouts acd-3,acd-5,acd-8 | all] [--limit N]
 *                       [--server http://127.0.0.1:8765] [--concurrency 4] [--out analysis/out]
 *
 * Writes analysis/out/offline_sim.csv (one row per layout × decoder: the contextual ambiguity
 * covariates for the entry-rate model) and offline_sim_words.csv (one row per word, oracle
 * history). Rows for layout × decoder pairs not in this run are kept, so the n-gram and LLM
 * decoders can be simulated in separate runs. The LLM decoder is skipped with a warning when
 * the scoring server is unreachable.
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { DecoderKind, LetterLayout } from '../src/core/types.ts';
import { createDecoder } from '../src/decoder/createDecoder.ts';
import { createKeymap } from '../src/decoder/keymap.ts';
import { DEFAULT_POOL_SIZE } from '../src/decoder/LLMDecoder.ts';
import { NODE_SCORER_URL, ScorerClient } from '../src/decoder/scorerClient.ts';
import { getLayout, LAYOUTS } from '../src/keyboard/layouts.ts';
import {
  ANALYSIS_OUT_DIR,
  readLexicon,
  readPhrases,
  readSimpleCsv,
  repoRelative,
  writeCsv,
  type CsvRow,
} from './lib/io.ts';
import { mapPool, replayPhrase, summarize, type SimSummary } from './lib/simulation.ts';

/**
 * Candidates ranked per word: the LLM pool size, for both decoders, so ranks are comparable
 * (the n-gram order of that pool is the n-gram decoder's ranking).
 */
const CANDIDATE_CAP = DEFAULT_POOL_SIZE;
/** Generous limits so that a slow server yields LLM results, not n-gram fallbacks. */
const LLM_TIMEOUT_MS = 120_000;
const DEFAULT_LAYOUTS = ['acd-3', 'acd-5', 'acd-8'];

const SUMMARY_COLUMNS = [
  'layout', 'k', 'decoder', 'model', 'lexiconSize', 'candidateCap', 'phrases', 'words', 'misses',
  'top1', 'top3', 'top5', 'top20', 'mrr', 'meanRank', 'hCtxBits', 'meanEntropyBits',
  'werOraclePct', 'werDecodedPct', 'phraseAcc', 'fallbacks', 'meanLatencyMs',
] as const;
const WORD_COLUMNS = [
  'layout', 'decoder', 'phraseIndex', 'wordIndex', 'word', 'rank', 'nCandidates',
  'entropyBits', 'surprisalBits', 'top',
] as const;

interface Options {
  decoders: DecoderKind[];
  layouts: LetterLayout[];
  limit: number;
  server: string;
  concurrency: number;
  outDir: string;
}

function parseOptions(): Options {
  const { values } = parseArgs({
    options: {
      decoders: { type: 'string', default: 'ngram,llm' },
      layouts: { type: 'string', default: DEFAULT_LAYOUTS.join(',') },
      limit: { type: 'string' },
      server: { type: 'string', default: NODE_SCORER_URL },
      concurrency: { type: 'string', default: '4' },
      out: { type: 'string', default: ANALYSIS_OUT_DIR },
    },
  });
  const decoders = values.decoders.split(',').map((d) => {
    if (d !== 'ngram' && d !== 'llm') throw new Error(`unknown decoder '${d}' (ngram, llm)`);
    return d as DecoderKind;
  });
  const layouts = values.layouts === 'all' ? Object.values(LAYOUTS) : values.layouts.split(',').map(getLayout);
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  const concurrency = Number(values.concurrency);
  if (!(limit > 0) || !(concurrency >= 1)) throw new Error('--limit and --concurrency must be positive');
  return { decoders, layouts, limit, server: values.server, concurrency, outDir: values.out };
}

/** Model name of a reachable, ready server, or null (with a warning) otherwise. */
async function probeServer(server: string): Promise<string | null> {
  try {
    const health = await new ScorerClient({ baseUrl: server, timeoutMs: 3000 }).health();
    if (!health.ready) {
      const why = health.error ? `failed to load: ${health.error}` : 'still loading';
      console.warn(`warning: LLM server at ${server} is not ready (model ${health.model ?? '?'} ${why}); skipping llm`);
      return null;
    }
    return health.model ?? 'unknown';
  } catch (err) {
    console.warn(`warning: LLM server unreachable at ${server} (${err instanceof Error ? err.message : err}); skipping llm`);
    return null;
  }
}

/** Replaces the rows of the (layout, decoder) pairs that were re-run; keeps the others. */
function mergeRows(path: string, fresh: CsvRow[], ran: Set<string>): CsvRow[] {
  const kept = readSimpleCsv(path).filter((r) => !ran.has(`${r.layout}/${r.decoder}`));
  const order = (r: CsvRow) =>
    Object.keys(LAYOUTS).indexOf(String(r.layout)) * 10 + (r.decoder === 'ngram' ? 0 : 1);
  // Array.prototype.sort is stable, so rows of one pair keep their phrase/word order.
  return [...kept, ...fresh].sort((a, b) => order(a) - order(b));
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

async function main(): Promise<void> {
  const opts = parseOptions();
  const lex = readLexicon();
  const phrases = readPhrases().eligible.slice(0, opts.limit);
  const refs = phrases.map((p) => p.split(' '));
  const nWords = refs.reduce((s, r) => s + r.length, 0);
  console.log(`${phrases.length} eligible phrases, ${nWords} words; lexicon ${lex.size.toLocaleString('en-US')} words`);

  const models: Partial<Record<DecoderKind, string>> = { ngram: 'stupid-backoff bigram' };
  if (opts.decoders.includes('llm')) {
    const model = await probeServer(opts.server);
    if (model !== null) models.llm = model;
  }
  const decoders = opts.decoders.filter((d) => models[d] !== undefined);

  const summaries: CsvRow[] = [];
  const wordRows: CsvRow[] = [];
  const ran = new Set<string>();
  for (const layout of opts.layouts) {
    const keymap = createKeymap(layout);
    for (const kind of decoders) {
      const decoder =
        kind === 'ngram'
          ? createDecoder('ngram', layout, lex, { maxCandidates: CANDIDATE_CAP })
          : createDecoder('llm', layout, lex, {
              maxCandidates: CANDIDATE_CAP,
              poolSize: CANDIDATE_CAP,
              timeoutMs: LLM_TIMEOUT_MS,
              scorer: new ScorerClient({ baseUrl: opts.server, timeoutMs: LLM_TIMEOUT_MS }),
            });
      const t0 = performance.now();
      const concurrency = kind === 'ngram' ? 1 : opts.concurrency;
      const oracle = await mapPool(refs, concurrency, (words, i) => replayPhrase(decoder, keymap, words, i, 'oracle'));
      const decoded = await mapPool(refs, concurrency, (words, i) => replayPhrase(decoder, keymap, words, i, 'decoded'));
      const s: SimSummary = summarize(refs, oracle, decoded);
      ran.add(`${layout.id}/${kind}`);
      summaries.push({
        layout: layout.id,
        k: layout.groups.length,
        decoder: kind,
        model: models[kind] ?? null,
        lexiconSize: lex.size,
        candidateCap: CANDIDATE_CAP,
        ...s,
      });
      for (const o of oracle.flatMap((r) => r.outcomes)) {
        wordRows.push({
          layout: layout.id,
          decoder: kind,
          phraseIndex: o.phraseIndex,
          wordIndex: o.wordIndex,
          word: o.word,
          rank: o.rank,
          nCandidates: o.nCandidates,
          entropyBits: o.entropyBits,
          surprisalBits: o.surprisalBits,
          top: o.top,
        });
      }
      console.log(
        `${layout.id.padEnd(7)} ${kind.padEnd(5)} top1 ${pct(s.top1)}  top3 ${pct(s.top3)}  top5 ${pct(s.top5)}` +
          `  MRR ${s.mrr.toFixed(3)}  E[next] ${s.meanRank.toFixed(3)}  H_ctx ${s.hCtxBits.toFixed(3)} b` +
          `  WER ${s.werOraclePct.toFixed(1)}% / ${s.werDecodedPct.toFixed(1)}% (oracle/decoded)` +
          `  misses ${s.misses}  fallbacks ${s.fallbacks}  ${((performance.now() - t0) / 1000).toFixed(1)} s`,
      );
      if (s.fallbacks > 0) console.warn(`warning: ${s.fallbacks} decodes fell back to n-gram ranking`);
    }
  }

  if (ran.size === 0) {
    console.warn('nothing was simulated; output files left unchanged');
    return;
  }
  const summaryPath = join(opts.outDir, 'offline_sim.csv');
  const wordsPath = join(opts.outDir, 'offline_sim_words.csv');
  writeCsv(summaryPath, SUMMARY_COLUMNS, mergeRows(summaryPath, summaries, ran));
  writeCsv(wordsPath, WORD_COLUMNS, mergeRows(wordsPath, wordRows, ran));
  console.log(`wrote ${repoRelative(summaryPath)} and ${repoRelative(wordsPath)}`);
}

await main();
