/**
 * Starting a session from the setup screen: the session id, the logger (uploads to the log
 * server, a local copy in IndexedDB), the session controller and the session's live resources
 * (pointer sources and decoders). Browser only.
 */
import { geometryOptionsFrom } from '../../app/channel.ts';
import { localLogStore, prepareDecoder } from '../../app/services.ts';
import type { AppSettings } from '../../core/settings.ts';
import type { PointerSource, SessionPlan } from '../../core/types.ts';
import { createSource } from '../../input/createSource.ts';
import type { KeyboardGeometryOptions } from '../../keyboard/geometry.ts';
import { HttpUploader, SessionLogger } from '../logger.ts';
import type { ProtocolConfig } from '../protocol.ts';
import type { ConditionContext } from '../runner/conditionConfig.ts';
import type { FlowPosition } from '../runner/flow.ts';
import { SessionResources } from '../runner/resources.ts';
import { StudySession } from '../runner/session.ts';
import { APP_VERSION, isTestMode, makeSessionId, studySettings, type LlmCheck, type TestOptions } from '../runner/setup.ts';
import type { Step } from '../runner/steps.ts';

/** What the session was started with; the screens read it instead of the live settings. */
export interface RunConfig {
  /** The app settings at Start (display, cursor, sound, drift threshold…), fixed for the session. */
  app: AppSettings;
  protocol: ProtocolConfig;
  testOptions: TestOptions;
  geometryOptions: Partial<KeyboardGeometryOptions>;
  /** Keyboard and dwell configuration shared by condition intros and trials. */
  condition: ConditionContext;
}

export interface StudyRun {
  session: StudySession;
  resources: SessionResources;
  config: RunConfig;
}

/** Props of the screen of one step. */
export interface StepScreenProps<S extends Step> {
  run: StudyRun;
  step: S;
  /** The showing this screen belongs to; passed back with every result. */
  pos: FlowPosition;
  /** The pause menu is open: the screen must not take input or advance. */
  paused: boolean;
}

/** The pointer source of block `blockIndex` (the mouse for every block in that test mode). */
export function blockSource(run: StudyRun, blockIndex: number): PointerSource {
  return run.resources.source(blockIndex, run.session.info.plan.blocks[blockIndex].channel);
}

export interface StartRequest {
  participantId: string;
  participantNumber: number;
  session: number;
  plan: SessionPlan;
  protocol: ProtocolConfig;
  testOptions: TestOptions;
  app: AppSettings;
  llm: LlmCheck;
}

/** Create the session and log `session_start` (call after entering fullscreen: the viewport is logged). */
export function createStudyRun(req: StartRequest, start: Date = new Date()): StudyRun {
  const sessionId = makeSessionId(req.participantId, req.session, start);
  const logger = new SessionLogger({
    sessionId,
    participantId: req.participantId,
    session: req.session,
    uploader: new HttpUploader(),
    store: localLogStore,
  });
  const session = new StudySession(
    {
      sessionId,
      participantId: req.participantId,
      participantNumber: req.participantNumber,
      session: req.session,
      appVersion: APP_VERSION,
      display: { ...req.app.display },
      settings: studySettings(req.app, req.protocol, req.testOptions, req.llm),
      plan: req.plan,
      warmupPerBlock: req.protocol.warmupPerBlock,
      testMode: isTestMode(req.testOptions),
    },
    logger,
  );
  const resources = new SessionResources(
    {
      createSource: (kind) => createSource(kind),
      prepareDecoder: (c) => prepareDecoder(c.decoder, c.layoutId, req.app),
    },
    { mouseForAllChannels: req.testOptions.mouseForAllChannels },
  );
  session.start({ wall: start.toISOString(), userAgent: navigator.userAgent, viewport: { w: window.innerWidth, h: window.innerHeight } });

  const geometryOptions = geometryOptionsFrom(req.app);
  const autopilot = req.testOptions.autopilot;
  return {
    session,
    resources,
    config: {
      app: req.app,
      protocol: req.protocol,
      testOptions: req.testOptions,
      geometryOptions,
      condition: {
        protocol: req.protocol,
        display: req.app.display,
        geometryOptions,
        ...(autopilot && req.app.test.autopilotDwellMs !== undefined ? { autopilotDwellMs: req.app.test.autopilotDwellMs } : {}),
      },
    },
  };
}
