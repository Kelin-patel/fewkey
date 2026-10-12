# Webcam gaze input for FewKey: WebEyeTrack primary, WebGazer fallback

**Bottom line:**
- **Use `webeyetrack@0.0.2` (MIT) as the gaze tracker.** Run its `WebEyeTrack` class inside your own module worker, with a small `importScripts` shim (§1.6). I built this in a scratch Vite 8.3.2 project and it works in both dev and production builds. Doing it this way lets you set calibration size and parameters, and replace the library's smoothing filter (it overshoots by about 16%). It also avoids the library's built-in click listener, which you cannot remove.
- **WebGazer 3.5.3 is a usable fallback, but only with care.** It is GPL-3.0 and no longer maintained (3.5.3 is the final release). `import webgazer from 'webgazer'` breaks in a Vite production build; I confirmed this. The fix is in §2.
- **No other tracker justifies switching.** HiFiGaze (CHI 2026) has no public code.

**What I could not test:** the browser pane blocks the camera, so nothing ran on a live webcam feed. Model loading and inference were confirmed using a still portrait photo instead.

**One problem to fix by hand:** I accidentally wrote a 16 KB text dump to `C:\Program Files\Git\tmp_wet.txt`, outside the scratch folder. A safety check stopped me deleting it. It is harmless; please delete it.

---

## 1. WebEyeTrack (primary)

