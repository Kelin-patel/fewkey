/**
 * Shared contracts for FewKey. Every module imports its cross-module types from here.
 * See docs/ARCHITECTURE.md for the design these types encode.
 *
 * Conventions
 *  - Screen coordinates are CSS pixels in viewport (client) space, origin top-left.
 *  - Timestamps are `performance.now()` milliseconds unless a field says otherwise.
 *  - Letter groups are indexed 0..K-1 in layout order; a word's "key code" is the list of
 *    group indices of its letters.
 *  - Words are lowercase a–z only (the phrase set and lexicon are normalized to this).
 */

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Physical display description used to convert pixels <-> visual angle. */
export interface DisplayGeometry {
  /** CSS pixels per physical centimetre on this screen. */
  pxPerCm: number;
  /** Eye-to-screen distance in centimetres. */
  viewingDistanceCm: number;
}

// ---------------------------------------------------------------------------
// Experimental factors
// ---------------------------------------------------------------------------

export type ChannelKind = 'mouse' | 'head' | 'gaze';
export type DecoderKind = 'ngram' | 'llm';
export type KeyCount = 3 | 5 | 8;

export const CHANNELS: readonly ChannelKind[] = ['mouse', 'head', 'gaze'];
/** The channels the interface offers for selection (free typing, channel check, settings, study test options). */
export const UI_CHANNELS: readonly ChannelKind[] = ['mouse', 'head'];
export const DECODERS: readonly DecoderKind[] = ['ngram', 'llm'];
export const KEY_COUNTS: readonly KeyCount[] = [3, 5, 8];

// ---------------------------------------------------------------------------
// Pointer input
// ---------------------------------------------------------------------------

export interface PointerSample {
  /** Smoothed pointer position (viewport CSS px). */
  x: number;
  y: number;
  /** performance.now() at which the underlying frame/event was captured. */
  t: number;
  /** False when the tracker lost the face/eyes (or a blink); x/y then hold the last valid value. */
  valid: boolean;
  /** Unsmoothed position, when the source applies filtering. */
  rawX?: number;
  rawY?: number;
}

export type SourceStatus =
  | 'idle'
  | 'starting'
  | 'needs-calibration'
  | 'ready'
  | 'lost'
  | 'error';

export interface PointerSource {
  readonly kind: ChannelKind;
  status(): SourceStatus;
  /** Acquire camera/models etc. Resolves once samples can flow (may still need calibration). */
  start(): Promise<void>;
  /** Release camera/listeners/workers. Safe to call repeatedly. */
  stop(): void;
  /** Subscribe to pointer samples; returns an unsubscribe function. */
  subscribe(cb: (s: PointerSample) => void): () => void;
  /** Subscribe to status changes; returns an unsubscribe function. */
  onStatus(cb: (status: SourceStatus, detail?: string) => void): () => void;
  /** Most recent sample, or null before the first one. */
  latest(): PointerSample | null;
  /**
   * Translation-only drift correction: shift future output by (dx, dy) px, cumulatively.
   * Used by the pre-trial "start" target. Mouse ignores it.
   */
  applyOffset(dx: number, dy: number): void;
  /** Diagnostic info for logs (fps, delegate, tracker name, calibration params...). */
  info(): Record<string, unknown>;
  /** Human-readable reason for the current status (e.g. why it is 'error'), if any. */
  statusMessage?(): string | undefined;
}

/** A calibration/validation point result, in CSS px. */
export interface CalibrationPointResult {
  target: Point;
  /** Mean of the valid samples collected for this point. */
  mean: Point;
  /** Number of valid samples collected. */
  n: number;
  /** Euclidean distance from target to mean (accuracy / offset). */
  errPx: number;
  /** RMS distance of samples from their mean (precision). */
  sdPx: number;
}

