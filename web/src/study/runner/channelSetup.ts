/**
 * The stages of a block's channel setup (ARCHITECTURE §5 "Validation"; STUDY_PROTOCOL §4 "Rules"),
 * as a reducer. DOM-free.
 *
 *   starting ──started──▶ confirm            (mouse, or any source without calibration)
 *            └─────────▶ calibrate_prompt ──▶ calibrating ──ok──▶ validating ──accept──▶ done
 *                             ▲                    │ failed / cancelled   │ recalibrate
 *                             └────────────────────┘                      ▼
 *                                                      calibrating (retry 1, 2) … then retry_limit
 *
 * After MAX_VALIDATION_RETRIES recalibrations, a rejected validation leads to `retry_limit`, where
 * the experimenter overrides (accepts the calibration; the protocol says to accept and note it)
 * or insists on another calibration. A source that is already running when the screen opens (a
 * recalibration later in the block) skips `starting`.
 */
import type { ValidationReport } from '../../core/types.ts';

/** Recalibrations offered after a failed validation before the experimenter must override. */
export const MAX_VALIDATION_RETRIES = 2;

export type ChannelSetupStage =
  | { kind: 'starting' }
  | { kind: 'start_failed'; error: string }
  | { kind: 'confirm' }
  | { kind: 'calibrate_prompt'; note: string | null }
  | { kind: 'calibrating' }
  | { kind: 'validating' }
  | { kind: 'retry_limit'; report: ValidationReport }
  | { kind: 'done' };

export interface ChannelSetupState {
  stage: ChannelSetupStage;
  /** Recalibrations after a rejected validation so far. */
  retries: number;
}

export type ChannelSetupAction =
  | { type: 'started'; calibratable: boolean }
  | { type: 'start_failed'; error: string }
  | { type: 'retry_start' }
  | { type: 'begin_calibration' }
  | { type: 'calibration_done'; ok: boolean; reason?: string }
  | { type: 'calibration_cancelled' }
  | { type: 'validation_accepted' }
  | { type: 'validation_rejected'; report: ValidationReport }
  | { type: 'override_accept' }
  | { type: 'override_recalibrate' }
  | { type: 'confirm' };

/** The first state: `starting`, or past it when the source is already running. */
export function initialChannelSetup(running: boolean, calibratable: boolean): ChannelSetupState {
  return {
    stage: !running ? { kind: 'starting' } : calibratable ? { kind: 'calibrate_prompt', note: null } : { kind: 'confirm' },
    retries: 0,
  };
}

/** True when a rejected validation may still lead straight to a new calibration. */
export function canRetryValidation(state: ChannelSetupState): boolean {
  return state.retries < MAX_VALIDATION_RETRIES;
}

/** Transitions; an action that does not apply to the current stage leaves the state unchanged. */
export function channelSetupReducer(state: ChannelSetupState, action: ChannelSetupAction): ChannelSetupState {
  const { stage } = state;
  const to = (next: ChannelSetupStage, retries = state.retries): ChannelSetupState => ({ stage: next, retries });
  switch (action.type) {
    case 'started':
      if (stage.kind !== 'starting') return state;
      return to(action.calibratable ? { kind: 'calibrate_prompt', note: null } : { kind: 'confirm' });
    case 'start_failed':
      return stage.kind === 'starting' ? to({ kind: 'start_failed', error: action.error }) : state;
    case 'retry_start':
      return stage.kind === 'start_failed' ? to({ kind: 'starting' }) : state;
    case 'begin_calibration':
      return stage.kind === 'calibrate_prompt' ? to({ kind: 'calibrating' }) : state;
    case 'calibration_done':
      if (stage.kind !== 'calibrating') return state;
      return action.ok
        ? to({ kind: 'validating' })
        : to({ kind: 'calibrate_prompt', note: `Calibration failed${action.reason ? `: ${action.reason}` : ''}. Calibrate again.` });
    case 'calibration_cancelled':
      return stage.kind === 'calibrating'
        ? to({ kind: 'calibrate_prompt', note: 'Calibration was cancelled. It has to be run again before the trials continue.' })
        : state;
    case 'validation_accepted':
      return stage.kind === 'validating' ? to({ kind: 'done' }) : state;
    case 'validation_rejected':
      if (stage.kind !== 'validating') return state;
      return canRetryValidation(state)
        ? to({ kind: 'calibrating' }, state.retries + 1)
        : to({ kind: 'retry_limit', report: action.report });
    case 'override_accept':
      return stage.kind === 'retry_limit' ? to({ kind: 'done' }) : state;
    case 'override_recalibrate':
      return stage.kind === 'retry_limit' ? to({ kind: 'calibrating' }, state.retries + 1) : state;
    case 'confirm':
      return stage.kind === 'confirm' ? to({ kind: 'done' }) : state;
  }
}
