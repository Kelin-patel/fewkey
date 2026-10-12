/**
 * Per-trial metrics from one trial's event log (ARCHITECTURE §10 "Trial metrics"; field
 * definitions in `TrialMetrics`, core/types.ts). The Python analysis recomputes the same
 * numbers from the uploaded events, so every definition below is exact:
 *
 * Window. Only events after the first `trial_start` (or from the start if there is none) and
 * before the next `trial_end` (or to the end) are used. `analyzeTrial` can therefore be called
 * on `SessionLogger.trialEvents()` either before `trial_end` is logged (the runner does this,
 * because `trial_end` carries the metrics) or after, with identical results.
 *
 * Text.
 *  - presented = normalizeText(presented); transcribed = normalizeText(text of the last `done`),
 *    or, if the trial has no `done`, the committed words replayed from `accept` (push) and
 *    `delete {mode:'uncommit'}` (pop), joined by spaces.
 *  - durationS = S = (t of last `dwell` select − t of first `dwell` select) / 1000 (Wobbrock 2007:
 *    first to last entry); 0 with fewer than two selections.
 *  - wpm, msdErrorRate (%), wer (%), kspc: metrics.ts on (presented, transcribed, S).
 *
 * Counts. selections = `dwell` events with ev 'select' (every role); letterSelections = those
 * with role 'letter'; accepts / nexts / deletes / noops / fallbacks = number of `accept` /
 * `next` / `delete` / `noop` / (`decode` with fallback true) events. An `accept` logged by Done
 * (which accepts a pending word first) counts as an accept but not as a selection of Accept.
 *
 * Key errors. For each `key {group, wordIndex, keyIndex}`: the intended group is the group of
 * letter keyIndex of presented word wordIndex. It is an error if the groups differ, or if
 * wordIndex/keyIndex fall outside the presented phrase/word. keyErrorRate = keyErrors /
 * letterSelections.
 *
 * Dwell. abortedDwells = `dwell` exits with progress ≥ 0.5 (methodology-data.md §3: episodes
 * that reach 50% and exit without selecting).
 *
 * Words. wordsCommitted = words in the transcription; wordsCorrect = positions i where
 * transcribed word i equals presented word i.
 *
 * Decoder.
 *  - top1Rate: for each word index, take the first `decode` whose wordIndex is that index and
 *    whose keys equal the full key code of the presented word there; a hit if its top[0] is that
 *    word. Rate = hits / such words.
 *  - meanRankCorrect: mean `rank` over `accept` events that committed the presented word at
 *    their position (position = number of words committed before the accept, replayed as above).
 *  - decodeLatencyP50/P95: type-7 percentiles (numpy default) of `decode.latencyMs`.
 *
 * Tracking. Each `p` sample's validity holds until the next `p` sample (sample-and-hold); the
 * last sample holds until the last event of the window. trackingLostMs = total time held
 * with v = 0.
 *
 * Undefined rates (no letter selections, no fully coded word, no correct accept, no decode) are
 * NaN, which JSON.stringify writes as null. DOM-free.
 */
import type { LetterLayout, LogEvent, TrialMetrics } from '../core/types.ts';
import { createKeymap } from '../decoder/keymap.ts';
import {
  kspc,
  mean,
  msdErrorRate,
  normalizeText,
  percentile,
  splitWords,
  wordErrorRate,
  wordsPerMinute,
} from './metrics.ts';

/** Exit progress at or above which a dwell counts as aborted. */
export const ABORTED_DWELL_PROGRESS = 0.5;

// Typed field accessors: events come from JSON or other modules, so never trust their shape.
const num = (e: LogEvent, k: string): number | undefined =>
  typeof e[k] === 'number' ? (e[k] as number) : undefined;
const str = (e: LogEvent, k: string): string | undefined =>
  typeof e[k] === 'string' ? (e[k] as string) : undefined;
const arr = (e: LogEvent, k: string): unknown[] | undefined =>
  Array.isArray(e[k]) ? (e[k] as unknown[]) : undefined;

