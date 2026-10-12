/**
 * Study protocol: the counterbalanced order of conditions and the phrases for one session.
 *
 * Design (ARCHITECTURE §10; docs/research/methodology-data.md §6.2): 3 Channel × 3 Keys ×
 * 2 Decoder × 2 Session, within subjects. Channel is the outermost block (it carries the
 * calibration), Keys come next, and Decoder is innermost, so the two decoder cells of one key
 * count are adjacent and use an identical keyboard.
 *
 * Counterbalancing, for participant p (1-based):
 *  - channel order: row (p−1) mod 6 of the Williams square for 3 (6 sequences, each used by
 *    every sixth participant, so N = 12 uses each twice);
 *  - key order in channel block b: Williams-3 row (p−1+b) mod 6, so one participant's three
 *    channel blocks use three different key orders;
 *  - decoder order in key block k (0-based, counted across the whole session): the configured
 *    decoder order if (p + k) is even, else its reverse. It flips on every key block and between
 *    consecutive participants. "A"/"B" here are the configured decoders (ngram, llm), not the
 *    blind labels, so the real factor stays balanced whatever the label mapping;
 *  - session 2 is the mirror (full reverse) of session 1's cell sequence; reversing a sequence
 *    of contiguous channel blocks keeps the blocks grouped. Further sessions, if any, alternate
 *    (odd = base order, even = mirror).
 *
 * Trials: each cell gets `practicePerCell` practice then `testPerCell` test trials; each channel
 * block also gets `warmupPerBlock` warm-up trials, attached as extra practice trials at the start
 * of the block's first cell (so they are typed with that cell's keyboard and decoder).
 * Phrases are consumed in trial order from `participantPhraseOrder`; session s starts where
 * session s−1 stopped, so no phrase repeats within a participant.
 *
 * DOM-free.
 */
import {
  CHANNELS,
  DECODERS,
  KEY_COUNTS,
  type BlockPlan,
  type ChannelKind,
  type Condition,
  type ConditionPlan,
  type DecoderKind,
  type KeyCount,
  type SessionPlan,
  type TrialSpec,
} from '../core/types.ts';
import { latinOrder } from './latinSquare.ts';
import { participantPhraseOrder } from './phrases.ts';
import { deriveSeed, seededShuffle } from './rng.ts';

/** When NASA-TLX is administered: after every cell, after each channel block, or never. */
export type TlxSchedule = 'cell' | 'block' | 'none';

export interface ProtocolConfig {
  /** Channels to run (order is set by counterbalancing, not by this list). */
  channels: readonly ChannelKind[];
  keyCounts: readonly KeyCount[];
  /** Decoders; with two, index 0 is "A" and index 1 is "B" in the AB/BA ordering rule. */
  decoders: readonly DecoderKind[];
  practicePerCell: number;
  testPerCell: number;
  /** Warm-up phrases at the start of each channel block (logged as practice). */
  warmupPerBlock: number;
  tlx: TlxSchedule;
  /** Letter layout used for each key count. */
  layoutIds: Record<KeyCount, string>;
  /** Base dwell time per channel; constant within a study so that only the channel varies. */
  dwellMsByChannel: Record<ChannelKind, number>;
}

/**
 * The study defaults: 1 practice + 2 test phrases per cell and 1 warm-up phrase per channel
 * block (methodology-data.md §6.2), ACD layouts (ARCHITECTURE §3), and an 800 ms dwell for every
 * channel. 800 ms sits inside both the recommended webcam-gaze range (800–1000 ms) and the
 * head-pointer range (500–800 ms), and the mouse uses the same dwell so that only the pointing
 * channel varies (methodology-data.md §4.3). Treat as read-only; spread it to customise.
 */
export const DEFAULT_PROTOCOL: ProtocolConfig = Object.freeze({
  channels: CHANNELS,
  keyCounts: KEY_COUNTS,
  decoders: DECODERS,
  practicePerCell: 1,
  testPerCell: 2,
  warmupPerBlock: 1,
  tlx: 'cell' as const,
  layoutIds: Object.freeze({ 3: 'acd-3', 5: 'acd-5', 8: 'acd-8' }),
  dwellMsByChannel: Object.freeze({ mouse: 800, head: 800, gaze: 800 }),
});

// ---------------------------------------------------------------------------
// Counterbalancing rules (exported so docs, tests and tools can show them)
// ---------------------------------------------------------------------------

/** Channel order for participant p: Williams row (p−1). */
export function channelOrder<T>(participantNumber: number, channels: readonly T[]): T[] {
  return latinOrder(channels, participantNumber - 1);
}

