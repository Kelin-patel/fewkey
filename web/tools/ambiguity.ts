/**
 * `npm run ambiguity`: context-free ambiguity of every letter layout (ARCHITECTURE §3, §11),
 * on the lexicon (token-weighted by unigram counts) and on the eligible phrase tokens. Prints a
 * table and writes analysis/out/ambiguity.csv. Definitions: tools/lib/ambiguityMetrics.ts.
 *
 *   npm run ambiguity [-- --layouts acd-3,acd-5]
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { getTrie } from '../src/decoder/createDecoder.ts';
import { createKeymap } from '../src/decoder/keymap.ts';
import { getLayout, LAYOUTS } from '../src/keyboard/layouts.ts';
import { codeGroups, lexiconAmbiguity, tokenAmbiguity, type AmbiguityMetrics } from './lib/ambiguityMetrics.ts';
import { ANALYSIS_OUT_DIR, readLexicon, readPhrases, repoRelative, writeCsv, type CsvRow } from './lib/io.ts';

const COLUMNS = [
  'layout', 'k', 'groups', 'corpus', 'lexiconSize', 'weight', 'tokens',
  'da1', 'da3', 'da5', 'eRank', 'eNext', 'hBits', 'kspc', 'sameKeyRate',
  'codes', 'uniqueTypes', 'maxList',
] as const;

function main(): void {
  const { values } = parseArgs({ options: { layouts: { type: 'string' } } });
  const layouts = values.layouts ? values.layouts.split(',').map(getLayout) : Object.values(LAYOUTS);
  const lex = readLexicon();
  const tokens = readPhrases().eligible.flatMap((p) => p.split(' '));

  const rows: CsvRow[] = [];
  for (const layout of layouts) {
    const keymap = createKeymap(layout);
    const groups = codeGroups(lex, keymap, getTrie(layout, lex));
    let unique = 0;
    let maxList = 0;
    for (let i = 0; i < lex.size; i++) {
      if (groups.groupSize[i] === 1) unique++;
      maxList = Math.max(maxList, groups.groupSize[i]);
    }
    const base = { layout: layout.id, k: layout.groups.length, groups: layout.groups.join('|'), lexiconSize: lex.size };
    const row = (corpus: string, m: AmbiguityMetrics, extra: Partial<CsvRow>): CsvRow => ({
      ...base,
      corpus,
      weight: m.weight,
      tokens: null,
      da1: m.da1,
      da3: m.da3,
      da5: m.da5,
      eRank: m.eRank,
      eNext: m.eRank - 1,
      hBits: m.hBits,
      kspc: m.kspc,
      sameKeyRate: m.sameKeyRate,
      codes: null,
      uniqueTypes: null,
      maxList: null,
      ...extra,
    });
    rows.push(
      row('lexicon', lexiconAmbiguity(lex, keymap, groups), {
        codes: groups.codes,
        uniqueTypes: unique / lex.size,
        maxList,
      }),
    );
    rows.push(row('phrases', tokenAmbiguity(lex, keymap, groups, tokens), { tokens: tokens.length }));
  }

  const out = join(ANALYSIS_OUT_DIR, 'ambiguity.csv');
  writeCsv(out, COLUMNS, rows);
  printTable(rows);
  console.log(`\nlexicon: ${lex.size.toLocaleString('en-US')} words; phrases: ${tokens.length} tokens`);
  console.log(`wrote ${repoRelative(out)}`);
}

function printTable(rows: readonly CsvRow[]): void {
  const cols: [string, string, (r: CsvRow) => string][] = [
    ['layout', 'layout', (r) => String(r.layout)],
    ['corpus', 'corpus', (r) => String(r.corpus)],
    ['DA@1', 'da1', (r) => (r.da1 as number).toFixed(3)],
    ['DA@3', 'da3', (r) => (r.da3 as number).toFixed(3)],
    ['DA@5', 'da5', (r) => (r.da5 as number).toFixed(3)],
    ['E[rank]', 'eRank', (r) => (r.eRank as number).toFixed(3)],
    ['H(W|T)', 'hBits', (r) => (r.hBits as number).toFixed(3)],
    ['KSPC', 'kspc', (r) => (r.kspc as number).toFixed(4)],
    ['same-key', 'sameKeyRate', (r) => (r.sameKeyRate as number).toFixed(3)],
    ['codes', 'codes', (r) => (r.codes === null ? '' : String(r.codes))],
    ['uniq', 'uniqueTypes', (r) => (r.uniqueTypes === null ? '' : (r.uniqueTypes as number).toFixed(3))],
    ['max', 'maxList', (r) => (r.maxList === null ? '' : String(r.maxList))],
  ];
  const cells = rows.map((r) => cols.map(([, , f]) => f(r)));
  const widths = cols.map(([h], c) => Math.max(h.length, ...cells.map((row) => row[c].length)));
  const line = (vals: string[]) => vals.map((v, c) => (c < 2 ? v.padEnd(widths[c]) : v.padStart(widths[c]))).join('  ');
  console.log(line(cols.map(([h]) => h)));
  for (const row of cells) console.log(line(row));
}

main();
