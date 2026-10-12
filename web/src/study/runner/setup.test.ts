import { describe, expect, it } from 'vitest';
import packageJson from '../../../package.json?raw';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../core/settings.ts';
import { DEFAULT_PROTOCOL, trialsPerSession } from '../protocol.ts';
import {
  APP_VERSION,
  NO_TEST_OPTIONS,
  idNumberMismatch,
  isTestMode,
  makeSessionId,
  parseParticipantNumber,
  protocolFor,
  studySettings,
  testModeRecord,
  validateSetup,
  type LlmCheck,
} from './setup.ts';

const LLM: LlmCheck = { state: 'ok', model: 'HuggingFaceTB/SmolLM2-1.7B', device: 'cuda', format: 'prime-cap', override: false };

describe('participant fields', () => {
  it('accepts IDs of 1–64 letters, digits, _ and -', () => {
    for (const id of ['P07', 'TEST_run-2', 'a', 'x'.repeat(64)]) {
      expect(validateSetup({ participantId: id, participantNumber: '7', session: 1 }).participantId).toBeUndefined();
    }
    for (const id of ['', 'P 07', 'P07/..', 'Ü1', 'x'.repeat(65)]) {
      expect(validateSetup({ participantId: id, participantNumber: '7', session: 1 }).participantId).toMatch(/1–64/);
    }
  });

  it('accepts participant numbers 1..999 only', () => {
    expect(parseParticipantNumber('1')).toBe(1);
    expect(parseParticipantNumber(' 999 ')).toBe(999);
    for (const bad of ['', '0', '1000', '-3', '2.5', '1e2', 'seven']) expect(parseParticipantNumber(bad)).toBeNull();
    expect(validateSetup({ participantId: 'P1', participantNumber: '0', session: 2 })).toEqual({
      participantNumber: 'Enter a whole number from 1 to 999.',
    });
  });

  it('warns when the ID names another participant number', () => {
    expect(idNumberMismatch('P07', 7)).toBeNull();
    expect(idNumberMismatch('P07', 8)).toMatch(/participant 7, but the number is 8/);
    expect(idNumberMismatch('TEST', 3)).toBeNull(); // no digits
    expect(idNumberMismatch('P1-run2', 1)).toBeNull(); // ambiguous: two numbers
    expect(idNumberMismatch('P07', null)).toBeNull();
  });
});

describe('test options', () => {
  it('none of them: a real session with the default protocol', () => {
    expect(isTestMode(NO_TEST_OPTIONS)).toBe(false);
    expect(protocolFor(NO_TEST_OPTIONS)).toEqual(DEFAULT_PROTOCOL);
    expect(testModeRecord(NO_TEST_OPTIONS, 300)).toBe(false);
  });

  it('reduced protocol: no practice or warm-up, one test phrase per cell', () => {
    const config = protocolFor({ ...NO_TEST_OPTIONS, reducedProtocol: true });
    expect(config).toMatchObject({ practicePerCell: 0, testPerCell: 1, warmupPerBlock: 0, tlx: 'cell' });
    expect(trialsPerSession(config)).toBe(18);
  });

  it('a channel subset keeps the standard channel order and is test mode', () => {
    const o = { ...NO_TEST_OPTIONS, channels: ['gaze', 'mouse'] as const };
    expect(protocolFor(o).channels).toEqual(['mouse', 'gaze']);
    expect(isTestMode(o)).toBe(true);
    expect(() => protocolFor({ ...NO_TEST_OPTIONS, channels: [] })).toThrow(/at least one channel/);
  });

  it('records every option in force, with the autopilot dwell only when the autopilot types', () => {
    expect(testModeRecord({ ...NO_TEST_OPTIONS, mouseForAllChannels: true, autopilot: true }, 300)).toEqual({
      mouseForAllChannels: true,
      autopilot: true,
      autopilotDwellMs: 300,
      reducedProtocol: false,
      channels: ['mouse', 'head', 'gaze'],
    });
    expect(testModeRecord({ ...NO_TEST_OPTIONS, reducedProtocol: true }, 300)).not.toHaveProperty('autopilotDwellMs');
  });
});

describe('session identity and settings', () => {
  it('makes a sortable session id from the participant, session and local start time', () => {
    expect(makeSessionId('P07', 2, new Date(2026, 9, 6, 9, 5, 3))).toBe('P07-S2-20261006T090503');
  });

  it('records the study settings with testMode false for a real session', () => {
    const app = sanitizeSettings({ ...DEFAULT_SETTINGS, test: { autopilot: true, autopilotDwellMs: 250 } });
    const s = studySettings(app, DEFAULT_PROTOCOL, NO_TEST_OPTIONS, LLM);
    expect(s.testMode).toBe(false);
    expect(s).not.toHaveProperty('test'); // the free-typing switches are not this session's
    expect(s).not.toHaveProperty('dwellMsByChannel'); // the protocol's dwell applies
    expect(s.protocol).toEqual({ ...DEFAULT_PROTOCOL });
    expect(s.llm).toEqual(LLM);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s); // plain JSON
  });

  it('records test mode, including the autopilot dwell from the app settings', () => {
    const app = sanitizeSettings({ ...DEFAULT_SETTINGS, test: { autopilot: false, autopilotDwellMs: 250 } });
    const s = studySettings(app, DEFAULT_PROTOCOL, { ...NO_TEST_OPTIONS, autopilot: true }, { ...LLM, override: true });
    expect(s.testMode).toMatchObject({ autopilot: true, autopilotDwellMs: 250 });
    expect(s.llm).toMatchObject({ override: true });
  });

  it('APP_VERSION matches web/package.json', () => {
    expect(APP_VERSION).toBe((JSON.parse(packageJson) as { version: string }).version);
  });
});
