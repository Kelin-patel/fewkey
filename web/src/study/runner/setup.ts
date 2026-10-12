/**
 * Setup-screen logic: validating the participant fields, the experimenter's test options and the
 * protocol they imply, the session id, and the `settings` record of `session_start`. DOM-free.
 */
import type { AppSettings } from '../../core/settings.ts';
import { CHANNELS, type ChannelKind } from '../../core/types.ts';
import { DEFAULT_PROTOCOL, type ProtocolConfig } from '../protocol.ts';

/**
 * Version recorded in every session log. Keep it equal to `version` in web/package.json
 * (setup.test.ts checks this; the app cannot import package.json).
 */
export const APP_VERSION = '0.1.0';

/** Participant IDs are used in file names on the log server (ARCHITECTURE §12: 1–64 characters). */
export const PARTICIPANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_PARTICIPANT_NUMBER = 999;
export const SESSIONS = [1, 2] as const;
export type SessionNumber = (typeof SESSIONS)[number];

export interface SetupFields {
  participantId: string;
  /** As typed; validated by `validateSetup`. */
  participantNumber: string;
  session: SessionNumber;
}

export interface SetupErrors {
  participantId?: string;
  participantNumber?: string;
}

/** Field errors of the participant fields (empty when valid). */
export function validateSetup(fields: SetupFields): SetupErrors {
  const errors: SetupErrors = {};
  if (!PARTICIPANT_ID_PATTERN.test(fields.participantId)) {
    errors.participantId = 'Use 1–64 letters, digits, "_" or "-" (e.g. P07).';
  }
  if (parseParticipantNumber(fields.participantNumber) === null) {
    errors.participantNumber = `Enter a whole number from 1 to ${MAX_PARTICIPANT_NUMBER}.`;
  }
  return errors;
}

/** The participant number, or null unless the text is a whole number in 1..999. */
export function parseParticipantNumber(text: string): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= 1 && n <= MAX_PARTICIPANT_NUMBER ? n : null;
}

/**
 * A warning when the digits of the ID name another number than the participant number
 * ("P07" with number 8): the number drives counterbalancing and the phrases, so a typo matters.
 */
export function idNumberMismatch(participantId: string, participantNumber: number | null): string | null {
  const digits = participantId.match(/\d+/g);
  if (participantNumber === null || !digits || digits.length !== 1) return null;
  const fromId = Number(digits[0]);
  return fromId === participantNumber ? null : `The ID suggests participant ${fromId}, but the number is ${participantNumber}.`;
}

// ---------------------------------------------------------------------------
// Experimenter test options
// ---------------------------------------------------------------------------

/** Options for dry runs and demos; any of them makes the session a test-mode session. */
export interface TestOptions {
  /** Drive every channel block with the mouse (MouseSource instead of head/gaze). */
  mouseForAllChannels: boolean;
  /** The simulated typist types every trial (app/autopilot.ts). */
  autopilot: boolean;
  /** No practice or warm-up phrases, one test phrase per cell. */
  reducedProtocol: boolean;
  /** The channels to run; fewer than all three is a test-mode session. */
  channels: readonly ChannelKind[];
}

export const NO_TEST_OPTIONS: Readonly<TestOptions> = Object.freeze({
  mouseForAllChannels: false,
  autopilot: false,
  reducedProtocol: false,
  channels: CHANNELS,
});

export function isTestMode(o: TestOptions): boolean {
  return o.mouseForAllChannels || o.autopilot || o.reducedProtocol || CHANNELS.some((c) => !o.channels.includes(c));
}

/** The protocol of a session: DEFAULT_PROTOCOL, reduced and restricted to channels by the test options. */
export function protocolFor(o: TestOptions): ProtocolConfig {
  const channels = CHANNELS.filter((c) => o.channels.includes(c));
  if (channels.length === 0) throw new Error('setup: choose at least one channel');
  const reduced = o.reducedProtocol ? { practicePerCell: 0, testPerCell: 1, warmupPerBlock: 0 } : {};
  return { ...DEFAULT_PROTOCOL, ...reduced, channels };
}

/** `settings.testMode` of `session_start`: false for a real session, else the options in force. */
export function testModeRecord(o: TestOptions, autopilotDwellMs: number | undefined): false | Record<string, unknown> {
  if (!isTestMode(o)) return false;
  return {
    mouseForAllChannels: o.mouseForAllChannels,
    autopilot: o.autopilot,
    ...(o.autopilot && autopilotDwellMs !== undefined ? { autopilotDwellMs } : {}),
    reducedProtocol: o.reducedProtocol,
    channels: CHANNELS.filter((c) => o.channels.includes(c)),
  };
}

// ---------------------------------------------------------------------------
// Session identity and the settings record
// ---------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');

/** `<participantId>-S<session>-<YYYYmmddTHHMMSS>` in local time: unique per run, sortable. */
export function makeSessionId(participantId: string, session: number, start: Date): string {
  const stamp =
    `${start.getFullYear()}${pad(start.getMonth() + 1)}${pad(start.getDate())}` +
    `T${pad(start.getHours())}${pad(start.getMinutes())}${pad(start.getSeconds())}`;
  return `${participantId}-S${session}-${stamp}`;
}

/** The LLM server as checked on the setup screen. */
export interface LlmCheck {
  /** app/serverHealth.ts ServerState at Start. */
  state: string;
  model: string | null;
  device: string | null;
  format: string | null;
  /** The experimenter started although the LLM was not ready. */
  override: boolean;
}

/**
 * `session_start.settings`: the app settings the study uses (display, keyboard geometry, cursor,
 * sound, LLM timeout, drift threshold), the protocol, the LLM check and the test mode. The
 * free-typing dwell times and the app's own test switches are left out: the protocol's dwell
 * applies, and `testMode` records what this session actually used.
 */
export function studySettings(
  app: AppSettings,
  protocol: ProtocolConfig,
  testOptions: TestOptions,
  llm: LlmCheck,
): Record<string, unknown> {
  return {
    display: { ...app.display },
    displayCalibrated: app.displayCalibrated,
    controlsPosition: app.controlsPosition,
    geometry: { ...app.geometry },
    cursorVisible: { ...app.cursorVisible },
    sound: { ...app.sound },
    llmTimeoutMs: app.llmTimeoutMs,
    driftThresholdDeg: app.driftThresholdDeg,
    protocol: {
      ...protocol,
      channels: [...protocol.channels],
      keyCounts: [...protocol.keyCounts],
      decoders: [...protocol.decoders],
      layoutIds: { ...protocol.layoutIds },
      dwellMsByChannel: { ...protocol.dwellMsByChannel },
    },
    llm: { ...llm },
    testMode: testModeRecord(testOptions, app.test.autopilotDwellMs),
  };
}
