/**
 * NASA-TLX (raw) after a condition: the six subscales as unnumbered 0–100 sliders that snap to
 * steps of 5 (20 intervals, as on the paper form). The thumb is hidden until a scale is rated, so
 * no starting value anchors the answer, and Continue needs all six. Logs `tlx` with the RTLX.
 */
import { useId, useState } from 'react';
import type { TlxRatings } from '../../core/types.ts';
import { TLX_SUBSCALES, snapTlxRating, type TlxSubscale } from '../tlx.ts';
import type { TlxStep } from '../runner/steps.ts';
import { useContinueKey } from './sessionControls.ts';
import type { StepScreenProps } from './studyRun.ts';

function TlxScale({ subscale, value, onRate }: { subscale: TlxSubscale; value: number | undefined; onRate(v: number): void }) {
  const id = useId();
  const rate = (el: HTMLInputElement) => onRate(snapTlxRating(Number(el.value)));
  return (
    <div className="fk-tlx__scale" data-rated={value !== undefined}>
      <label className="fk-tlx__title" htmlFor={id}>
        {subscale.title}
      </label>
      <p className="fk-tlx__question" id={`${id}-q`}>
        {subscale.question}
      </p>
      <input
        id={id}
        className="fk-tlx__slider"
        type="range"
        min={0}
        max={100}
        step={5}
        value={value ?? 50}
        aria-describedby={`${id}-q`}
        aria-valuetext={value === undefined ? 'not rated yet' : undefined}
        onChange={(e) => rate(e.currentTarget)}
        // A click exactly on the (hidden) middle position changes nothing, so it would not fire onChange.
        onPointerUp={(e) => rate(e.currentTarget)}
      />
      <div className="fk-tlx__anchors" aria-hidden="true">
        <span>{subscale.low}</span>
        <span>{subscale.high}</span>
      </div>
    </div>
  );
}

export function TlxScreen({ run, step, pos, paused }: StepScreenProps<TlxStep>) {
  const { session } = run;
  const [ratings, setRatings] = useState<Partial<TlxRatings>>({});
  const missing = TLX_SUBSCALES.filter((s) => ratings[s.key] === undefined).length;
  const submit = () => {
    if (missing === 0) session.submitTlx(pos, ratings as TlxRatings);
  };
  useContinueKey(submit, missing === 0 && !paused);
  const { condition, decoderLabel } = step.cell;

  return (
    <main className="fk-page fk-tlx">
      <p className="fk-study-kicker">
        Workload · Keys {condition.keys} · Decoder {decoderLabel}
      </p>
      <h1>How was that keyboard?</h1>
      <p className="fk-study-lead">
        Think about the phrases you just typed. For each question, click on the line where your answer lies. There are no
        right or wrong answers.
      </p>
      {TLX_SUBSCALES.map((s) => (
        <TlxScale key={s.key} subscale={s} value={ratings[s.key]} onRate={(v) => setRatings((r) => ({ ...r, [s.key]: v }))} />
      ))}
      <div className="fk-inline fk-tlx__actions">
        <button type="button" className="fk-btn fk-btn--primary fk-btn--large" disabled={missing > 0} onClick={submit}>
          Continue <kbd>Enter</kbd>
        </button>
        {missing > 0 && (
          <span className="fk-muted">
            {missing} {missing === 1 ? 'question' : 'questions'} left
          </span>
        )}
      </div>
    </main>
  );
}
