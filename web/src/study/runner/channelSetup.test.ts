import { describe, expect, it } from 'vitest';
import type { ValidationReport } from '../../core/types.ts';
import {
  MAX_VALIDATION_RETRIES,
  canRetryValidation,
  channelSetupReducer,
  initialChannelSetup,
  type ChannelSetupAction,
  type ChannelSetupState,
} from './channelSetup.ts';

const REPORT = { channel: 'gaze', meanErrPx: 120 } as unknown as ValidationReport;
const run = (state: ChannelSetupState, ...actions: ChannelSetupAction[]) => actions.reduce(channelSetupReducer, state);

describe('channel setup', () => {
  it('mouse: start, then a confirmation', () => {
    const s = run(initialChannelSetup(false, false), { type: 'started', calibratable: false });
    expect(s.stage.kind).toBe('confirm');
    expect(run(s, { type: 'confirm' }).stage.kind).toBe('done');
  });

  it('head/gaze: start, calibrate, validate, accept', () => {
    const s = run(
      initialChannelSetup(false, true),
      { type: 'started', calibratable: true },
      { type: 'begin_calibration' },
      { type: 'calibration_done', ok: true },
    );
    expect(s.stage.kind).toBe('validating');
    expect(run(s, { type: 'validation_accepted' }).stage.kind).toBe('done');
  });

  it('a source that is already running skips starting (recalibration later in the block)', () => {
    expect(initialChannelSetup(true, true).stage).toEqual({ kind: 'calibrate_prompt', note: null });
    expect(initialChannelSetup(true, false).stage).toEqual({ kind: 'confirm' });
  });

  it('a failed start can be retried', () => {
    const failed = run(initialChannelSetup(false, true), { type: 'start_failed', error: 'Camera permission was denied.' });
    expect(failed.stage).toEqual({ kind: 'start_failed', error: 'Camera permission was denied.' });
    expect(run(failed, { type: 'retry_start' }).stage.kind).toBe('starting');
  });

  it('a failed or cancelled calibration returns to the prompt with a note', () => {
    const calibrating = run(initialChannelSetup(true, true), { type: 'begin_calibration' });
    expect(run(calibrating, { type: 'calibration_done', ok: false, reason: 'too few points' }).stage).toEqual({
      kind: 'calibrate_prompt',
      note: 'Calibration failed: too few points. Calibrate again.',
    });
    const cancelled = run(calibrating, { type: 'calibration_cancelled' });
    expect(cancelled.stage).toMatchObject({ kind: 'calibrate_prompt', note: expect.stringMatching(/cancelled/) });
  });

  it(`allows ${MAX_VALIDATION_RETRIES} recalibrations after failed validations, then asks for an override`, () => {
    let s = run(initialChannelSetup(true, true), { type: 'begin_calibration' }, { type: 'calibration_done', ok: true });
    for (let i = 1; i <= MAX_VALIDATION_RETRIES; i++) {
      expect(canRetryValidation(s)).toBe(true);
      s = run(s, { type: 'validation_rejected', report: REPORT });
      expect(s).toEqual({ stage: { kind: 'calibrating' }, retries: i });
      s = run(s, { type: 'calibration_done', ok: true });
    }
    expect(canRetryValidation(s)).toBe(false);
    s = run(s, { type: 'validation_rejected', report: REPORT });
    expect(s.stage).toEqual({ kind: 'retry_limit', report: REPORT });
    expect(run(s, { type: 'override_accept' }).stage.kind).toBe('done');
    const again = run(s, { type: 'override_recalibrate' });
    expect(again).toEqual({ stage: { kind: 'calibrating' }, retries: MAX_VALIDATION_RETRIES + 1 });
  });

  it('ignores actions that do not belong to the current stage', () => {
    const s = initialChannelSetup(false, true);
    for (const a of [
      { type: 'confirm' },
      { type: 'begin_calibration' },
      { type: 'validation_accepted' },
      { type: 'override_accept' },
      { type: 'calibration_done', ok: true },
    ] as ChannelSetupAction[]) {
      expect(channelSetupReducer(s, a)).toBe(s);
    }
  });
});
