/**
 * Pure builders for web/public/data/{lexicon,phrases}.json (docs/ARCHITECTURE.md §2).
 * Data quirks handled here are documented in docs/research/methodology-data.md §1.1 and §2.1.
 */
import { LEXICON_FORMAT_VERSION, START, type LexiconJSON } from '../../src/decoder/lexicon.ts';
import type { PhrasesJSON } from './io.ts';

/**
 * Number of words kept (ARCHITECTURE §2: LEXICON_SIZE). At 50k, 478 of the 500 phrases are
 * covered: methodology-data.md §1.1 reports 475 without the `cannot` fix, which adds the three
 * phrases containing "cannot".
 */
export const LEXICON_SIZE = 50_000;

/** The token count_2w uses for "start of sentence". */
const NORVIG_START = '<S>';
const WORD_RE = /^[a-z]+$/;

/**
 * Lexicon membership filter: lowercase a–z only, and no one-letter words except "a" and "i"
 * (every single letter is frequent in web counts; methodology-data.md §2.1).
 */
export function isLexiconWord(w: string): boolean {
  return WORD_RE.test(w) && (w.length > 1 || w === 'a' || w === 'i');
}

/** Parses Norvig's `key<TAB>count` lines, in file order. */
export function parseCounts(text: string, file: string): [string, number][] {
  const out: [string, number][] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, n) => {
    if (line.length === 0) return;
    const tab = line.lastIndexOf('\t');
    const count = Number(line.slice(tab + 1));
    if (tab <= 0 || !Number.isSafeInteger(count) || count <= 0) {
      throw new Error(`${file}:${n + 1}: expected "key<TAB>count", got ${JSON.stringify(line)}`);
    }
    out.push([line.slice(0, tab), count]);
  });
  return out;
}

export interface LexiconBuildStats {
  unigramTypes: number;
  /** N: total of all count_1w counts (the corpus size). */
  total: number;
  candidates: number;
  kept: number;
  /** Count of the least frequent kept word. */
  minCount: number;
  cannot: { count1w: number; canNot: number; count: number; rank: number };
  bigramLines: number;
  /** Distinct pairs after case folding. */
  bigramsFolded: number;
  bigramsKept: number;
  startBigramsKept: number;
  startTotal: number;
}

/**
 * Builds the lexicon from the contents of count_1w.txt and count_2w.txt:
 *  - unigrams: `isLexiconWord` words, sorted by count (stable), top `size`;
 *  - `cannot` fix: count(cannot) = max(count_1w(cannot), count_2w(can not)), applied before the
 *    top-`size` cut, because the web tokeniser split most occurrences into "can not";
 *  - bigrams: case folded and summed ("I can" + "i can"), `<S> w` mapped to prev = START,
 *    kept only when both words are in the lexicon;
 *  - startTotal = c(<s>), the sum of all start-bigram counts (before the lexicon filter);
 *  - total = N, the sum of all count_1w counts.
 */
export function buildLexicon(
  unigramText: string,
  bigramText: string,
  size: number = LEXICON_SIZE,
): { lexicon: LexiconJSON; stats: LexiconBuildStats } {
  const unigrams = parseCounts(unigramText, 'count_1w.txt');
  const total = unigrams.reduce((s, [, c]) => s + c, 0);

  const folded = new Map<string, number>();
  let startTotal = 0;
  const bigramLines = parseCounts(bigramText, 'count_2w.txt');
  for (const [key, c] of bigramLines) {
    const sp = key.indexOf(' ');
    if (sp <= 0 || key.indexOf(' ', sp + 1) !== -1) throw new Error(`count_2w.txt: bad bigram key ${JSON.stringify(key)}`);
    const a = key.slice(0, sp);
    const prev = a === NORVIG_START ? NORVIG_START : a.toLowerCase();
    const k = `${prev} ${key.slice(sp + 1).toLowerCase()}`;
    folded.set(k, (folded.get(k) ?? 0) + c);
    if (prev === NORVIG_START) startTotal += c;
  }

  const count1w = unigrams.find(([w]) => w === 'cannot')?.[1] ?? 0;
  const canNot = folded.get('can not') ?? 0;
  const cannotCount = Math.max(count1w, canNot);
  const candidates = unigrams
    .filter(([w]) => isLexiconWord(w))
    .map(([w, c]): [string, number] => [w, w === 'cannot' ? cannotCount : c])
    .sort((x, y) => y[1] - x[1]); // stable: ties keep count_1w order
  const kept = candidates.slice(0, size);
  const words = kept.map(([w]) => w);
  const counts = kept.map(([, c]) => c);
  const index = new Map(words.map((w, i) => [w, i]));

  const pairs: [number, number, number][] = [];
  for (const [k, c] of folded) {
    const sp = k.indexOf(' ');
    const a = k.slice(0, sp);
    const p = a === NORVIG_START ? START : (index.get(a) ?? null);
    const w = index.get(k.slice(sp + 1));
    if (p !== null && w !== undefined) pairs.push([p, w, c]);
  }
  pairs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);

  const lexicon: LexiconJSON = {
    version: LEXICON_FORMAT_VERSION,
    size: words.length,
    total,
    startTotal,
    words,
    counts,
    bigrams: {
      prev: pairs.map((t) => t[0]),
      next: pairs.map((t) => t[1]),
      count: pairs.map((t) => t[2]),
    },
  };
  const stats: LexiconBuildStats = {
    unigramTypes: unigrams.length,
    total,
    candidates: candidates.length,
    kept: words.length,
    minCount: counts[counts.length - 1] ?? 0,
    cannot: { count1w, canNot, count: cannotCount, rank: words.indexOf('cannot') + 1 },
    bigramLines: bigramLines.length,
    bigramsFolded: folded.size,
    bigramsKept: pairs.length,
    startBigramsKept: pairs.filter((t) => t[0] === START).length,
    startTotal,
  };
  return { lexicon, stats };
}

/**
 * Builds phrases.json from phrases2.txt: each non-empty line normalised with trim +
 * lowercase; a phrase is eligible when every word is in `lexiconWords`.
 */
export function buildPhrases(phraseText: string, lexiconWords: ReadonlySet<string>): PhrasesJSON {
  const all = phraseText
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length > 0);
  const eligible: string[] = [];
  const excluded: PhrasesJSON['excluded'] = [];
  for (const phrase of all) {
    const oov = [...new Set(phrase.split(/\s+/).filter((w) => !lexiconWords.has(w)))];
    if (oov.length === 0) eligible.push(phrase);
    else excluded.push({ phrase, oov });
  }
  return { all, eligible, excluded };
}
