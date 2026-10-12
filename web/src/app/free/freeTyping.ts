/** Free-typing model: the options, the run configuration, finished texts and their summaries. */
import type { AppSettings } from '../../core/settings.ts';
import type { ChannelKind, DecoderKind, TrialMetrics } from '../../core/types.ts';
import { DEFAULT_LAYOUT } from '../../keyboard/layouts.ts';

/** The choices of the options form (dwell lives in the settings, per channel). */
export interface FreeTypingChoices {
  channel: ChannelKind;
  layoutId: string;
  decoder: DecoderKind;
  validate: boolean;
  speak: boolean;
  autopilotPhrase: string;
}

export const DEFAULT_CHOICES: FreeTypingChoices = {
  channel: 'mouse',
  layoutId: DEFAULT_LAYOUT[5],
  decoder: 'ngram',
  validate: true,
  speak: false,
  autopilotPhrase: 'the quick brown fox jumps over the lazy dog',
};

/** What a run is started with. */
export interface FreeTypingConfig {
  channel: ChannelKind;
  layoutId: string;
  decoder: DecoderKind;
  dwellMs: number;
  /** Head/gaze: run the accuracy check after calibration. */
  validate: boolean;
  /** Read each finished text aloud. */
  speak: boolean;
  /** Testing: when set, the autopilot types this phrase (then random study phrases). */
  autopilotPhrase: string | null;
}

/**
 * The run configuration for the chosen options: the channel's dwell time from the settings, and
 * the autopilot phrase (normalised) only while the autopilot setting is on.
 */
export function runConfig(
  choices: FreeTypingChoices,
  settings: Pick<AppSettings, 'dwellMsByChannel' | 'test'>,
): FreeTypingConfig {
  const phrase = choices.autopilotPhrase.trim().toLowerCase().replace(/\s+/g, ' ');
  return {
    channel: choices.channel,
    layoutId: choices.layoutId,
    decoder: choices.decoder,
    dwellMs: settings.dwellMsByChannel[choices.channel],
    validate: choices.validate && choices.channel !== 'mouse',
    speak: choices.speak,
    autopilotPhrase: settings.test.autopilot && phrase !== '' ? phrase : null,
  };
}

/** One finished text. */
export interface FreeText {
  id: number;
  text: string;
  /** The phrase the autopilot typed, else null. */
  phrase: string | null;
  channel: ChannelKind;
  layoutId: string;
  decoder: DecoderKind;
  dwellMs: number;
  metrics: TrialMetrics;
}

export const DECODER_LABELS: Readonly<Record<DecoderKind, string>> = Object.freeze({ ngram: 'n-gram', llm: 'LLM' });

const fixed = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '–');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * "12.3 wpm · 8.4 s · 23 selections (KSPC 1.92) · 1 Next · 0 Deletes", plus the error rate
 * against the phrase when there was one.
 */
export function describeMetrics(m: TrialMetrics, againstPhrase: boolean): string {
  const parts = [
    `${fixed(m.wpm, 1)} wpm`,
    `${fixed(m.durationS, 1)} s`,
    `${plural(m.selections, 'selection')} (KSPC ${fixed(m.kspc, 2)})`,
    plural(m.nexts, 'Next'),
    plural(m.deletes, 'Delete'),
  ];
  if (againstPhrase) parts.push(`${fixed(m.msdErrorRate, 1)}% errors`);
  if (m.fallbacks > 0) parts.push(plural(m.fallbacks, 'LLM fallback'));
  return parts.join(' · ');
}

/** True when the browser can read text aloud. */
export function canSpeak(): boolean {
  return typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
}

/** Read `text` aloud, replacing anything still being spoken. */
export function speak(text: string): void {
  if (!canSpeak() || text.trim() === '') return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}
