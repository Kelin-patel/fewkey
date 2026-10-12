/**
 * One trial: the typing surface with the Start gate and the phrase, below a status bar (practice
 * label, trial counter, condition). The surface logs the composer, dwell and pointer events into
 * the session logger; the Start selection (drift, then `trial_start`) and Done (`trial_end`, upload,
 * next step) go through the session. A re-run after a recalibration is a new mount (new key).
 *
 * LLM fallbacks are shown to the experimenter as a "⚠ n" in the status bar (details on hover)
 * rather than the surface's "LLM unavailable" warning, which would unblind the decoder labels.
 */
import { useMemo, useState } from 'react';
import { CHANNEL_LABELS } from '../../app/channel.ts';
import { useAsync } from '../../app/services.ts';
import { TypingSurface } from '../../app/TypingSurface.tsx';
import type { FallbackReport } from '../../app/typingSession.ts';
import { getLayout } from '../../keyboard/layouts.ts';
import { TRIAL_BAR_PX, conditionDwell } from '../runner/conditionConfig.ts';
import type { FlowProgress } from '../runner/flow.ts';
import type { TrialRole, TrialStep } from '../runner/steps.ts';
import { blockSource, type StepScreenProps } from './studyRun.ts';

const ROLE_LABEL: Record<TrialRole, string | null> = { warmup: 'Practice · warm-up', practice: 'Practice', test: null };

export function TrialScreen({ run, step, pos, paused, progress }: StepScreenProps<TrialStep> & { progress: FlowProgress }) {
  const { session, resources, config } = run;
  const { condition, decoderLabel } = step.cell;
  const [source] = useState(() => blockSource(run, step.blockIndex));
  const [decoderPromise] = useState(() => resources.decoder(step.blockIndex, step.conditionIndex, condition));
  const decoder = useAsync(decoderPromise);
  const dwell = useMemo(() => conditionDwell(config.protocol, condition.channel), [config.protocol, condition.channel]);
  const autopilot = config.testOptions.autopilot;
  const role = ROLE_LABEL[step.role];
  const [fallbacks, setFallbacks] = useState<FallbackReport | null>(null);

  return (
    <>
      <header className="fk-trialbar" style={{ height: TRIAL_BAR_PX }}>
        {role && <span className="fk-trialbar__practice">{role}</span>}
        <span className="fk-trialbar__count fk-tabular">
          Phrase {step.ordinal + 1} of {progress.totalTrials}
        </span>
        <span className="fk-trialbar__cond">
          Block {step.blockIndex + 1} · {CHANNEL_LABELS[condition.channel]} · Keys {condition.keys} · Decoder {decoderLabel}
          {autopilot ? ' · autopilot' : ''}
        </span>
        {fallbacks && (
          // For the experimenter, in a form that does not name the decoder to the participant.
          <span
            className="fk-trialbar__alert fk-tabular"
            role="status"
            title={`${fallbacks.count} LLM ${fallbacks.count === 1 ? 'decode' : 'decodes'} in this phrase fell back to n-gram ranking${fallbacks.lastError ? ` (${fallbacks.lastError})` : ''}. Check the LLM server.`}
          >
            ⚠ {fallbacks.count}
          </span>
        )}
        <span className="fk-trialbar__hint">
          <kbd>Esc</kbd> pause
        </span>
      </header>
      {decoder.status === 'ok' ? (
        <TypingSurface
          source={source}
          layout={getLayout(condition.layoutId)}
          decoder={decoder.value}
          dwell={dwell}
          display={config.app.display}
          geometryOptions={config.geometryOptions}
          logger={session.logger}
          phrase={step.trial.phrase}
          showCursor={config.app.cursorVisible[source.kind]}
          sound={config.app.sound.enabled}
          startGate
          driftThresholdDeg={config.app.driftThresholdDeg}
          onGateComplete={(drift) => session.beginTrial(pos, drift)}
          logPointer
          paused={paused}
          autopilot={autopilot}
          autopilotDwellMs={config.condition.autopilotDwellMs}
          topInsetPx={TRIAL_BAR_PX}
          fallbackWarning={false}
          onFallbacks={setFallbacks}
          onDone={() => session.finishTrial(pos)}
        />
      ) : (
        <main className="fk-study-card">
          {decoder.status === 'error' ? (
            <p className="fk-notice fk-notice--error" role="alert">
              The decoder could not be prepared: {decoder.error.message}. Press <kbd>Esc</kbd> to skip the phrase or end
              the session.
            </p>
          ) : (
            <p className="fk-muted">Preparing decoder {decoderLabel}…</p>
          )}
        </main>
      )}
    </>
  );
}
