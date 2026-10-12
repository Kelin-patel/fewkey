/**
 * `npm run data`: builds web/public/data/lexicon.json and phrases.json from data/raw/
 * (docs/ARCHITECTURE.md §2) and prints summary statistics.
 *
 * Inputs (see docs/research/methodology-data.md §1.1, §2.1):
 *  - data/raw/count_1w.txt, count_2w.txt: Norvig's Web 1T unigram/bigram counts;
 *  - data/raw/phrases2.txt: MacKenzie & Soukoreff (2003), the copy inside PhraseSets.zip
 *    (the standalone download differs on 3 lines, one of them broken).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildLexicon, buildPhrases, LEXICON_SIZE } from './lib/buildData.ts';
import {
  fileSize,
  formatBytes,
  LEXICON_PATH,
  PHRASES_PATH,
  PUBLIC_DATA_DIR,
  RAW_DIR,
  repoRelative,
} from './lib/io.ts';

/** MD5 of the canonical files (methodology-data.md §1.1 and §2.1 table). */
const EXPECTED_MD5: Record<string, string> = {
  'count_1w.txt': '1710e1aa36917a32ba8cee42acf8af4f',
  'count_2w.txt': '44766e613c3750f952b7861ca54a3e49',
  'phrases2.txt': 'd6e578936a39acef81a492ba01670030',
};
/** lexicon.json is served to the browser and committed; keep it small. */
const MAX_LEXICON_BYTES = 8 * 1024 * 1024;

function readRaw(name: string): { text: string; md5: string } {
  const path = join(RAW_DIR, name);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new Error(`${repoRelative(path)} is missing; download it first (see docs/research/methodology-data.md)`);
  }
  const md5 = createHash('md5').update(bytes).digest('hex');
  if (md5 !== EXPECTED_MD5[name]) {
    const msg = `${name}: MD5 ${md5} differs from the canonical ${EXPECTED_MD5[name]}`;
    // A different phrase file changes the study materials, so refuse it outright.
    if (name === 'phrases2.txt') throw new Error(`${msg}; use phrases2.txt from PhraseSets.zip`);
    console.warn(`warning: ${msg}`);
  }
  return { text: bytes.toString('utf8'), md5 };
}

function main(): void {
  const uni = readRaw('count_1w.txt');
  const bi = readRaw('count_2w.txt');
  const phr = readRaw('phrases2.txt');

  const { lexicon, stats } = buildLexicon(uni.text, bi.text, LEXICON_SIZE);
  lexicon.meta = {
    source: 'Norvig count_1w.txt / count_2w.txt (https://norvig.com/ngrams/), Google Web 1T derived',
    md5: { 'count_1w.txt': uni.md5, 'count_2w.txt': bi.md5 },
    filter: '[a-z]+, one-letter words other than a/i dropped, top-N by count',
    cannotFix: 'count(cannot) = max(count_1w(cannot), case-folded count_2w(can not))',
    bigrams: 'case-folded and summed; prev -1 = <s>; both words in lexicon',
  };
  const phrases = buildPhrases(phr.text, new Set(lexicon.words));
  phrases.meta = {
    source: 'MacKenzie & Soukoreff (2003) phrases2.txt from PhraseSets.zip',
    md5: phr.md5,
    lexiconSize: lexicon.size,
  };

  mkdirSync(PUBLIC_DATA_DIR, { recursive: true });
  writeFileSync(LEXICON_PATH, JSON.stringify(lexicon));
  writeFileSync(PHRASES_PATH, JSON.stringify(phrases, null, 1) + '\n');

  const oovWords = new Set(phrases.excluded.flatMap((e) => e.oov));
  const lexBytes = fileSize(LEXICON_PATH);
  const rows: [string, string | number][] = [
    ['count_1w types', stats.unigramTypes.toLocaleString('en-US')],
    ['N (count_1w total)', stats.total.toLocaleString('en-US')],
    ['[a-z]+ candidates (after 1-letter filter)', stats.candidates.toLocaleString('en-US')],
    ['lexicon size', stats.kept.toLocaleString('en-US')],
    ['min kept count', stats.minCount.toLocaleString('en-US')],
    [
      "'cannot' count (1w -> fixed), rank",
      `${stats.cannot.count1w.toLocaleString('en-US')} -> ${stats.cannot.count.toLocaleString('en-US')}, #${stats.cannot.rank}`,
    ],
    ['count_2w lines', stats.bigramLines.toLocaleString('en-US')],
    ['bigrams after case folding', stats.bigramsFolded.toLocaleString('en-US')],
    ['bigrams kept (both in lexicon)', stats.bigramsKept.toLocaleString('en-US')],
    ['  of which start (<s>) bigrams', stats.startBigramsKept.toLocaleString('en-US')],
    ['c(<s>) (all start bigrams)', stats.startTotal.toLocaleString('en-US')],
    ['phrases (all)', phrases.all.length],
    ['phrases eligible', phrases.eligible.length],
    ['phrases excluded', `${phrases.excluded.length} (OOV words: ${[...oovWords].sort().join(', ')})`],
    [repoRelative(LEXICON_PATH), formatBytes(lexBytes)],
    [repoRelative(PHRASES_PATH), formatBytes(fileSize(PHRASES_PATH))],
  ];
  const w = Math.max(...rows.map(([k]) => k.length));
  for (const [k, v] of rows) console.log(`${k.padEnd(w)}  ${v}`);
  if (lexBytes > MAX_LEXICON_BYTES) {
    console.warn(`warning: lexicon.json is ${formatBytes(lexBytes)}, above the ${formatBytes(MAX_LEXICON_BYTES)} budget`);
  }
}

main();