/** Key-count order inside channel block `blockIndex` (0-based): Williams row (p−1+b). */
export function keyOrder<T>(
  participantNumber: number,
  blockIndex: number,
  keyCounts: readonly T[],
): T[] {
  return latinOrder(keyCounts, participantNumber - 1 + blockIndex);
}

/**
 * Decoder order inside key block `keyBlockIndex` (0-based over the session's base order):
 * as configured ("AB") when p + keyBlockIndex is even, reversed ("BA") otherwise.
 */
export function decoderOrder<T>(
  participantNumber: number,
  keyBlockIndex: number,
  decoders: readonly T[],
): T[] {
  return (participantNumber + keyBlockIndex) % 2 === 0 ? [...decoders] : [...decoders].reverse();
}

/**
 * Blind decoder labels ("A", "B", ...) for participant p. The mapping is a seeded shuffle,
 * so it differs between participants but is identical in every session of one participant.
 */
export function decoderLabels(
  participantNumber: number,
  decoders: readonly DecoderKind[] = DECODERS,
): Map<DecoderKind, string> {
  const shuffled = seededShuffle(decoders, deriveSeed(participantNumber, 'decoder-labels'));
  return new Map(shuffled.map((d, i) => [d, String.fromCharCode(65 + i)]));
}

/** Number of trials in one session under `config` (identical for every session). */
export function trialsPerSession(config: ProtocolConfig): number {
  const cells = config.channels.length * config.keyCounts.length * config.decoders.length;
  return (
    config.channels.length * config.warmupPerBlock +
    cells * (config.practicePerCell + config.testPerCell)
  );
}

// ---------------------------------------------------------------------------
// Plan generation
// ---------------------------------------------------------------------------

const isCount = (n: number): boolean => Number.isInteger(n) && n >= 0;

function assertUnique(name: string, values: readonly unknown[]): void {
  if (values.length === 0) throw new Error(`protocol: ${name} must not be empty`);
  if (new Set(values).size !== values.length) throw new Error(`protocol: ${name} has duplicates`);
}

function validateConfig(config: ProtocolConfig): void {
  assertUnique('channels', config.channels);
  assertUnique('keyCounts', config.keyCounts);
  assertUnique('decoders', config.decoders);
  for (const key of ['practicePerCell', 'testPerCell', 'warmupPerBlock'] as const) {
    if (!isCount(config[key])) throw new Error(`protocol: ${key} must be a non-negative integer`);
  }
  if (config.practicePerCell + config.testPerCell < 1) {
    throw new Error('protocol: every cell needs at least one trial');
  }
  for (const k of config.keyCounts) {
    if (!config.layoutIds[k]) throw new Error(`protocol: no layout id for ${k} keys`);
  }
  for (const c of config.channels) {
    if (!(config.dwellMsByChannel[c] > 0)) throw new Error(`protocol: no dwell time for ${c}`);
  }
}

/** The odd-session (base) cell sequence, grouped by channel block. */
function baseCellBlocks(participantNumber: number, config: ProtocolConfig): Condition[][] {
  const nKeys = config.keyCounts.length;
  return channelOrder(participantNumber, config.channels).map((channel, b) =>
    keyOrder(participantNumber, b, config.keyCounts).flatMap((keys, k) =>
      decoderOrder(participantNumber, b * nKeys + k, config.decoders).map(
        (decoder): Condition => ({ channel, keys, decoder, layoutId: config.layoutIds[keys] }),
      ),
    ),
  );
}

/**
 * Builds the plan for one session of one participant.
 *
 * @param participantId    free-form ID recorded in logs (e.g. "P03")
 * @param participantNumber 1-based number that drives counterbalancing and the phrase seed
 * @param session          1-based session number
 * @param eligiblePhrases  `PhraseSet.eligible`, in file order (the shuffle is applied here)
 * @throws when the arguments or config are invalid, or the phrases run out
 */
