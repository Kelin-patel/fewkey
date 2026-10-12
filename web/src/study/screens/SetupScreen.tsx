/**
 * Session setup (ARCHITECTURE §10 "Setup"; STUDY_PROTOCOL §4): participant ID, number and session,
 * the apparatus checks, experimenter test options, and a preview of the counterbalanced plan.
 * Start unlocks audio, enters fullscreen and creates the session (which logs `session_start`).
 */
import { useId, useMemo, useState } from 'react';
import { Page } from '../../app/components/Page.tsx';
import { Segmented } from '../../app/components/Segmented.tsx';
import { getLexicon, getPhrases, useAsync, useServerHealth } from '../../app/services.ts';
import { useSettings } from '../../app/useSettings.ts';
import { getSettings } from '../../core/settings.ts';
import type { SessionPlan } from '../../core/types.ts';
import { sounds } from '../../dwell/sounds.ts';
import { countTrials, generateSessionPlan, planSummary } from '../protocol.ts';
import {
  NO_TEST_OPTIONS,
  SESSIONS,
  idNumberMismatch,
  parseParticipantNumber,
  protocolFor,
  validateSetup,
  type SetupFields,
  type TestOptions,
} from '../runner/setup.ts';
import { enterFullscreen } from './sessionControls.ts';
import { CameraCheck, DataCheck, DisplayCheck, ServerCheck } from './SetupChecks.tsx';
import { createStudyRun, type StudyRun } from './studyRun.ts';
import { TestOptionsFields } from './TestOptionsFields.tsx';

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

