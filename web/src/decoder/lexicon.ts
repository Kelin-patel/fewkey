/**
 * Word list with unigram and bigram counts (Norvig count_1w / count_2w; see
 * docs/ARCHITECTURE.md §2). Built offline by tools/build-data.ts into
 * web/public/data/lexicon.json.
 *
 * Index order is frequency rank: words[0] is the most frequent word and counts are
 * non-increasing. Bigrams are stored as three parallel arrays sorted by (prev, next), where
 * prev = -1 (START) is the sentence-start token <s>.
 */

/** Previous-word index meaning "sentence start" (<s>). */
export const START = -1;

/** Format version written by tools/build-data.ts; bumped on any incompatible change. */
export const LEXICON_FORMAT_VERSION = 1;

export interface LexiconJSON {
  version: number;
  /** Number of words (= words.length). */
  size: number;
  /**
   * N for unigram probabilities: the total token count of the full count_1w file (all
   * 333,333 types, not only the kept ones), i.e. the corpus size the counts come from.
   */
  total: number;
  /** c(<s>): sum of all sentence-start bigram counts in count_2w (after case folding). */
  startTotal: number;
  words: string[];
  counts: number[];
  bigrams: { prev: number[]; next: number[]; count: number[] };
  /** Free-form provenance (source files, filters); not used by the decoder. */
  meta?: Record<string, unknown>;
}

export class Lexicon {
  readonly size: number;
  readonly total: number;
  readonly startTotal: number;
  /** Number of stored bigram pairs (including <s> pairs). */
  readonly numBigrams: number;

  private readonly words: string[];
  private readonly counts: Float64Array;
  private readonly indexOf: Map<string, number>;
  /** CSR row pointers: bigrams with prev = p occupy [rowStart[p+1], rowStart[p+2]). */
  private readonly rowStart: Int32Array;
  private readonly next: Int32Array;
  private readonly pairCount: Float64Array;

  private constructor(json: LexiconJSON) {
    this.size = json.words.length;
    this.total = json.total;
    this.startTotal = json.startTotal;
    this.words = json.words;
    this.counts = Float64Array.from(json.counts);
    this.indexOf = new Map(json.words.map((w, i) => [w, i]));

    const { prev, next, count } = json.bigrams;
    this.numBigrams = prev.length;
    this.next = Int32Array.from(next);
    this.pairCount = Float64Array.from(count);
    // Rows are indexed by prev + 1 so that START (-1) maps to row 0.
    this.rowStart = new Int32Array(this.size + 2);
    for (const p of prev) this.rowStart[p + 2]++;
    for (let r = 1; r < this.rowStart.length; r++) this.rowStart[r] += this.rowStart[r - 1];
  }

  /**
   * Validates and indexes a parsed lexicon.json. Throws if the arrays are inconsistent, so a
   * stale or truncated file fails loudly instead of silently mis-ranking.
   */
  static fromJSON(json: LexiconJSON): Lexicon {
    if (json.version !== LEXICON_FORMAT_VERSION) {
      throw new Error(
        `lexicon format version ${json.version} != ${LEXICON_FORMAT_VERSION}; rebuild with \`npm run data\``,
      );
    }
    const n = json.words.length;
    if (json.size !== n || json.counts.length !== n) {
      throw new Error(`lexicon: size ${json.size}, ${n} words, ${json.counts.length} counts`);
    }
    for (let i = 1; i < n; i++) {
      if (json.counts[i] > json.counts[i - 1]) {
        throw new Error(`lexicon: counts must be non-increasing (index ${i}, '${json.words[i]}')`);
      }
    }
    if (!(json.total > 0) || !(json.startTotal > 0)) {
      throw new Error('lexicon: total and startTotal must be positive');
    }
    const { prev, next, count } = json.bigrams;
    if (next.length !== prev.length || count.length !== prev.length) {
      throw new Error('lexicon: bigram arrays differ in length');
    }
    for (let j = 0; j < prev.length; j++) {
      const p = prev[j];
      const w = next[j];
      if (p < START || p >= n || w < 0 || w >= n || !(count[j] > 0)) {
        throw new Error(`lexicon: invalid bigram #${j} (${p}, ${w}, ${count[j]})`);
      }
      if (j > 0 && (p < prev[j - 1] || (p === prev[j - 1] && w <= next[j - 1]))) {
        throw new Error(`lexicon: bigrams not strictly sorted by (prev, next) at #${j}`);
      }
    }
    return new Lexicon(json);
  }

  /** Index of `word`, or -1 when it is not in the lexicon. */
  index(word: string): number {
    return this.indexOf.get(word) ?? -1;
  }

  has(word: string): boolean {
    return this.indexOf.has(word);
  }

  word(i: number): string {
    return this.words[i];
  }

  /** Unigram count c(w). */
  count(i: number): number {
    return this.counts[i];
  }

  /** Natural-log unigram probability ln(c(w) / N). */
  logUnigram(i: number): number {
    return Math.log(this.counts[i] / this.total);
  }

  /**
   * History count c(p) used as the bigram denominator: c(<s>) = startTotal for START,
   * otherwise the unigram count of p.
   */
  contextCount(prev: number): number {
    return prev === START ? this.startTotal : this.counts[prev];
  }

  /** Bigram count c(prev, next); prev = START for <s>. Returns 0 for an unseen pair. */
  bigramCount(prev: number, next: number): number {
    let lo = this.rowStart[prev + 1];
    let hi = this.rowStart[prev + 2] - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const w = this.next[mid];
      if (w === next) return this.pairCount[mid];
      if (w < next) lo = mid + 1;
      else hi = mid - 1;
    }
    return 0;
  }
}

/**
 * Browser loader: fetches and indexes the generated lexicon (default `/data/lexicon.json`,
 * served from web/public). Node tools read the file themselves and call `Lexicon.fromJSON`.
 */
export async function loadLexicon(
  url = '/data/lexicon.json',
  fetchImpl: typeof fetch = fetch,
): Promise<Lexicon> {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`loading ${url}: HTTP ${res.status}`);
  return Lexicon.fromJSON((await res.json()) as LexiconJSON);
}
