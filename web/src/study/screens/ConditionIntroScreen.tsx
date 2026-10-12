/**
 * Intro card of a condition (ARCHITECTURE §10: "Keys: K, Decoder: A/B"). While it is shown, the
 * condition's decoder is built and warmed up; Continue (Space/Enter, a click, or a dwell on the
 * Continue target) logs `condition_start` with the layout, dwell and key geometry the trials use.
 * For an LLM condition the server is checked: when it is down, the decoder would only fall back to
 * n-gram ranking, so the experimenter is told, in words that do not name the decoder.
 */
import { useState } from 'react';
import { CHANNEL_LABELS } from '../../app/channel.ts';
import { useAsync, useServerHealth } from '../../app/services.ts';
import { useViewportSize } from '../../app/useViewportSize.ts';
import { groupColor } from '../../keyboard/display.ts';
import { getLayout } from '../../keyboard/layouts.ts';
import { conditionDetails, conditionDwell } from '../runner/conditionConfig.ts';
import type { ConditionIntroStep } from '../runner/steps.ts';
import { DwellContinue } from './DwellContinue.tsx';
import { useContinueKey } from './sessionControls.ts';
import { blockSource, type StepScreenProps } from './studyRun.ts';

export function ConditionIntroScreen({ run, step, pos, paused }: StepScreenProps<ConditionIntroStep>) {
  const { session, resources, config } = run;
  const { condition, decoderLabel, trials } = step.cell;
  const [decoderPromise, setDecoderPromise] = useState(() => resources.decoder(step.blockIndex, step.conditionIndex, condition));
  const decoder = useAsync(decoderPromise);
  const server = useServerHealth();
  const serverMissing = condition.decoder === 'llm' && (server.state === 'down' || server.state === 'loading');
  const viewport = useViewportSize();
  const [source] = useState(() => blockSource(run, step.blockIndex));
  const layout = getLayout(condition.layoutId);
  const ready = decoder.status === 'ok';
  const block = session.info.plan.blocks[step.blockIndex];
  const practice = trials.filter((t) => t.practice).length;

  const onContinue = () => {
    if (ready) session.startCondition(pos, conditionDetails(condition, viewport, config.condition));
  };
  useContinueKey(onContinue, ready && !paused);

  return (
    <main className="fk-study-card fk-study-card--condition">
      <p className="fk-study-kicker">
        Block {step.blockIndex + 1} · {CHANNEL_LABELS[block.channel]} · Condition {step.conditionIndex + 1} of {block.conditions.length}
      </p>
      <div className="fk-condition">
        <div className="fk-condition__item">
          <span className="fk-condition__label">Keys</span>
          <span className="fk-condition__value">{condition.keys}</span>
        </div>
        <div className="fk-condition__item">
          <span className="fk-condition__label">Decoder</span>
          <span className="fk-condition__value">{decoderLabel}</span>
        </div>
      </div>
      <ol className="fk-condition__groups" aria-label="Letter keys">
        {layout.groups.map((g, i) => (
          <li key={g} style={{ borderColor: groupColor(i) }}>
            {g}
          </li>
        ))}
      </ol>
      <p className="fk-muted fk-tabular">
        {trials.length} {trials.length === 1 ? 'phrase' : 'phrases'}
        {practice > 0 ? ` (the first ${practice === 1 ? 'one is' : `${practice} are`} practice)` : ''} · dwell{' '}
        {conditionDwell(config.protocol, condition.channel).dwellMs} ms
      </p>
      {decoder.status === 'pending' && <p className="fk-muted">Preparing decoder {decoderLabel}…</p>}
      {serverMissing && (
        <p className="fk-notice" role="status">
          The decoder server is not ready. Experimenter: check it before continuing, or press <kbd>Esc</kbd> for options.
        </p>
      )}
      {decoder.status === 'error' && (
        <div className="fk-notice fk-notice--error" role="alert">
          <p>The decoder could not be prepared: {decoder.error.message}</p>
          <button
            type="button"
            className="fk-btn"
            onClick={() => setDecoderPromise(resources.decoder(step.blockIndex, step.conditionIndex, condition))}
          >
            Try again
          </button>
        </div>
      )}
      <DwellContinue
        source={source}
        dwellMs={conditionDwell(config.protocol, condition.channel).dwellMs}
        display={config.app.display}
        label={ready ? 'Continue' : 'Preparing…'}
        disabled={!ready || paused}
        showCursor={config.app.cursorVisible[source.kind]}
        sound={config.app.sound.enabled}
        onSelect={onContinue}
      />
    </main>
  );
}