### 1.1 Package facts (checked against the npm tarball, the GitHub source and the npm registry)
| Item | Value |
|---|---|
| Paper | arXiv 2508.19544 (27 Aug 2025), Davalos, Zhang, Srivastava, … Biswas (Vanderbilt, Trinity, St. Mary's) |
| Repo | https://github.com/RedForestAI/WebEyeTrack (MIT, 60 stars; last push 2026-08-31) |
| npm | `webeyetrack@0.0.2`, published 2025-09-18, the only real release. `main: dist/index.js`, `types: dist/index.d.ts`. No `exports` field. |
| Bundle | One webpack UMD file, 2.7 MB. It already contains tfjs 4.22.0, the `@mediapipe/tasks-vision` JS code, and the worker (inlined as a blob string via `worker-loader?inline=no-fallback`). Declared deps: `@mediapipe/tasks-vision ^0.10.18`, `@tensorflow/tfjs ^4.22.0`, `mathjs`, `ml-matrix`, plus `npm-run-all` and `worker-loader`, which are listed as runtime deps by mistake. |
| Exports | `WebEyeTrackProxy, WebEyeTrack, WebcamClient, FaceLandmarkerClient, BlazeGaze, GazeResult` |
| Main branch vs npm | Commits from Aug 2026 are **not on npm**: frame-buffer transfer, a `baseUrl` setting for subpath hosting, and an async affine fit. |
| Fork | `@koyukan/webeyetrack@1.0.4` (MIT, 2026-07-07). Adds ESM/CJS builds, `dispose()`, `proxy.adapt()`, `resetAllBuffers()`, `workerUrl`/`modelPath`, and fixes memory leaks (§1.7). |

### 1.2 Type signatures (copied from the shipped `.d.ts`)
```ts
class WebEyeTrackProxy { status:'idle'|'inference'|'calib'; constructor(webcamClient: WebcamClient); onGazeResults:(g:GazeResult)=>void }
class WebcamClient { constructor(videoElementId:string); startWebcam(cb?:(frame:ImageData, timestamp:number)=>Promise<void>):Promise<void>; stopWebcam():void }
class WebEyeTrack {
  constructor(maxPoints?:number /*5*/, clickTTL?:number /*60 s*/);
  initialize():Promise<void>;
  step(frame:ImageData, timestamp:number):Promise<GazeResult>;
  adapt(eyePatches:ImageData[], headVectors:number[][], faceOrigins3D:number[][], normPogs:number[][],
        stepsInner?:number /*1*/, innerLR?:number /*1e-5*/, ptType?:'calib'|'click'):void; // async in main-branch source
  handleClick(x:number,y:number):void; pruneCalibData():void;
  latestGazeResult: GazeResult|null; maxPoints:number; clickTTL:number; loaded:boolean;
}
interface GazeResult { facialLandmarks: NormalizedLandmark[]; faceRt: Matrix; faceBlendshapes: Classifications[];
  eyePatch: ImageData; headVector:number[]; faceOrigin3D:number[]; metric_transform: Matrix;
  gazeState:'open'|'closed'; normPog:number[]; durations:Record<string,number>; timestamp:number }
```

### 1.3 Output format: checked in the source, and it disagrees with the README
- **`normPog`** is `[x, y]`, each in **[-0.5, 0.5]**. (0,0) is the screen centre; +x is right, +y is down. It is clamped to that range and Kalman-filtered inside `step()`.
  - Convert to pixels with `px = (nx+0.5)*innerWidth`, `py = (ny+0.5)*innerHeight` (this is what the official example does).
- **Blinks and missing faces both report the screen centre.**
  - If either eye's aspect ratio is below 0.2, the result is `gazeState:'closed'` and `normPog:[0,0]`.
  - If no face is found, the result is `facialLandmarks:[]`, `gazeState:'closed'` and `normPog:[0,0]`.
  - **Treat both cases as invalid samples.** Otherwise they register as gaze on whatever key sits at screen centre.
- **`timestamp`** is whatever the frame source passed in. `WebcamClient` passes `video.currentTime`, which is in **seconds**; the README says milliseconds.
- **`durations`** values are `performance.now()` differences, i.e. **milliseconds**; the README says seconds. Keys: `faceLandmarker, prepareInput, blazeGaze, kalmanFilter, total`.
- **`eyePatch`** is 512 wide × 128 high. The model input is `[null,128,512,3]`; the README has the two swapped.
- **`faceOrigin3D[2]`** looks like face-to-camera distance in cm (the code's default guess is 60). It is useful for logging viewing distance. UNVERIFIED units.
- **There is no fixed frame rate.**
  - The proxy reads frames on `requestAnimationFrame` and sends one to the worker only when `status==='idle'`, so output rate is 1 / pipeline latency.
  - Measured with a portrait photo in a module worker (Vite production build, embedded app browser pane: hidden tab, unknown GPU): **about 71 ms per frame, roughly 14 Hz.** Breakdown: FaceLandmarker ~30 ms, eye-patch warp done in JS on the CPU ~24 ms, BlazeGaze ~9 ms, GPU readback plus Kalman ~8 ms.
  - **The first frame took 2.7–4.3 s** while shaders compiled. Run a few warm-up frames before calibration.
  - Expect a faster rate on the RTX laptop in a foreground Chrome tab. UNVERIFIED.

### 1.4 Model weights and network dependencies
- **BlazeGaze weights must be copied into your app.**
  - `0.0.2` loads them from the hardcoded URL `` `${self.location.origin}/web/model.json` `` with `tf.loadLayersModel`.
  - Copy `model.json` (45 KB) and `group1-shard1of1.bin` (624 KB) from the repo's `js/examples/minimal-example/public/web/` into **`public/web/`**. Copies are in scratch at `webeyetrack/repo/web/`.
  - The model is a Keras 2.11 LayersModel: inputs `image[128,512,3]`, `head_vector[3]`, `face_origin_3d[3]`; sub-models `cnn_encoder` (frozen) and `gaze_mlp`.
- **MediaPipe files come from CDNs at runtime, hardcoded in `FaceLandmarkerClient`:**
  - WASM: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm`
  - Model: `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task`
  - Settings: GPU delegate, IMAGE running mode, 1 face, blendshapes on.
  - The lab machine therefore needs internet. To run offline, rewrite those URLs inside your own worker: patch `fetch` and the `importScripts` shim (UNVERIFIED).
- **Web Worker:** the library always uses one. `WebEyeTrackProxy` runs an inline blob worker, so no separate worker file is needed for `0.0.2`.

### 1.5 Vite integration results (`vite@8.3.2`, Node 24; test project at `scratchpad/vitetest`)
| Setup | Dev | Build |
|---|---|---|
| `import { WebcamClient, WebEyeTrackProxy } from 'webeyetrack'` with `public/web/*` and no extra Vite config | works: worker logged "✅ BlazeGaze model loaded" and "Worker is ready", then the expected camera-denied error | works, same logs |
| Own worker importing `{ WebEyeTrack }`, created with `type:'module'`, **without** the shim | – | **fails**: "Module scripts don't support importScripts()" (MediaPipe loads its WASM glue with `importScripts`) |
| Own worker as a classic worker (`new Worker(new URL(...))`, no `type`) | **fails**: "Cannot use import statement outside a module" | works |
| **Own worker with `type:'module'` and the `importScripts` shim** | **works**: init ~300 ms (cached), `maxPoints=9` | **works** |
| `@koyukan/webeyetrack` (`workerUrl:'/webeyetrack.worker.js'`, `modelPath:'/web/model.json'`; copy `dist/webeyetrack.worker.js` to `public/`) | – | models load, then `warmup()` stalled on `tf.nextFrame()`. Probably because the test tab was hidden, which stops `requestAnimationFrame`; I confirmed rAF did not fire there. Avoid starting it in a background tab. |

**Bundle size:** the `0.0.2` page chunk is 2.66 MB (672 KB gzipped), and the own-worker chunk is 2.67 MB. Load it with a dynamic import only in the gaze condition.

### 1.6 Recommended setup: own worker plus shim (worked in dev and production)
```ts
// src/gaze/importScriptsShim.ts — must be the FIRST import in the worker
const g = self as any;
try { g.importScripts?.call?.(g); } catch {           // throws only in module workers
  g.importScripts = (...urls: (string|URL)[]) => {
    for (const u of urls) {
      const xhr = new XMLHttpRequest(); xhr.open('GET', String(u), false); xhr.send(); // sync XHR ok in workers
      if (xhr.status !== 200) throw new Error(`importScripts shim ${xhr.status} ${u}`);
      (0, eval)(xhr.responseText);                     // global-scope eval → defines ModuleFactory
    }
  };
}
export {};
```
```ts
// src/gaze/wet.worker.ts
import './importScriptsShim';
import { WebEyeTrack, type GazeResult } from 'webeyetrack';
let t: WebEyeTrack;
const ring: { t: number; r: GazeResult }[] = [];           // keep last ~3 s for calibration
self.onmessage = async ({ data: { type, payload } }) => {
  if (type === 'init') {
    t = new WebEyeTrack(/*maxPoints (batches)*/ 20, /*clickTTL s*/ 3600);
    await t.initialize();
    if (payload?.disableKalman) (t as any).kalmanFilter = { step: (z: number[]) => z }; // private field; step() calls kalmanFilter.step(z)
    postMessage({ type: 'ready' });
  } else if (type === 'frame') {                               // payload: { frame: ImageData, t: epochMs }
    const r = await t.step(payload.frame, payload.t);
    ring.push({ t: payload.t, r }); while (ring.length && payload.t - ring[0].t > 3000) ring.shift();
    const valid = r.facialLandmarks.length > 0 && r.gazeState === 'open';
    postMessage({ type: 'gaze', t: payload.t, nx: r.normPog[0], ny: r.normPog[1], valid,
                  distCm: r.faceOrigin3D[2], dur: r.durations });   // don't post eyePatch every frame
  } else if (type === 'calibrate') {                            // payload: { points: {nx,ny,t0,t1}[], stepsInner, innerLR }
    const sel = payload.points.map((p: any) => pickCentral(ring.filter(s => s.t >= p.t0 && s.t <= p.t1 && s.r.gazeState === 'open' && s.r.facialLandmarks.length)));
    // pickCentral = sample whose normPog is closest to the mean (what the official Python demo does)
    t.adapt(sel.map((s: any) => s.r.eyePatch), sel.map((s: any) => s.r.headVector), sel.map((s: any) => s.r.faceOrigin3D),
            payload.points.map((p: any) => [p.nx, p.ny]), payload.stepsInner ?? 10, payload.innerLR ?? 1e-4, 'calib');
    postMessage({ type: 'calibrated' });
  }
};
```
Notes on this code:
- Create the worker with `new Worker(new URL('./wet.worker.ts', import.meta.url), { type: 'module' })`.
- Timestamps:
  - **Inside the worker**, `performance.now()` counts from a different starting point than on the main thread.
  - Stamp frames on the main thread as `performance.timeOrigin + performance.now()` so both sides use the same clock.
  - The ring buffer depends on this. Make it big enough to cover one calibration point's collection window. Calibrating one point at a time, or holding `eyePatch` samples on the main thread, avoids the need for a long buffer.
- `pickCentral` is pseudocode and needs writing.

### 1.7 How calibration works in the library (from the source)
- **`adapt()` steps:**
  - Prune old points.
  - Stack the new batch with the stored ones.
  - **If there are more than 3 points in total**, fit a 2×3 **affine** transform from BlazeGaze predictions to the targets (`computeAffineMatrixML`).
  - Run `stepsInner` Adam steps (lr `innerLR`, β 0.85/0.9) on MSE through the MLP, with the CNN encoder frozen.
  - **This is not full MAML at runtime.** GitHub issue #6 raises exactly this point.
- **`maxPoints` counts calls to `adapt()`, not individual points.** Pruning keeps the last `maxPoints` batches. Passing all 9 targets in **one** `adapt()` call is cleanest.
- **Implicit click calibration in `0.0.2`:**
  - `WebEyeTrackProxy` adds an anonymous `window.addEventListener('click', …)` that **cannot be removed**.
  - Every click sends `{type:'click', payload:{x: clientX/innerWidth-0.5, y: clientY/innerHeight-0.5}}`.
  - The worker then calls `handleClick`: ignores clicks within 1 s or 0.05 of the previous one, pairs the click with `latestGazeResult` (not time-matched to the click), and runs `adapt(…, 1, 1e-5)`.
  - Only the last 5 batches are kept.
  - **There is no explicit calibration API on the proxy** (issue #6).
  - **In FewKey, any click on experimenter UI would silently retrain the tracker.** This is another reason to use your own worker.
- **Reference settings:**
  - **Official Python demo:** 4 points at (±0.4, ±0.4); each dot shown ~2.5 s; picks the sample closest to the mean prediction; needs at least 3 points; `steps_inner=10`, `inner_lr=1e-4`. Its config: `max_points 20`, `click_ttl 60`, `click_interval 1 s`, `click_dist 0.05`, Kalman `dt 0.1`, `process_noise 1e-4`, `measurement_noise 1e-2`.
  - **Paper:** k ≤ 9 points, inner α=1e-5, 5 inner steps.
  - **JS library:** Kalman `dt=1` per frame, process noise 1e-4, measurement noise 1e-2.
- **The library's Kalman filter overshoots.** I re-implemented the same filter offline and simulated a step change:
  - It reaches the target in 3 frames, **overshoots by about 16%**, and settles within 5% after ~15 frames (about 1 s at 14 Hz).
  - On a large gaze jump this can briefly land on a neighbouring key.
  - Recommendation: replace it with identity (as in §1.6) and filter on the main thread instead (§4).
- **Known issues:**
  - **#6:** `adapt` is not exposed on the proxy.
  - **#3:** slow first calibration.
  - **#7 comments:** about 18 textures and ~250 float arrays leak per click; the optimizer and concatenated tensors are never disposed. Harmless for a few calibrations per session, but do not run continuous click re-calibration.
  - **Small bug:** `calibData.ptType` starts as `['calib']`, so it is off by one.
  - **No `dispose()` in 0.0.2.** Call `worker.terminate()` yourself.
  - **`WebcamClient.startWebcam` swallows errors** (it only does `console.error`). Detect camera failure yourself.
  - The koyukan fork's proxy builds its worker with no arguments (`maxCalibPoints=4`). A larger calibration batch is **dropped silently**, yet it still reports `adaptComplete success:true`.
- **Reported accuracy and speed (paper):**
  - BlazeGaze: 670 KB, 0.16 M parameters, 0.15 GFLOPs; 0.88 ms per inference (model only) on an i7-11700F CPU; 2.4 ms on an iPhone 14.
  - Point-of-gaze error: GazeCapture 2.32 cm, MPIIFaceGaze 4.56 cm, EyeDiap 7.53 cm.
  - Eye of the Typer (laptop webcam, cross-dataset): **7.24 cm at start, 8.72 cm at end**. WebGazer on the same data: 7.79 → 11.62 cm.
  - **No figures in degrees.** My estimate: 7.24 cm at 60 cm viewing distance is about 6.9°.
  - **Design implication:** expected error is about the same as one key's width in the 8-key layout (~8.5 cm per key on a 34 cm screen, 4×2 grid). Make keys at least twice the expected error, and treat key size as the "target size" factor in your model.

### 1.8 Using the stock proxy with a shared camera stream (alternative)
The proxy only ever calls `webcamClient.startWebcam(cb)` after the worker reports ready (confirmed in source). So you can pass in an object that merely looks like a `WebcamClient`:
```ts
const src = { startWebcam: async (cb: (f: ImageData, t: number) => Promise<void>) => hub.subscribe((img, t) => cb(img, t)) } as unknown as WebcamClient;
const proxy = new WebEyeTrackProxy(src); proxy.onGazeResults = g => {/* filter invalid, convert to px */};
```
I did not run this end-to-end with a live camera. It keeps the click-listener problem and the fixed `maxPoints=5`.

---

## 2. WebGazer.js (fallback)

**Package and licence:**
- `webgazer@3.5.3` (2026-02-24) is the **final release**; "updates are no longer guaranteed."
- `main: dist/webgazer.js` (webpack bundle); `module: src/index.mjs`. No bundled `.d.ts`, so you need `declare module`.
- Deps: `@tensorflow/tfjs ^4.22.0`, `@tensorflow-models/face-landmarks-detection 1.0.6` (MediaPipe FaceMesh runtime; peer dep `@mediapipe/face_mesh ~0.4`), `localforage`, `regression`.
- **Licence: GPL-3.0-or-later.** The README adds an LGPLv3 option for companies valued under $1M.
  - Serving GPL JS to participants' browsers arguably counts as distribution.
  - Safest options: make the FewKey repo GPL-compatible and public, or load WebGazer as a separate unmodified script. This is not legal advice.

**Vite results (tested):**
| Setup | Result |
|---|---|
| `import webgazer from 'webgazer'`, production build | Build warns `IMPORT_IS_UNDEFINED: FaceMesh`. At runtime: **`(void 0) is not a constructor`** when the tracker starts. **Broken.** |
| `import * as m from 'webgazer/dist/webgazer.commonjs2.js'`, then use `m.default.webgazer` (the bundle sets `module.exports.webgazer`) | **Works** (`TFFaceMesh.init()` OK) |
| `public/webgazer.js` loaded with `<script>`, using global `window.webgazer` | **Works** |

**Required assets:**
- Copy `node_modules/webgazer/dist/mediapipe/face_mesh/*` (about 17 MB of wasm and data) to `public/mediapipe/face_mesh/`.
- The default `params.faceMeshSolutionPath` is `'./mediapipe/face_mesh'`, relative to the page URL. Set it to an absolute path such as `'/mediapipe/face_mesh'` if the app has routes.

**API (from `src/index.mjs`):**
- **Start:** `begin(onFail?) → Promise<webgazer>`. It calls `getUserMedia(params.camConstraints)` **itself** and adds its own video container and gaze-dot elements. It shows an `alert` if the page is not on https or localhost.
- **Gaze callback:** `setGazeListener((data, elapsedMs) => …)`, removed with `clearGazeListener()`.
  - `data` is `{x, y, eyeFeatures, all}` in **CSS pixels of the viewport** (same space as `clientX`/`clientY`), or `null` when there is no face.
  - Runs once per animation frame.
  - The 4-sample smoothing applies only to the on-screen dot; the callback gets the regression output, Kalman-filtered when `applyKalmanFilter(true)`, which is the default.
- **Control:** `pause()`, `resume()` (async), `end()` (removes its DOM but **does not** stop the camera), `stopVideo()`, `isReady()`.
- **Display:** `showVideo/showVideoPreview/showFaceOverlay/showFaceFeedbackBox/showPredictionPoints(bool)`, `setVideoViewerSize(w,h)`.
- **Regression:** `setRegression('ridge'|'weightedRidge'|'threadedRidge')`, `addRegression`. `setTracker('TFFacemesh')` is the only tracker.
- **Calibration data:**
  - `recordScreenPosition(x, y, 'click'|'move')` takes pixels and pairs them with the latest eye features. It is ignored while paused.
  - `addMouseEventListeners()` / **`removeMouseEventListeners()`**: listeners use capture phase on `document`, so `stopPropagation` cannot block them.
  - `clearData()` clears localforage and the regression.
  - **`saveDataAcrossSessions(bool)` defaults to true** and persists training data in IndexedDB between participants. **Set it to false.**
  - **Only the last 50 click samples are kept** (`DataWindow(50)` in `util_regression.mjs`). Keep a calibration to 9 points × 5 samples.
- **Accuracy:** about 4° (4.17° against a Tobii in the IJCAI'16 paper; 130–257 px depending on settings). It drifts over time: 7.79 → 11.62 cm on Eye of the Typer.

---

## 3. Other browser gaze trackers in 2025–2026
| Option | Status | Verdict |
|---|---|---|
| **HiFiGaze** (Kim, Mollyn, Arakawa, Harrison, CHI'26 Honourable Mention, arXiv 2603.19588) | Uses the screen's reflection in the eye from a 4K-class camera; reports 8–18% less error than an appearance-based baseline. **No public code**; GitHub shows only `taejun20/HiFiGaze-Private-Tmp`. | Not usable |
| `@realeye-io/webcam-eyetracker-light-open@1.1.0` (2026-06) | MediaPipe tasks-vision plus ridge regression. Vendor claims about 120 CSS px after a 17-point calibration. API: `new WebcamETLight({delegate:'GPU'})`, `initialize()`, `calibrate(CalibrationSample[] /*{image:ImageData,gazeX,gazeY} px*/)`, synchronous `predict(ImageData|HTMLVideoElement) → {x,y}|null`. **Licence: AGPL-3.0 or commercial**; the commercial option is free for academic projects with budget ≤ $1M. | A credible third option. It accepts frames directly, so it shares the camera stream easily. Untested. |
| `eyegestures@1.0.0` (NativeSensors/EyeGesturesLite, Jan 2025) | Custom licence | Not evaluated |
| `@koyukan/webeyetrack@1.0.4` | WebEyeTrack fork with dispose/adapt and leak fixes (§1) | Worth borrowing its tensor-disposal fixes |

---

## 4. Recommended `GazeSource` design

```ts
export interface GazeSample { t: number /*epoch ms at capture*/; x: number; y: number /*CSS px*/; valid: boolean;
  nx?: number; ny?: number; distCm?: number; latencyMs?: number; source: 'webeyetrack'|'webgazer'|'mouse' }