export interface ValidationReport {
  channel: ChannelKind;
  points: CalibrationPointResult[];
  meanErrPx: number;
  medianErrPx: number;
  meanSdPx: number;
  /** Converted with the session's DisplayGeometry. */
  meanErrDeg: number;
  meanSdDeg: number;
  /**
   * Whether the pointer was visible while the targets were shown. Validation uses the same
   * feedback as typing: closed loop (cursor shown) for mouse and head, open loop for gaze.
   */
  cursorShown?: boolean;
}

// ---------------------------------------------------------------------------
// Keyboard layouts
// ---------------------------------------------------------------------------

export interface LetterLayout {
  /** Stable id used in logs, e.g. "acd-5". */
  id: string;
  name: string;
  /** Letter groups in display order; together they cover a–z exactly once. */
  groups: string[];
}

// ---------------------------------------------------------------------------
// Dwell selection
// ---------------------------------------------------------------------------

export type TargetRole = 'letter' | 'accept' | 'next' | 'delete' | 'done' | 'ui';

export interface DwellTargetSpec {
  id: string;
  role: TargetRole;
  /** Group index for letter keys. */
  index?: number;
  rect: Rect;
  enabled: boolean;
  /** Multiplier on the base dwell time (e.g. 2 for "done"). Default 1. */
  dwellScale?: number;
  /** Whether continuing to dwell after a selection selects again (repeat-on-stay). Default true. */
  allowRepeat?: boolean;
}

export interface DwellConfig {
  /** Pointer must stay on a new target this long before dwell progress starts. */
  lockOnMs: number;
  /** Base dwell time in ms (progress 0 -> 1). */
  dwellMs: number;
  /**
   * Progress on a target is kept after the pointer leaves it (or goes invalid) and resumes,
   * without a new lock-on, if the pointer returns within this many ms.
   */
  resumeTtlMs: number;
  /** While a target is active its hit-rect is expanded by this many px on every side. */
  hysteresisPx: number;
  /** After a selection, progress does not accumulate for this long. */
  refractoryMs: number;
}

export type DwellEvent =
  | { type: 'enter'; targetId: string; role: TargetRole; index?: number; t: number }
  | {
      type: 'exit';
      targetId: string;
      role: TargetRole;
      index?: number;
      t: number;
      /** Dwell progress 0..1 at the moment of exit. */
      progress: number;
    }
  | {
      type: 'select';
      targetId: string;
      role: TargetRole;
      index?: number;
      t: number;
      /** True when selected again without leaving the target (repeat-on-stay). */
      repeat: boolean;
    };

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

export interface Candidate {
  word: string;
  /** Natural-log score under the decoder (higher is better); comparable within one result. */
  score: number;
}

export interface DecodeRequest {
  /** Committed words to the left of the current word (lowercase). */
  context: string[];
  /** Group indices typed for the current word (non-empty). */
  keys: number[];
}

export interface DecodeResult {
  /**
   * Exact-length matches (word length === keys.length), best first, capped at the decoder's
   * maxCandidates. Empty when no lexicon word has exactly this key code.
   */
  candidates: Candidate[];
  /**
   * Display-only stem: the first keys.length letters of the most probable lexicon word whose
   * code starts with `keys` (T9-style feedback while a word is incomplete). Null when no word
   * has this prefix (the key sequence is invalid, usually a selection error).
   */
  stem: string | null;
  /** Wall time from request to result. */
  latencyMs: number;
  /** True when served entirely from cache. */
  cached: boolean;
  /** True when the LLM decoder could not reach its scorer and fell back to n-gram ranking. */
  fallback: boolean;
}

export interface Decoder {
  readonly kind: DecoderKind;
  readonly layout: LetterLayout;
  /** Load resources / warm up. */
  init(): Promise<void>;
  decode(req: DecodeRequest): Promise<DecodeResult>;
  /**
   * Speculatively warm caches for every possible next key given `req` (keys may be empty,
   * meaning "a new word is about to start"). Fire-and-forget; must never throw.
   */
  prefetch(req: DecodeRequest): void;
}

/** One committed word in the composer. */
export interface CommittedWord {
  word: string;
  keys: number[];
  /** 0-based index of the word in the candidate list when committed (= Next presses used). */
  rank: number;
}

