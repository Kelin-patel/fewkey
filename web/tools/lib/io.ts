import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Lexicon, type LexiconJSON } from '../../src/decoder/lexicon.ts';

/** Repository root (HCI/), resolved from this file's location: web/tools/lib/. */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const RAW_DIR = join(REPO_ROOT, 'data', 'raw');
export const PUBLIC_DATA_DIR = join(REPO_ROOT, 'web', 'public', 'data');
export const ANALYSIS_OUT_DIR = join(REPO_ROOT, 'analysis', 'out');
export const LEXICON_PATH = join(PUBLIC_DATA_DIR, 'lexicon.json');
export const PHRASES_PATH = join(PUBLIC_DATA_DIR, 'phrases.json');

/** Shape of web/public/data/phrases.json (ARCHITECTURE §2). */
export interface PhrasesJSON {
  /** All phrases of the source file, normalised with trim + lowercase, in file order. */
  all: string[];
  /** Phrases whose every word is in the lexicon (the study pool), in file order. */
  eligible: string[];
  /** The other phrases, with their out-of-lexicon words. */
  excluded: { phrase: string; oov: string[] }[];
  meta?: Record<string, unknown>;
}

function requireBuilt(path: string): string {
  if (!existsSync(path)) {
    throw new Error(`${relative(REPO_ROOT, path)} not found; run \`npm run data\` in web/ first`);
  }
  return readFileSync(path, 'utf8');
}

export function readLexicon(path: string = LEXICON_PATH): Lexicon {
  return Lexicon.fromJSON(JSON.parse(requireBuilt(path)) as LexiconJSON);
}

export function readPhrases(path: string = PHRASES_PATH): PhrasesJSON {
  return JSON.parse(requireBuilt(path)) as PhrasesJSON;
}

/** Path relative to the repository root, with forward slashes, for log messages. */
export function repoRelative(path: string): string {
  return relative(REPO_ROOT, path).replaceAll('\\', '/');
}

export function fileSize(path: string): number {
  return statSync(path).size;
}

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${n} B`;
}

export type CsvValue = string | number | boolean | null;
export type CsvRow = Record<string, CsvValue>;

function csvCell(v: CsvValue): string {
  if (v === null) return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(10)));
  }
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Writes rows as RFC 4180 CSV (columns = `columns`; non-finite numbers become empty cells). */
export function writeCsv(path: string, columns: readonly string[], rows: readonly CsvRow[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row[c] ?? null)).join(','));
  writeFileSync(path, lines.join('\n') + '\n');
}

/**
 * Reads a CSV written by `writeCsv` back as string records. Only the subset of CSV that
 * `writeCsv` emits for this project's data (no quoted fields) is supported; a quoted field
 * raises an error instead of being mis-parsed.
 */
export function readSimpleCsv(path: string): Record<string, string>[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8').trim();
  if (text.length === 0) return [];
  if (text.includes('"')) throw new Error(`${path}: quoted CSV fields are not supported`);
  const [header, ...lines] = text.split(/\r?\n/);
  const cols = header.split(',');
  return lines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? '']));
  });
}
