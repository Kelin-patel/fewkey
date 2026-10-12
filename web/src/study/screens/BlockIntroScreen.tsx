import { CHANNEL_LABELS } from '../../app/channel.ts';
import type { BlockIntroStep } from '../runner/steps.ts';
import { CHANNEL_INSTRUCTIONS, GENERAL_INSTRUCTIONS, START_TARGET_NOTE } from './instructions.ts';
import { useContinueKey, useIsFullscreen } from './sessionControls.ts';
import type { StepScreenProps } from './studyRun.ts';

/**
 * Start of a channel block: the channel, the instructions to read aloud (the full script in the
 * first block, the channel part in later ones) and what comes next.
 */
export function BlockIntroScreen({ run, step, pos, paused }: StepScreenProps<BlockIntroStep>) {
  const { session, config } = run;
  const fullscreen = useIsFullscreen();
  const onContinue = () => session.continueIntro(pos);
  useContinueKey(onContinue, !paused);
  const calibrates = step.channel !== 'mouse' && !config.testOptions.mouseForAllChannels;

  return (
    <main className="fk-study-card">
      <p className="fk-study-kicker">
        Block {step.blockIndex + 1} of {session.info.plan.blocks.length}
      </p>
      <h1>{CHANNEL_LABELS[step.channel]}</h1>
      {config.testOptions.mouseForAllChannels && step.channel !== 'mouse' && (
        <p className="fk-notice">Test mode: this block is driven by the mouse.</p>
      )}
      {step.blockIndex === 0 && (
        <div className="fk-study-script">
          {GENERAL_INSTRUCTIONS.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
      <p className="fk-study-lead">{CHANNEL_INSTRUCTIONS[step.channel]}</p>
      <p>{START_TARGET_NOTE}</p>
      <p className="fk-muted">Next: {calibrates ? 'calibration and a short accuracy check.' : 'a quick pointer check.'}</p>
      {!fullscreen && (
        <p className="fk-notice" role="note">
          The study is not in fullscreen. Press <kbd>F</kbd>.
        </p>
      )}
      <button type="button" className="fk-btn fk-btn--primary fk-btn--large" onClick={onContinue}>
        Continue <kbd>Space</kbd>
      </button>
    </main>
  );
}