/** Snapshot of the composer (editing state machine). */
export interface ComposerState {
  committed: CommittedWord[];
  /** Keys typed for the word being composed. */
  keys: number[];
  /** Latest decode result for `keys` (null while keys is empty or before the first result). */
  result: DecodeResult | null;
  /** Index into result.candidates of the highlighted candidate (advanced by Next). */
  sel: number;
  /** True while a decode for the current keys is in flight. */
  pending: boolean;
}

// ---------------------------------------------------------------------------
// Study protocol
// ---------------------------------------------------------------------------

export interface Condition {
  channel: ChannelKind;
  keys: KeyCount;
  decoder: DecoderKind;
  layoutId: string;
}

export interface TrialSpec {
  /** Global index of the trial within the session (0-based). */
  index: number;
  phrase: string;
  /** Practice/warm-up trials are excluded from analysis. */
  practice: boolean;
}

export interface ConditionPlan {
  condition: Condition;
  /** Blind label shown to participants instead of the decoder name, e.g. "A" / "B". */
  decoderLabel: string;
  trials: TrialSpec[];
  tlx: boolean;
}

export interface BlockPlan {
  channel: ChannelKind;
  conditions: ConditionPlan[];
}

export interface SessionPlan {
  participantId: string;
  /** 1-based participant number used for counterbalancing. */
  participantNumber: number;
  session: number;
  seed: number;
  blocks: BlockPlan[];
}

/** NASA-TLX raw ratings on 0–100 (step 5); higher = more workload on every scale. */
export interface TlxRatings {
  mental: number;
  physical: number;
  temporal: number;
  performance: number;
  effort: number;
  frustration: number;
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

export interface LogEvent {
  /** performance.now() ms. */
  t: number;
  type: string;
  [key: string]: unknown;
}

export interface EventLogger {
  log(type: string, data?: Record<string, unknown>): void;
}

/** Per-trial performance summary (field names are shared with the Python analysis). */
export interface TrialMetrics {
  presented: string;
  transcribed: string;
  /** S in seconds: first to last dwell selection of the trial. */
  durationS: number;
  /** |T|: characters in the final transcription (normalized). */
  chars: number;
  wpm: number;
  /** MSD error rate, percent. */
  msdErrorRate: number;
  /** Word error rate, percent. */
  wer: number;
  /** All dwell selections in the trial (letters + controls). */
  selections: number;
  letterSelections: number;
  accepts: number;
  nexts: number;
  deletes: number;
  noops: number;
  /** selections / chars. */
  kspc: number;
  /** Letter selections whose group differs from the intended letter's group (or beyond the word). */
  keyErrors: number;
  /** keyErrors / letterSelections. */
  keyErrorRate: number;
  /** Dwell exits with progress >= 0.5 on any target. */
  abortedDwells: number;
  wordsCommitted: number;
  /** Final transcribed words equal to the presented word at the same position. */
  wordsCorrect: number;
  /** Among words whose full correct code was decoded, fraction where the intended word ranked first. */
  top1Rate: number;
  /** Mean rank (0-based) at accept, over accepts that committed the intended word. */
  meanRankCorrect: number;
  decodeLatencyP50: number;
  decodeLatencyP95: number;
  fallbacks: number;
  /** Total time with invalid pointer samples, ms. */
  trackingLostMs: number;
}

/** Payload of a `kind: "trial"` upload to /api/logs. */
export interface TrialLogPayload {
  sessionId: string;
  participantId: string;
  session: number;
  blockIndex: number;
  conditionIndex: number;
  condition: Condition;
  decoderLabel: string;
  trial: TrialSpec;
  events: LogEvent[];
  metrics: TrialMetrics;
}

/** Payload of a `kind: "session"` upload to /api/logs. */
export interface SessionLogPayload {
  sessionId: string;
  participantId: string;
  participantNumber: number;
  session: number;
  appVersion: string;
  display: DisplayGeometry;
  settings: Record<string, unknown>;
  plan: SessionPlan;
  events: LogEvent[];
}