export interface CalibTarget { x: number; y: number }                    // CSS px
export interface CalibReport { meanErrPx: number; medianErrPx: number; errDeg?: number; perPoint: {target: CalibTarget; errPx: number; n: number}[] }
export interface GazeSource {
  readonly id: GazeSample['source'];
  init(cam: CameraHub): Promise<void>;          // load models, warm up (≥5 frames)
  start(): void; stop(): void; dispose(): Promise<void>;
  onSample(cb: (s: GazeSample) => void): () => void;
  beginTarget(tg: CalibTarget): void;           // calibration UI calls these, identical for both trackers
  endTarget(): void;
  finishCalibration(): Promise<void>;
}
```

**`CameraHub`: one camera stream shared by everything**
- Call `getUserMedia({video:{width:{ideal:640},height:{ideal:480},frameRate:{ideal:30},facingMode:'user'},audio:false})` **once**, at session start, and attach it to a hidden `<video muted playsInline>`.
- Pump frames with `video.requestVideoFrameCallback`; fall back to rAF.
- Copy frames with a reused canvas (`getContext('2d',{willReadFrequently:true})`) and `getImageData`, stamped with `performance.timeOrigin + performance.now()`.
- **Back-pressure:** send a frame to the WebEyeTrack worker only when the previous result has come back, and transfer `[img.data.buffer]`. Log the effective rate in Hz.
- **WebGazer:** it always calls `getUserMedia` itself. Temporarily patch it to `navigator.mediaDevices.getUserMedia = async () => stream.clone()` around `await webgazer.begin()`, then restore it. A cloned track can be stopped without killing the shared stream. UNVERIFIED with a live camera.
- **Head-pointing condition:** run the main-thread `FaceLandmarker` (VIDEO mode) on the same `<video>`. In the gaze condition, WebEyeTrack already returns `faceRt` and the landmarks, so head pose can be logged for free.

**Adapters**
- **`WebEyeTrackSource`:** use the §1.6 worker. Disable the library Kalman. Convert `nx,ny` to pixels with the viewport size. `valid = face && gazeState==='open'`.
- **`WebGazerSource`:** load it with a dynamic `<script src="/webgazer.js">` (or the commonjs2 import).
  - Before `begin()`: `params.faceMeshSolutionPath='/mediapipe/face_mesh'`, `saveDataAcrossSessions(false)`, `applyKalmanFilter(false)` (you smooth it yourself), `setRegression('ridge')`.
  - After `begin()`: **`removeMouseEventListeners()`**, all `show*(false)`, `clearData()`.
- **Fallback rule:** use WebGazer only if WebEyeTrack fails to start (worker or WebGL error, model fetch timeout of ~20 s, or no valid samples within 10 s) or fails validation twice. **Fix the tracker per participant and log it.** Do not switch trackers mid-study; that confounds the within-subjects comparison.

**Calibration flow (the same UI for both trackers)**
- **Setup:**
  - **Full screen before calibrating** (Fullscreen API), and never resize afterwards. The normalised coordinates depend on window size.
  - Check face presence and distance first, using `distCm` (aim for roughly 50–70 cm).
- **9 points**, 3×3 at 10% / 50% / 90% of width and height (±0.4 normalised, matching the paper's k ≤ 9 and the demo's ±0.4), in random order.
  - The dot shrinks from 40 px to 8 px.
  - **Dwell-based, no clicks:** discard the first 800 ms (eye still moving to the dot), then collect for 1000–1500 ms.
  - Repeat a point if fewer than 5 valid samples were collected.
- **Applying the samples:**
  - **WebEyeTrack:** pick the central sample per point (closest to the mean or median prediction), then make **one** `adapt()` call with all 9. Use `stepsInner=10`, `innerLR=1e-4` (Python demo) or `5`, `1e-5` (paper); make it a setting and log it.
  - **WebGazer:** call `recordScreenPosition(x,y,'click')` 5 times per point, at least 100 ms apart, during the collection window: 45 samples, under the 50 cap.
- **Validation:** 5 new points (centre and (±0.25, ±0.25)), 1 s each.
  - Report mean and median error in px, cm (screen px/cm from a credit-card-on-screen check, ISO ID-1 width 85.60 mm) and degrees (`atan(errCm/distCm)`).
  - Accept if mean error is below about 1/3 of the smallest key's width; otherwise recalibrate, at most twice.
- **Before each block**, run a 1 s drift check at the centre. If the offset exceeds the threshold, recalibrate (or apply a translation-only correction, logged).

**Smoothing and dwell (main thread, the same for every source including mouse)**
- Apply a **One Euro filter** on pixel coordinates, separately for x and y (Casiez et al., CHI 2012).
  - Starting values: `minCutoff ≈ 0.5–1.0 Hz`, `beta ≈ 0.005–0.02` (in px/s units), `dCutoff 1 Hz`. Tune in a pilot (UNVERIFIED values).
- **Invalid samples** (blink or no face): hold the last filtered point and **pause** dwell progress. Reset dwell only if the gap is longer than about 300 ms.
- **Dwell logic:**
  - Key hit-test with hysteresis: a key is entered on its own bounds and left only when gaze goes beyond the bounds plus a margin (~10% of key size).
  - Dwell progress accumulates on sample timestamps, not frame counts, because the rate varies.
  - Log the raw (unfiltered) samples too, for offline analysis of dwell errors.
- At about 14 Hz, an 800 ms dwell gets around 11 samples, which is enough. If the measured rate drops below about 10 Hz on the RTX laptop, set Windows Graphics settings to "High performance" for Chrome (UNVERIFIED).

---

## Files and sources

**Scratch files**, all under `<research scratchpad, not included in the repo>/`:
- **WebEyeTrack:**
  - `webeyetrack/package/` – npm 0.0.2 contents (README, `.d.ts`, bundle).
  - `webeyetrack/repo/` – main-branch source, examples, Python demo.
  - `webeyetrack/repo/web/` – BlazeGaze weights, ready to copy into `public/web/`.
  - `webeyetrack/koyukan/package/` – fork tarball.
  - `webeyetrack/krepo/` – fork calibration hook and helpers.
- **Other trackers:** `webgazer/package/` and `othergaze/re/package/` (RealEye).
- **Test project:** `vitetest/`, the tested Vite 8 project.
  - Key files: `src/own.worker.ts`, `src/importScriptsShim.ts`, `src/own.ts`, `src/wet.ts`, `src/koy.ts`, `src/wgcjs.ts`, `wgscript.html`, `kf_sim.mjs`.

**Sources:**
- WebEyeTrack: [paper](https://arxiv.org/abs/2508.19544), [repo](https://github.com/RedForestAI/WebEyeTrack), [issue #6](https://github.com/RedForestAI/WebEyeTrack/issues/6), [issue #7](https://github.com/RedForestAI/WebEyeTrack/pull/7), [koyukan fork](https://github.com/koyukan/WebEyeTrack)
- WebGazer: [repo](https://github.com/brownhci/WebGazer), [IJCAI'16 paper](https://jeffhuang.com/papers/WebGazer_IJCAI16.pdf)
- HiFiGaze: [arXiv](https://arxiv.org/abs/2603.19588), [FIG Lab page](https://www.figlab.com/research/2026/hifigaze), [KAIST award notice](https://hcil.kaist.ac.kr/2026/04/06/hifigaze-received-honorable-mention-award-at-chi-2026/)
- [RealEye light-open](https://github.com/RealEye-io/webcam-eyetracker-light-open)