function sameKeys(a: readonly unknown[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** The events strictly between the first `trial_start` and the following `trial_end`. */
function trialWindow(events: readonly LogEvent[]): readonly LogEvent[] {
  const startIdx = events.findIndex((e) => e.type === 'trial_start');
  const from = startIdx + 1; // 0 when there is no trial_start
  const endIdx = events.findIndex((e, i) => i >= from && e.type === 'trial_end');
  return events.slice(from, endIdx === -1 ? events.length : endIdx);
}

export function analyzeTrial(
  events: readonly LogEvent[],
  presented: string,
  layout: LetterLayout,
): TrialMetrics {
  const window = trialWindow(events);
  const keymap = createKeymap(layout);
  const target = splitWords(presented);
  // Words with characters outside a–z cannot be typed; every key aimed at them is an error.
  const targetCodes = target.map((w) => (/^[a-z]+$/.test(w) ? keymap.code(w) : null));

  let selections = 0;
  let letterSelections = 0;
  let firstSelectT: number | null = null;
  let lastSelectT: number | null = null;
  let accepts = 0;
  let nexts = 0;
  let deletes = 0;
  let noops = 0;
  let keyErrors = 0;
  let abortedDwells = 0;
  let fallbacks = 0;
  const committed: string[] = [];
  let doneText: string | null = null;
  const top1ByWord = new Map<number, boolean>();
  const correctRanks: number[] = [];
  const latencies: number[] = [];
  let lostSince: number | null = null;
  let trackingLostMs = 0;

  for (const e of window) {
    switch (e.type) {
      case 'dwell': {
        const ev = str(e, 'ev');
        if (ev === 'select') {
          selections++;
          if (str(e, 'role') === 'letter') letterSelections++;
          firstSelectT ??= e.t;
          lastSelectT = e.t;
        } else if (ev === 'exit' && (num(e, 'progress') ?? 0) >= ABORTED_DWELL_PROGRESS) {
          abortedDwells++;
        }
        break;
      }
      case 'key': {
        const group = num(e, 'group');
        const wordIndex = num(e, 'wordIndex');
        const keyIndex = num(e, 'keyIndex');
        const code = wordIndex === undefined ? undefined : targetCodes[wordIndex];
        if (!code || keyIndex === undefined || keyIndex >= code.length || code[keyIndex] !== group) {
          keyErrors++;
        }
        break;
      }
      case 'next':
        nexts++;
        break;
      case 'accept': {
        accepts++;
        const word = str(e, 'word') ?? '';
        const rank = num(e, 'rank');
        if (word === target[committed.length] && rank !== undefined) correctRanks.push(rank);
        committed.push(word);
        break;
      }
      case 'delete':
        deletes++;
        if (str(e, 'mode') === 'uncommit') committed.pop();
        break;
      case 'noop':
        noops++;
        break;
      case 'decode': {
        const latency = num(e, 'latencyMs');
        if (latency !== undefined) latencies.push(latency);
        if (e.fallback === true) fallbacks++;
        const wordIndex = num(e, 'wordIndex');
        const keys = arr(e, 'keys');
        if (wordIndex === undefined || !keys || top1ByWord.has(wordIndex)) break;
        const code = targetCodes[wordIndex];
        if (code && sameKeys(keys, code)) {
          top1ByWord.set(wordIndex, arr(e, 'top')?.[0] === target[wordIndex]);
        }
        break;
      }
      case 'done':
        doneText = str(e, 'text') ?? doneText;
        break;
      case 'p':
        if (lostSince !== null) trackingLostMs += e.t - lostSince;
        lostSince = e.v === 0 ? e.t : null;
        break;
    }
  }
  if (lostSince !== null && window.length > 0) {
    trackingLostMs += Math.max(0, window[window.length - 1].t - lostSince);
  }

  const presentedNorm = normalizeText(presented);
  const transcribed = normalizeText(doneText ?? committed.join(' '));
  const typed = splitWords(transcribed);
  const durationS =
    firstSelectT !== null && lastSelectT !== null ? (lastSelectT - firstSelectT) / 1000 : 0;
  const top1Hits = [...top1ByWord.values()].filter(Boolean).length;

  return {
    presented: presentedNorm,
    transcribed,
    durationS,
    chars: transcribed.length,
    wpm: wordsPerMinute(transcribed, durationS),
    msdErrorRate: msdErrorRate(presentedNorm, transcribed),
    wer: wordErrorRate(presentedNorm, transcribed),
    selections,
    letterSelections,
    accepts,
    nexts,
    deletes,
    noops,
    kspc: kspc(selections, transcribed),
    keyErrors,
    keyErrorRate: letterSelections > 0 ? keyErrors / letterSelections : NaN,
    abortedDwells,
    wordsCommitted: typed.length,
    wordsCorrect: typed.filter((w, i) => w === target[i]).length,
    top1Rate: top1ByWord.size > 0 ? top1Hits / top1ByWord.size : NaN,
    meanRankCorrect: mean(correctRanks),
    decodeLatencyP50: percentile(latencies, 0.5),
    decodeLatencyP95: percentile(latencies, 0.95),
    fallbacks,
    trackingLostMs,
  };
}