export function generateSessionPlan(
  participantId: string,
  participantNumber: number,
  session: number,
  eligiblePhrases: readonly string[],
  config: ProtocolConfig = DEFAULT_PROTOCOL,
): SessionPlan {
  if (participantId.trim() === '') throw new Error('protocol: participant ID is empty');
  if (!Number.isInteger(participantNumber) || participantNumber < 1) {
    throw new Error(`protocol: participant number must be a positive integer, got ${participantNumber}`);
  }
  if (!Number.isInteger(session) || session < 1) {
    throw new Error(`protocol: session must be a positive integer, got ${session}`);
  }
  validateConfig(config);

  const base = baseCellBlocks(participantNumber, config);
  const cellBlocks =
    session % 2 === 1 ? base : base.map((cells) => [...cells].reverse()).reverse();

  const perSession = trialsPerSession(config);
  const phraseOrder = participantPhraseOrder(eligiblePhrases, participantNumber);
  const offset = (session - 1) * perSession;
  if (offset + perSession > phraseOrder.length) {
    throw new Error(
      `protocol: session ${session} needs phrases ${offset + 1}–${offset + perSession}, ` +
        `but only ${phraseOrder.length} eligible phrases exist`,
    );
  }

  const labels = decoderLabels(participantNumber, config.decoders);
  let index = 0;
  const nextTrial = (practice: boolean): TrialSpec => {
    const trial = { index, phrase: phraseOrder[offset + index], practice };
    index++;
    return trial;
  };

  const blocks: BlockPlan[] = cellBlocks.map((cells) => ({
    channel: cells[0].channel,
    conditions: cells.map((condition, ci): ConditionPlan => {
      const practice = config.practicePerCell + (ci === 0 ? config.warmupPerBlock : 0);
      const trials: TrialSpec[] = [];
      for (let i = 0; i < practice; i++) trials.push(nextTrial(true));
      for (let i = 0; i < config.testPerCell; i++) trials.push(nextTrial(false));
      return {
        condition,
        decoderLabel: labels.get(condition.decoder) as string,
        trials,
        tlx: config.tlx === 'cell' || (config.tlx === 'block' && ci === cells.length - 1),
      };
    }),
  }));

  return { participantId, participantNumber, session, seed: participantNumber, blocks };
}

// ---------------------------------------------------------------------------
// Plan inspection
// ---------------------------------------------------------------------------

/** One trial of a plan with its position; `conditionIndex` is the index within the block. */
export interface PlannedTrial {
  blockIndex: number;
  conditionIndex: number;
  condition: Condition;
  decoderLabel: string;
  trial: TrialSpec;
}

/** All trials of a plan in run order. */
export function flattenTrials(plan: SessionPlan): PlannedTrial[] {
  return plan.blocks.flatMap((block, blockIndex) =>
    block.conditions.flatMap((c, conditionIndex) =>
      c.trials.map((trial) => ({
        blockIndex,
        conditionIndex,
        condition: c.condition,
        decoderLabel: c.decoderLabel,
        trial,
      })),
    ),
  );
}

export interface TrialCounts {
  total: number;
  practice: number;
  test: number;
}

export function countTrials(plan: SessionPlan): TrialCounts {
  const trials = flattenTrials(plan);
  const practice = trials.filter((t) => t.trial.practice).length;
  return { total: trials.length, practice, test: trials.length - practice };
}

/** One condition (cell) of a plan, for the setup screen's plan preview. */
export interface PlanRow {
  blockIndex: number;
  conditionIndex: number;
  channel: ChannelKind;
  keys: KeyCount;
  decoder: DecoderKind;
  decoderLabel: string;
  layoutId: string;
  practice: number;
  test: number;
  tlx: boolean;
}

export function planRows(plan: SessionPlan): PlanRow[] {
  return plan.blocks.flatMap((block, blockIndex) =>
    block.conditions.map((c, conditionIndex) => ({
      blockIndex,
      conditionIndex,
      channel: c.condition.channel,
      keys: c.condition.keys,
      decoder: c.condition.decoder,
      decoderLabel: c.decoderLabel,
      layoutId: c.condition.layoutId,
      practice: c.trials.filter((t) => t.practice).length,
      test: c.trials.filter((t) => !t.practice).length,
      tlx: c.tlx,
    })),
  );
}

/**
 * Plain-text summary of a plan for the experimenter (shows the real decoder next to its
 * blind label), e.g.
 * ```
 * P03 (#3), session 1: 57 trials (21 practice, 36 test)
 * Block 1: head
 *   1. K=5 acd-5  B=llm   2 practice + 2 test  TLX
 * ```
 */
export function planSummary(plan: SessionPlan): string {
  const counts = countTrials(plan);
  const lines = [
    `${plan.participantId} (#${plan.participantNumber}), session ${plan.session}: ` +
      `${counts.total} trials (${counts.practice} practice, ${counts.test} test)`,
  ];
  let block = -1;
  for (const r of planRows(plan)) {
    if (r.blockIndex !== block) {
      block = r.blockIndex;
      lines.push(`Block ${block + 1}: ${r.channel}`);
    }
    const decoder = `${r.decoderLabel}=${r.decoder}`.padEnd(7);
    lines.push(
      `  ${r.conditionIndex + 1}. K=${r.keys} ${r.layoutId.padEnd(6)} ${decoder}` +
        ` ${r.practice} practice + ${r.test} test${r.tlx ? '  TLX' : ''}`,
    );
  }
  return lines.join('\n');
}