function attempt<T>(make: () => T): Outcome<T> {
  try {
    return { ok: true, value: make() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface SetupScreenProps {
  onStart(run: StudyRun): void;
}

export function SetupScreen({ onStart }: SetupScreenProps) {
  const settings = useSettings();
  const health = useServerHealth();
  const lexicon = useAsync(getLexicon());
  const phrases = useAsync(getPhrases());
  const [fields, setFields] = useState<SetupFields>({ participantId: '', participantNumber: '', session: 1 });
  const [testOptions, setTestOptions] = useState<TestOptions>(() => ({ ...NO_TEST_OPTIONS, autopilot: getSettings().test.autopilot }));
  const [llmOverride, setLlmOverride] = useState(false);
  const [starting, setStarting] = useState(false);
  const idField = useId();
  const numberField = useId();

  const errors = validateSetup(fields);
  const participantNumber = parseParticipantNumber(fields.participantNumber);
  const mismatch = idNumberMismatch(fields.participantId, participantNumber);
  const protocol = useMemo(() => attempt(() => protocolFor(testOptions)), [testOptions]);
  const eligible = phrases.status === 'ok' ? phrases.value.eligible : null;
  const plan = useMemo((): Outcome<SessionPlan> | null => {
    if (!eligible || !protocol.ok || participantNumber === null || errors.participantId) return null;
    return attempt(() => generateSessionPlan(fields.participantId, participantNumber, fields.session, eligible, protocol.value));
  }, [eligible, protocol, participantNumber, errors.participantId, fields.participantId, fields.session]);

  const llmReady = health.state === 'ok';
  const blockers = [
    errors.participantId && 'a valid participant ID',
    errors.participantNumber && 'a participant number',
    !protocol.ok && protocol.error,
    plan && !plan.ok && plan.error,
    lexicon.status !== 'ok' && 'the lexicon',
    phrases.status !== 'ok' && 'the phrases',
    !llmReady && !llmOverride && 'a ready LLM server (or the override)',
  ].filter((b): b is string => typeof b === 'string');

  // Everything Start needs, or null while something is missing.
  const launch =
    blockers.length === 0 && plan?.ok && protocol.ok && participantNumber !== null
      ? { config: protocol.value, plan: plan.value, participantNumber }
      : null;

  const start = async ({ config, plan: sessionPlan, participantNumber: number }: NonNullable<typeof launch>) => {
    sounds.unlock(); // this click is the user gesture that lets the selection sounds play
    setStarting(true);
    await enterFullscreen(); // before the session starts: session_start logs the fullscreen viewport
    onStart(
      createStudyRun({
        participantId: fields.participantId,
        participantNumber: number,
        session: fields.session,
        plan: sessionPlan,
        protocol: config,
        testOptions,
        app: getSettings(),
        llm: {
          state: health.state,
          model: health.health?.model ?? null,
          device: health.health?.device ?? null,
          format: health.health?.format ?? null,
          override: !llmReady && llmOverride,
        },
      }),
    );
  };
  const counts = plan?.ok ? countTrials(plan.value) : null;

  return (
    <Page title="Run study">
      <section className="fk-card fk-section" aria-labelledby="setup-participant">
        <h2 id="setup-participant">Participant</h2>
        <div className="fk-row">
          <label className="fk-row__label" htmlFor={idField}>
            Participant ID
          </label>
          <input
            id={idField}
            type="text"
            value={fields.participantId}
            autoComplete="off"
            spellCheck={false}
            placeholder="P07"
            aria-invalid={fields.participantId !== '' && errors.participantId !== undefined}
            onChange={(e) => setFields({ ...fields, participantId: e.target.value.trim() })}
          />
          {fields.participantId !== '' && errors.participantId && <p className="fk-row__hint fk-setup__error">{errors.participantId}</p>}
        </div>
        <div className="fk-row">
          <label className="fk-row__label" htmlFor={numberField}>
            Participant number
          </label>
          <input
            id={numberField}
            type="number"
            min={1}
            max={999}
            value={fields.participantNumber}
            aria-invalid={fields.participantNumber !== '' && errors.participantNumber !== undefined}
            onChange={(e) => setFields({ ...fields, participantNumber: e.target.value })}
          />
          <p className="fk-row__hint fk-muted">Drives the counterbalancing and the phrase order (1–999).</p>
          {fields.participantNumber !== '' && errors.participantNumber && (
            <p className="fk-row__hint fk-setup__error">{errors.participantNumber}</p>
          )}
          {mismatch && <p className="fk-row__hint fk-setup__warn">{mismatch}</p>}
        </div>
        <div className="fk-row">
          <span className="fk-row__label">Session</span>
          <Segmented
            label="Session"
            value={fields.session}
            options={SESSIONS.map((s) => ({ value: s, label: String(s) }))}
            onChange={(session) => setFields({ ...fields, session })}
          />
        </div>
      </section>

      <DisplayCheck settings={settings} />
      <ServerCheck health={health} override={llmOverride} onOverride={setLlmOverride} />
      <CameraCheck />
      <DataCheck lexicon={lexicon} phrases={phrases} />
      <TestOptionsFields value={testOptions} autopilotDwellMs={settings.test.autopilotDwellMs} onChange={setTestOptions} />

      <section className="fk-card fk-section" aria-labelledby="setup-plan">
        <h2 id="setup-plan">Plan</h2>
        {plan?.ok && counts ? (
          <>
            <p className="fk-tabular">
              {counts.total} phrases: {counts.practice} practice and warm-up, {counts.test} test.{' '}
              <span className="fk-muted">The decoder letters (A/B) are what the participant sees.</span>
            </p>
            <pre className="fk-pre fk-setup__plan">{planSummary(plan.value)}</pre>
          </>
        ) : (
          <p className="fk-muted">{plan && !plan.ok ? plan.error : 'Enter the participant to see the plan.'}</p>
        )}
      </section>

      <div className="fk-setup__start">
        <button
          type="button"
          className="fk-btn fk-btn--primary fk-btn--large"
          disabled={!launch || starting}
          onClick={() => {
            if (launch) void start(launch);
          }}
        >
          {starting ? 'Starting…' : 'Start session'}
        </button>
        <p className="fk-muted">
          {blockers.length > 0
            ? `Needs ${blockers.join(', ')}.`
            : 'Starts in fullscreen. During the session: Esc pauses, F toggles fullscreen.'}
        </p>
      </div>
    </Page>
  );
}
