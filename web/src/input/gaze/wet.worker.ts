/**
 * Module worker running WebEyeTrack (webeyetrack@0.0.2) for GazeSource. We use the library's
 * `WebEyeTrack` class directly, never `WebEyeTrackProxy`, because the proxy installs a global
 * click listener that cannot be removed and silently retrains the model on every click
 * (docs/research/webeyetrack.md §1.7).
 *
 * Created by GazeSource with
 *   new Worker(new URL('./gaze/wet.worker.ts', import.meta.url), { type: 'module' })
 *
 * Network: the library loads the BlazeGaze weights from `${origin}/web/model.json` (served from
 * web/public/web/), and MediaPipe's WASM and face model from cdn.jsdelivr.net and
 * storage.googleapis.com (hardcoded). So the gaze channel needs internet access.
 */
import './importScriptsShim.ts';
import { WebEyeTrack } from 'webeyetrack';
import type { FromWorker, ToWorker } from './messages.ts';
import { WetWorkerCore } from './wetCore.ts';

/**
 * Lifetime of 'click' calibration points in WebEyeTrack. Irrelevant here: we never call
 * handleClick(), and 'calib' points never expire. Value = library default.
 */
const CLICK_TTL_S = 60;

interface WorkerScope {
  postMessage(msg: FromWorker): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
}

const scope = self as unknown as WorkerScope;

const core = new WetWorkerCore({
  createTracker: (maxPoints) => new WebEyeTrack(maxPoints, CLICK_TTL_S),
  post: (msg) => scope.postMessage(msg),
  now: () => performance.now(),
});

// Serialise handling. step() is async, so without the queue a later message (e.g. the end of a
// calibration window) could be handled while an earlier frame is still being processed.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (e) => {
  const msg = e.data;
  queue = queue
    .then(() => core.handle(msg))
    .catch((err: unknown) => {
      scope.postMessage({ type: 'error', stage: 'runtime', message: err instanceof Error ? err.message : String(err) });
    });
};
