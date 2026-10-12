# Head-pointing input channel for FewKey: MediaPipe FaceLandmarker in the browser

## 0. Summary of recommendations

- **Package.** Pin `@mediapipe/tasks-vision@1.0.1` (latest is 1.0.1, published 2026-07-31; nightly is `1.1.0-rc.20261005`). Serve the WASM from the same version, either self-hosted or from a jsdelivr URL pinned to `@1.0.1`. Never use `@latest`, because the JS bundle and the WASM must match.
- **Pose source.** Use `outputFacialTransformationMatrixes: true` and take yaw and pitch from the face's forward vector, which is column 2 of the matrix. `data` is **column-major**, translation is in **cm**, and the camera frame is right-handed with +Y up and the camera looking down −Z. All of this was checked against MediaPipe's own test data (§3).
- **Mapping.** Use **absolute (position-control) mapping**: angle → screen position. Calibrate a neutral pose, optionally calibrate range per axis, and re-zero at the start of each phrase. Do not use a joystick/velocity mapping for 3–8 large keys (evidence in §6).
- **Gain defaults.** About 32° of yaw across the screen width and about 18–20° of pitch across the height. That is roughly natural "nose-ray" pointing for a 15.6" screen at 60 cm. Make it adjustable.
- **Smoothing.** Apply a 1€ filter to the angles in degrees. Start at `minCutoff = 0.5 Hz`, `beta = 0.1 per (°/s)`, `dCutoff = 1 Hz`, then tune with the paper's two-step procedure (§7).
- **Frame loop.** Use `requestVideoFrameCallback` with strictly increasing millisecond timestamps. Try the GPU delegate first and fall back to CPU. Mirror only the *display* (CSS); give MediaPipe the raw frames.
- **Two items to raise with the team:**
  1. The bundle sends usage metrics to Google (§8.7). The README says you must get users' informed consent, so this affects the IRB.
  2. `webeyetrack@0.0.2` bundles its own MediaPipe copy and loads WASM from `tasks-vision@0.10.3`. Its JS and WASM versions may not match (§8.8).

---

## 1. Package facts (VERIFIED via `npm view` / `npm pack` into `scratchpad/mediapipe`)

| Item | Value |
|---|---|
| Package | `@mediapipe/tasks-vision` **1.0.1** (`latest`). Earlier stable releases: 0.10.32–0.10.35 (Jan–Apr 2026), 1.0.0 (2026-07-28) |
| Entry points | `import` → `./vision_bundle.mjs`; `require` → `./vision_bundle.cjs`; types → `./vision.d.ts` |
| WASM files (`wasm/`) | `vision_wasm_internal.{js,wasm}` (wasm 11.76 MB), `vision_wasm_nosimd_internal.*` (10.96 MB), `vision_wasm_module_internal.*` (ES-module loader, new in 1.x) |
| Model | `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task`. HEAD returns 200, 3,758,596 bytes, `Access-Control-Allow-Origin: *`, `max-age=3600`. The `/latest/` path serves the same file. |
| CDN (pinned) | `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm`. HEAD on `vision_wasm_internal.js` and `.wasm` returns 200, `application/wasm`, CORS `*`, immutable |
| Model internals (docs) | BlazeFace short-range detector at 192×192, FaceMesh-V2 at **256×256** (478 landmarks), blendshape head, float16 |

**How the fileset resolves paths** (VERIFIED from the minified bundle):

```js
// oh(task, basePath, useModule):
wasmLoaderPath = `${basePath}/vision_wasm${useModule?"_module":""}${simd?"":"_nosimd"}_internal.js`
wasmBinaryPath = `${basePath}/vision_wasm..._internal.wasm`
```

- SIMD is detected with `WebAssembly.instantiate` on a probe. With `useModule = true`, SIMD is assumed.
- On the main thread, the loader is injected as a classic `<script crossOrigin="anonymous">` appended to `document.body`. In workers it uses `importScripts`. If `importScripts` throws `TypeError` (module workers), it falls back to `import()`.
- So the loader cannot be bundled by Vite. It has to be a static file reachable at `basePath`.

## 2. API reference (VERIFIED, quoted from `vision.d.ts` 1.0.1)

```ts
// FilesetResolver
static forVisionTasks(basePath?: string, useModule?: boolean): Promise<WasmFileset>;
static isSimdSupported(useModule?: boolean): Promise<boolean>;
interface WasmFileset { wasmLoaderPath: string; wasmBinaryPath: string; assetLoaderPath?: string; assetBinaryPath?: string; }

// FaceLandmarker extends VisionTaskRunner
static createFromOptions(wasmFileset: WasmFileset, faceLandmarkerOptions: FaceLandmarkerOptions): Promise<FaceLandmarker>;
static createFromModelPath(wasmFileset: WasmFileset, modelAssetPath: string): Promise<FaceLandmarker>;
static createFromModelBuffer(wasmFileset: WasmFileset, modelAssetBuffer: Uint8Array | ReadableStreamDefaultReader): Promise<FaceLandmarker>;
setOptions(options: FaceLandmarkerOptions): Promise<void>;
detect(image: ImageSource, imageProcessingOptions?: ImageProcessingOptions): FaceLandmarkerResult;
detectForVideo(videoFrame: ImageSource, timestamp: number /* ms */, imageProcessingOptions?: ImageProcessingOptions): FaceLandmarkerResult; // synchronous
close(): void;
// static Connection[] sets: FACE_LANDMARKS_LIPS, _LEFT_EYE, _LEFT_EYEBROW, _LEFT_IRIS, _RIGHT_EYE, _RIGHT_EYEBROW,
//   _RIGHT_IRIS, _FACE_OVAL, _CONTOURS, _TESSELATION
type ImageSource = TexImageSource;      // HTMLVideoElement, VideoFrame, ImageBitmap, canvas, ImageData...
type RunningMode = "IMAGE" | "VIDEO";   // the web API has no LIVE_STREAM

interface BaseOptions { modelAssetPath?: string; modelAssetBuffer?: Uint8Array | ReadableStreamDefaultReader; delegate?: "CPU" | "GPU"; }
interface VisionTaskOptions extends TaskRunnerOptions { canvas?: HTMLCanvasElement | OffscreenCanvas; runningMode?: RunningMode; }
interface FaceLandmarkerOptions extends VisionTaskOptions {
  numFaces?: number;                        // default 1
  minFaceDetectionConfidence?: number;      // default 0.5
  minFacePresenceConfidence?: number;       // default 0.5
  minTrackingConfidence?: number;           // default 0.5
  outputFaceBlendshapes?: boolean;          // default false
  outputFacialTransformationMatrixes?: boolean; // default false
}
interface FaceLandmarkerResult {
  faceLandmarks: NormalizedLandmark[][];    // [face][478]
  faceBlendshapes: Classifications[];       // [face] -> categories[52]
  facialTransformationMatrixes: Matrix[];   // [face]
}
interface Matrix { rows: number; columns: number; data: number[]; }  // "flattened one-dimensional array"
interface NormalizedLandmark { x: number; y: number; z: number; visibility: number; }
interface ImageProcessingOptions { regionOfInterest?: RectF; rotationDegrees?: number /* multiple of 90 */ }
```

Notes on the API:
- The official docs snippet calls `detectForVideo(video)` with no timestamp. That is wrong for 1.0.1: the `.d.ts` requires the timestamp.
- With no face in the frame, all three result arrays are empty. The bundle re-creates the arrays on every call.

## 3. Matrix layout, units and axis conventions (VERIFIED)

**Layout.** From the source chain:
- `geometry_pipeline.cc` calls `MatrixDataProtoFromMatrix(pose_transform_mat, …)`.
- `matrix.cc` copies Eigen `matrix.data()` and calls `clear_layout()`.
- `matrix_data.proto` defines `layout` with default `COLUMN_MAJOR`.
- The JS bundle copies `packed_data` (field 3) as-is and ignores `layout`.

So `data` is **column-major**: element (row r, col c) is `data[c*4 + r]`, and translation is `data[12], data[13], data[14]`. This also means `new THREE.Matrix4().fromArray(data)` is correct.

**Empirical check** against `mediapipe/tasks/testdata/vision/portrait_expected_face_geometry.pbtxt`:

```
packed_data = [0.99953,0.01716,-0.03716,0, -0.01295,0.99377,0.11071,0, 0.03882,-0.11013,0.99316,0, -0.369,22.758,-65.766,1]
```

Zeros sit at 3, 7 and 11, a 1 at 15, and the translation is (−0.37, 22.76, −65.77) cm. The face is 66 cm in front of the camera along −Z, and it sits above the image centre, so +Y is up.

**Contents and units:**
- `face_geometry.proto`: the matrix contains only uniform scale, rotation and translation, and the last row is guaranteed to be `[0 0 0 1]`.
- The matrix maps the static canonical face model to the runtime face, and tries to reflect head pose only, not expression.
- Units are **centimetres**, from the canonical face model. In the test data the eye outer-corner distance is 9.08 cm.

**Camera (metric) frame:**
- Right-handed, with the virtual perspective camera at the origin looking along **−Z**.
- **+X = right side of the raw (unmirrored) image**, +Y = up.
- Default environment from `face_geometry_from_landmarks_graph.cc`: origin `TOP_LEFT_CORNER`, `vertical_fov_degrees = 63`, `near = 1`, `far = 10000`.
- Because of that 63° assumption, translation and depth are only approximate when the real webcam FOV differs. Rotation is much less affected.

**Face frame** (mesh vertices in the test data):
- +X = the subject's **own left** (landmark 263 at x = +4.62 cm, which appears image-right in the raw frame).
- +Y = up (forehead landmark 10 at +7.59, chin landmark 152 at −9.91).
- +Z = out of the face (nose tip landmark 1 at z = +8.13).

**Landmarks.** x and y are normalized to [0, 1] by image width and height. z is relative depth with the head centre as origin; smaller means closer, and it is on "roughly the same scale as x".

## 4. Extracting yaw, pitch and roll (VERIFIED numerically with `scratchpad/mptest/headmath.ts`)

Convention: `M = [sR | t]`, `R = Ry(yaw)·Rx(pitchDown)·Rz(roll)`.

With that convention, `R[1][2] = −sin(pitchDown)`, `R[0][2] = sin(yaw)cos(pitch)`, `R[2][2] = cos(yaw)cos(pitch)` and `R[1][0]/R[1][1] = tan(roll)`.

For pointing, use the forward vector `f = R·(0,0,1)` = column 2. This needs no Euler decomposition, and roll does not leak into it. Project GameFace's `use_transformation_matrix` mode does the same: `R @ [0,0,1]` after an SVD orthonormalization.

```ts
export interface HeadPose { yawDeg: number; pitchUpDeg: number; rollDeg: number; scale: number; t: [number, number, number]; }
/** m = result.facialTransformationMatrixes[0].data (COLUMN-MAJOR, cm) */
export function poseFromMatrix(m: ArrayLike<number>): HeadPose {
  const at = (r: number, c: number) => m[c * 4 + r];
  const s = Math.hypot(at(0, 0), at(1, 0), at(2, 0));               // uniform scale (~1)
  const fx = at(0, 2) / s, fy = at(1, 2) / s, fz = at(2, 2) / s;     // forward (nose) direction
  const D = 180 / Math.PI;
  return {
    yawDeg: Math.atan2(fx, fz) * D,                       // + = nose toward camera +X = subject's OWN LEFT
    pitchUpDeg: Math.asin(Math.min(1, Math.max(-1, fy))) * D, // + = nose up
    rollDeg: Math.atan2(at(1, 0) / s, at(1, 1) / s) * D,
    scale: s, t: [at(0, 3), at(1, 3), at(2, 3)],
  };
}
```

Checks run:
- The portrait test data gives yaw +2.24°, pitchUp −6.32°, roll +0.99°, scale 1.0004.
- Synthetic round trips such as (yaw −15, pitchDown −8, roll 5) → (−15.000, +8.000, 5.000) are exact.

**Signs when mapping to the screen.** The user faces the screen, and the user's own left is the screen's left. Turning the head left gives yaw > 0, which should move the cursor left. Pitch up should move the cursor up.

```
x_px = cx − gx·(yaw − yaw0)        y_px = cy − gy·(pitchUp − pitch0)
```

This holds only if MediaPipe receives **unmirrored** frames. If you feed a mirrored canvas, the X sign flips. A calibration step that fits the sign (§6.3) protects against mistakes either way.

**Optional "true nose ray" mapping.** Intersect the head ray with the camera plane z = 0:

```
λ = −t_z/f_z,   P = t + λ·f   (cm, camera frame)
```

Then map P to the screen using the camera-to-screen offset. This combines head translation and rotation. Its scale depends on the 63° FOV assumption, so it still needs calibration. Treat it as an alternative for engineers to try, not the recommended default.

## 5. Landmark-based alternative and robustness comparison

The 2D ratio method:
- `IOD = |P263 − P33|` in pixels.
- `yawProxy = (x1 − (x33 + x263)/2)·W / IOD`
- `pitchProxy = (y1 − (y33 + y263)/2)·H / IOD − baseline`
- Landmark indices: 1 = nose tip (4 is also on the nose), 33/263 = eye outer corners, 133/362 = inner corners, 168 = between the eyes, 8 = just above it (GameFace's tracking point), 10 = forehead, 152 = chin.

GameFace (Windows default `tracking_vert_idxs: [8]`) and Camera Mouse use the raw position of one landmark instead.

| Criterion | Matrix (forward vector) | Single-landmark position (GameFace, Camera Mouse) | Nose / IOD ratio |
|---|---|---|---|
| Responds to | rotation only | rotation **and** translation (leaning) | mostly rotation |
| Changes with camera distance | no | yes (gain changes with distance) | no (normalized) |
| Expression and speech | designed to separate pose from expression (proto comment); uses all 468 points via weighted Procrustes | mouth or brow movement shifts nearby points | small sensitivity to nose and eye-corner motion |
| Linearity | angles in degrees, linear | ≈ linear in pixels | ≈ sin(yaw), nonlinear beyond ±20° |
| Perspective | handled (metric unprojection) | not handled | partially |
| Cost | needs `outputFacialTransformationMatrixes` (extra cost UNVERIFIED but expected small) | free | free |
| Pitfalls | 63° vertical FOV assumed; degrades at extreme poses | posture drift moves the cursor | per-person baseline needed for pitch |

**Recommendation.** Use the matrix as the primary signal. Keep the ratio method as a fallback or diagnostic, and log both. Single-landmark position suits users who cannot rotate their neck well but can lean; that is not the FewKey study population.

## 6. Pointer-mapping practice

### 6.1 What open-source tools do (VERIFIED from source)

**Project GameFace** (google/project-gameface, Windows):
- Mapping is **relative**: velocity = Δ(smoothed landmark 8 position in a 640×480 frame) × a per-direction speed (`spd_up/down/left/right`, default 40, slider 0–100).
- Smoothing is a Hamming-window FIR filter (`pointer_smooth: 6`).
- Optional `SigmoidAccel(shift_x=5, slope=0.3, multiply=1.2)`: `gain = 1.2/(1+e^(−0.3(|v|−5)))`.
- The frame is mirrored with `cv2.flip(frame, 1)` *before* detection.
- A 100-frame warm-up delay applies; `tick_interval_ms` is 16.

**GameFace Android:**
- Landmark 8 (`FOREHEAD_INDEX = 8`), GPU delegate, input **downscaled to 213×160**.
- Exponential smoothing: `step = (smooth·prev + vel/gapFrames)/(smooth+1)`.
- Speed multiplier 175 × slider (default 3).

**Enable Viacam** (cmauri/eviacam):
- Relative mapping with defaults `XSpeed = YSpeed = 10`, `Acceleration = 2`, `Smoothness = 2`, `EasyStop = 1`.
- Acceleration is a table indexed by per-frame displacement: level 2 means ×1 below 7, ×2 above (`SetRelAcceleration2(7, 2.0f)`).
- Smoothing is an EMA on deltas; "EasyStop" is a per-frame dead zone (`m_minDeltaThreshold`).
- Dwell defaults: **1.0 s** (`SetDwellTime(10)` in deciseconds, max 5 s) and tolerance area 3 (max 8; the unit is UNVERIFIED).

**Camera Mouse** (Gips, Betke & Fleming, RESNA 2000 PDF):
- Tracking: template correlation on a 15×15 patch at 30 fps.
- Mapping is **absolute**: coordinates are "fit to the current screen resolution", with adjustable horizontal and vertical "gain".
- Dwell click when the pointer stays within "typically, a 30 pixel radius for, typically, 0.5 second".
- Spelling took about 2 s per character (1.5 s to move plus 0.5 s dwell), which is roughly 6 wpm.

### 6.2 Evidence from the literature

| Source | Finding |
|---|---|
| Javanovic & MacKenzie, ICCHP 2010 (MarkerMouse, webcam) | **Position control 1.61 bps vs velocity control 1.07 bps (34% lower)**; mouse 4.42 bps. Velocity mode: constant 150 px/s, 200 px activation threshold, 8 directions. Smoothing: 10-sample sliding average. |
| Gizatdinova, Špakov & Surakka, AVI 2012 | Webcam 320×240 at 25 fps. Head pointing **4.42 wpm, 3.8% error** vs gaze 10.98 wpm, 8%. Keys 75/95/115 px on a 17" 1280×1024 screen at about 50 cm; spacebar used for selection. Camera-mouse accuracy about 5–10 px with a 5-sample moving average. Cites prior work: dwell under 0.5 s is perceived as too short; Betke ~6 wpm at 0.5 s dwell; Hansen ~5.5 wpm marker-based head pointing with dwell and prediction. |
| Hansen et al., ETRA 2004 | Gaze typing about as fast as head typing, both slower than the mouse; gaze has more errors (abstract via search). |
| Majaranta et al., UAIS 2006 | Eye typing with a 900 ms dwell: grand mean 6.97 wpm. Dwell bound: maximum wpm = (60/t_d)/5. |
| Lin, Radwin & Vanderheiden, Ergonomics 1992 | Optimal head-pointer gain 0.3–0.6 vs mouse 1–2 (abstract via search; gain definition UNVERIFIED). |
| Schaab, Radwin et al., 1996 | Angle/angle gain is sensitive to viewing distance; **displacement/angle gain is recommended, with minimum movement time at 0.5–0.67 cm/°** (abstract via search). |
| Ergonomics 68(9), 2025 (MediaPipe laptop camera) | Head cursor 0.53 bps vs hand 0.59 bps (search summary; UNVERIFIED). |
| HeadShift (Lancaster, HMD) | Dynamic control-display gain for head pointing (UNVERIFIED details; HMD, not webcam). |

### 6.3 Recommended design for FewKey

1. **Absolute mapping** from angles, as in §4.
   - Default gains for a 15.6" 16:9 screen (34.5 × 19.4 cm) at about 60 cm: `gx = W_px/32°`, `gy = H_px/19°`. That is about 1.08 cm/°, roughly 1:1 nose-ray pointing.
   - Higher than Schaab's small-target optimum, which is acceptable because the keys are large.
   - Expose a gain slider. Clamp the cursor to the screen.
2. **Neutral calibration.** The participant looks at a centre target. Take the **median** yaw and pitch over 1 s as `yaw0`/`pitch0`.
3. **Range calibration.** Use 5 or 9 points at 10%/50%/90% of each axis. Fit `x = a + b·yaw (+ c·pitch)` and the same for y by least squares. This fixes sign, gain, cross-axis coupling and camera offset. A simpler variant is asymmetric per-direction gains, as GameFace does.
4. **Drift handling.** Re-zero `yaw0`/`pitch0` when the participant dwells on a central "start phrase" target, because posture drifts over a session. Never auto-recentre during a phrase.
5. **No centre dead zone** in absolute mode, because it creates a flat, unreachable band. Instead use:
   - the 1€ filter;
   - **hysteresis at key boundaries** (stay on the current key until the cursor is more than about 2–3% of screen width past the edge);
   - a dwell grace period (keep the dwell running if the cursor leaves the key for less than about 150 ms).
   - Dead zones and acceleration only matter for an optional relative/joystick mode: about ±2–3° neutral band, eViacam-style or sigmoid acceleration.
6. **Dwell time.**
   - Typical head-pointer values: 0.5 s (Camera Mouse) to 1.0 s (eViacam default). Under 0.5 s feels too short to users.
   - Suggest 600 ms for head and mouse. Use a shared fixed value across modalities, or a per-modality value recorded as a covariate. This is a team decision that affects the entry-rate model.
   - Add a refractory period (about 300–500 ms) or require leaving the key before re-selecting it. Repeated same-key presses are common on ambiguous keyboards.
   - Theoretical ceiling: about 0.6 s dwell + 0.6 s movement = 1.2 s per key, which is about 10 wpm at KSPC ≈ 1.
7. **Face lost** (empty result for more than 200 ms): freeze the cursor, pause the dwell, show a banner, and `reset()` the filter when the face is found again.
8. **Look to Speak** (UNVERIFIED this session) uses eye gestures to pick between halves of a list, not head pointing. It is related only as an example of a coarse, low-option selection design.

## 7. The 1€ filter (VERIFIED against the CHI'12 PDF Appendix A and casiez/OneEuroFilter `typescript/src/OneEuroFilter.ts`; npm `1eurofilter@1.3.0`)

**Equations:**

```
α = 1/(1 + τ/Te),   τ = 1/(2π·fc)
X̂ᵢ = α·Xᵢ + (1−α)·X̂ᵢ₋₁
fc = fcmin + β·|Ẋ̂ᵢ|
```

**Derivative:** `dx = (x − xfilt.hatxprev())·rate`, where `hatxprev` is the previous **filtered** value. It is low-pass filtered with `dcutoff = 1 Hz`, which the paper fixes. The official TS implementation also uses `lastFilteredValue()`.

**Tuning (from the paper):** "First β is set to 0 and fcmin to a reasonable middle-ground value such as 1 Hz". Hold the head still and lower `fcmin` until jitter is gone. Then move quickly and raise β to cut lag. The paper's cursor example, in pixels at 60 Hz, ended at fcmin = 1 Hz and β = 0.007.

```ts
class LowPass { private s = 0; private init = false;
  filter(x: number, a: number) { this.s = this.init ? a * x + (1 - a) * this.s : x; this.init = true; return this.s; }
  last() { return this.s; } has() { return this.init; } reset() { this.init = false; } }

export class OneEuro {            // no TS parameter properties: Node strip-types / erasableSyntaxOnly reject them
  private x = new LowPass(); private dx = new LowPass(); private tPrev: number | undefined;
  minCutoff: number; beta: number; dCutoff: number; private freq: number;
  constructor(minCutoff = 1.0, beta = 0.0, dCutoff = 1.0, freq = 30) {
    this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff; this.freq = freq; }
  private static alpha(fc: number, rate: number) { const tau = 1 / (2 * Math.PI * fc); return 1 / (1 + tau * rate); }
  reset() { this.x.reset(); this.dx.reset(); this.tPrev = undefined; }
  filter(v: number, tSec: number): number {            // tSec in SECONDS, monotonic
    if (this.tPrev !== undefined && tSec > this.tPrev) this.freq = 1 / (tSec - this.tPrev);
    this.tPrev = tSec;
    const d = this.x.has() ? (v - this.x.last()) * this.freq : 0;
    const ed = this.dx.filter(d, OneEuro.alpha(this.dCutoff, this.freq));
    return this.x.filter(v, OneEuro.alpha(this.minCutoff + this.beta * Math.abs(ed), this.freq));
  }
}
```

**Parameters at about 30 fps, filtering angles in degrees.** I simulated 30 fps with an *assumed* 0.3° white noise (the noise level is UNVERIFIED):

| minCutoff / β | Static RMS (raw 0.30°) | Lag on a 20°/s ramp |
|---|---|---|
| 1.0 / 0 | 0.093° | 159 ms |
| 0.5 / 0.05 | 0.078° | 47 ms |
| **0.5 / 0.1** | **0.092°** | **39 ms** |
| 0.3 / 0.1 | 0.085° | 36 ms |
| 1.0 / 0.2 | 0.117° | 21 ms |

**Start at `OneEuro(0.5, 0.1, 1.0)` per axis**, applied to yaw and pitch separately. Do not filter raw matrix elements.

β depends on units: `β_px = β_deg / (px per deg)` and `β_norm = β_deg × (deg per screen width)`. Filtering in degrees keeps β independent of screen size and gain. MediaPipe's own pose landmark smoothing uses `min_cutoff 0.05, beta 80, derivate_cutoff 1.0` in object-scale-normalized units (VERIFIED in `pose_landmark_filtering.pbtxt`), which shows how much β varies with units.

## 8. Practical issues

### 8.1 Hosting the WASM with Vite (Vite 8.3.2 current)

- **Option A (recommended for lab and offline use).**
  - Copy `node_modules/@mediapipe/tasks-vision/wasm/*` to `public/mediapipe/wasm/`, for example with a `predev`/`prebuild` node script.
  - Put `face_landmarker.task` in `public/models/`.
  - Call `FilesetResolver.forVisionTasks(\`${import.meta.env.BASE_URL}mediapipe/wasm\`)`.
- **Option B.** `vite-plugin-static-copy@4.1.1` (peer `vite ^6 || ^7 || ^8`). In v4, the source directory structure is always preserved unless you strip it:

  ```js
  viteStaticCopy({ targets: [{ src: 'node_modules/@mediapipe/tasks-vision/wasm/*', dest: 'mediapipe/wasm', rename: { stripBase: true } }] })
  ```

  On Windows, pass globs through `normalizePath`. The plugin serves the files in dev without copying them.
- **Option C.** CDN pinned to the installed version: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm`. Keep it in sync with `package.json`. The README's unpinned URL is what causes version mismatches.
- **Symptom of a wrong `basePath`:** the Vite SPA fallback returns `index.html`, so the loader fails with a `<` syntax error or "ModuleFactory not set."
- **Web Worker variant:** call `forVisionTasks(base, true)` so the ES-module loader is fetched with `import()`, and pass `ImageBitmap` or `VideoFrame` objects. This path is UNVERIFIED under Vite dev; start on the main thread.

### 8.2 GPU delegate and fallback

The GPU path uses a WebGL2 or WebGL context: the bundle calls `getContext("webgl2") || getContext("webgl")` (VERIFIED). If no `canvas` is given, the bundle creates an `OffscreenCanvas(1,1)` itself; Safari before 17 gets a DOM canvas instead. Never pass a canvas that already has a 2D context.

```ts
const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
const opts = (delegate: 'GPU' | 'CPU') => ({ baseOptions: { modelAssetPath: MODEL_URL, delegate },
  runningMode: 'VIDEO' as const, numFaces: 1, outputFacialTransformationMatrixes: true, outputFaceBlendshapes: false });
let lm: FaceLandmarker;
try { lm = await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
catch (e) { console.warn('GPU failed → CPU', e); lm = await FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
// Also wrap the FIRST detectForVideo in try/catch: on failure, lm.close() and recreate with 'CPU'. Log the delegate used.
```

- CPU path: frames that are not `ImageData` are drawn to a 2D `OffscreenCanvas` and read back with `getImageData` on every frame (VERIFIED). Prefer 640×480 on CPU.
- Hybrid-graphics laptops (UNVERIFIED that Chrome picks the iGPU by default): force "High performance" for Chrome in Windows Settings → Display → Graphics, and confirm in `chrome://gpu`.

### 8.3 Frame loop

`requestVideoFrameCallback` is Baseline 2024 (Chrome, Edge, Firefox, Safari). It fires at the lower of the camera rate and the display rate, so slow inference drops frames instead of building a backlog. `VideoFrameCallbackMetadata` is typed in TS lib.dom (VERIFIED in 5.9.3: `captureTime?`, `expectedDisplayTime`, `mediaTime`, `presentationTime`, `presentedFrames`, `processingDuration?`, …).

```ts
let lastTs = -1, stop = false;
const step: VideoFrameRequestCallback = (now, meta) => {
  if (stop) return;
  const ts = Math.max(lastTs + 1, Math.round(now)); lastTs = ts;   // MUST strictly increase (ms)
  const r = lm.detectForVideo(video, ts);                          // sync; blocks main thread for inference
  const m = r.facialTransformationMatrixes[0]?.data;
  onSample(m ? poseFromMatrix(m) : null, ts / 1000, meta.presentedFrames);
  video.requestVideoFrameCallback(step);
};
video.requestVideoFrameCallback(step);   // fallback: rAF loop checking video.currentTime !== last
```

- A repeated timestamp triggers MediaPipe's "Packet timestamp mismatch on a calculator receiving from stream" error (string VERIFIED in the WASM).
- Update the cursor through refs and direct `style.transform`, not React state at 30–60 Hz.
- React StrictMode runs effects twice in development. Use a module-level singleton promise for the landmarker and stream, and call `close()` and `track.stop()` in cleanup.
- Both rVFC and rAF pause in background tabs.

### 8.4 Camera settings

```ts
navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } })
```

- Check `track.getSettings()` and log the actual resolution and fps.
- The landmark model works on a 256×256 face crop. At 640×480 and 60 cm with a ~70° HFOV webcam, the face is only about 110 px wide; at 720p it is about 230 px (geometric estimate). So 720p with GPU likely reduces jitter (UNVERIFIED; check in the pilot). Use 640×480 on the CPU fallback.
- Light the face from the front. In dim light auto-exposure drops laptop webcams to about 15 fps (common, UNVERIFIED for this camera).
- **Turn off Windows Studio Effects / NVIDIA Broadcast "auto framing" and "eye contact".** Auto framing pans and zooms the image and will corrupt head pose. Eye-contact correction warps the eyes for the gaze channel. Recommendation, UNVERIFIED for this specific laptop.

### 8.5 Mirroring

- Give MediaPipe the **raw** `<video>`. Mirror only the preview with `transform: scaleX(-1)`, and mirror any landmark-overlay canvas the same way with CSS.
- Do not `drawImage` a flipped frame into the detector: that flips the meaning of +X (GameFace does flip, which is why its signs differ from §4).

### 8.6 Performance

- `detectForVideo` is synchronous. Measure its duration with `performance.now()` around the call. Expect a few ms to the low tens of ms per frame on laptop GPU or CPU (UNVERIFIED).
- Disable blendshapes unless you use them (`outputFaceBlendshapes: false`).
- In VIDEO mode the detector is skipped while tracking succeeds, and `minTrackingConfidence` controls when it re-runs.
- Only one tracker runs per experimental condition, so the head and gaze channels do not compete.

### 8.7 Telemetry and privacy (VERIFIED from bundle code, 1.0.1)

- Every `createFromOptions` builds a metrics logger that sends a protobuf POST every 60 s to `https://odml.pa.googleapis.com/v1/log`, with an API key from the WASM. It includes task name, running mode, counts and latencies, not images.
- The README's privacy notice says metrics go to Google and the developer is "responsible for obtaining informed consent".
- **Mention this in the IRB consent form, or block it** with a CSP `connect-src` allow-list. The allow-list must include `'self'`, the Vite HMR websocket, the FastAPI origin, and the CDN/model hosts if used. The logger's error handler stops sending after a failure, but that blocking it causes no side effects is UNVERIFIED; check the DevTools Network tab.

### 8.8 Conflict with the gaze channel (VERIFIED from `npm pack webeyetrack@0.0.2`)

- `webeyetrack@0.0.2` depends on `@mediapipe/tasks-vision ^0.10.18` and bundles it into `dist/index.js`.
- It calls `forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm")`, uses the same face_landmarker.task model, `delegate: "GPU"`, `runningMode: "IMAGE"` and `outputFacialTransformationMatrixes: true`.
- The bundled JS may be about 0.10.2x while the WASM is 0.10.3, so they may not match (UNVERIFIED that it breaks).
- Its CDN dependency also means the gaze channel needs internet access. Keep our 1.0.1 WASM in its own directory, and flag this to the gaze workstream.

## 9. Pilot measurements to run (missing numbers)

- **Static jitter:** 10 s with the head still at centre and at ±15° yaw. Report the SD of yaw and pitch in degrees, before and after the filter. Run it at 640×480 and 1280×720, GPU and CPU.
- **Latency:** inference ms per frame, rVFC rate (via `presentedFrames` gaps), and end-to-end latency from a motion step (high-speed phone video of head and screen).
- **Accuracy:** 9-point check after calibration, as the RMS error in px and in degrees.
- **Tuning:** set the 1€ parameters by the two-step procedure with 2–3 pilot participants, then **freeze them for the study** and report them.

## 10. Still UNVERIFIED

- Jitter and accuracy of MediaPipe head pose in degrees; no primary source found.
- Inference latency on this laptop.
- The gain definition in Lin 1992.
- Details of the 2025 Ergonomics paper, HeadShift and Look to Speak.
- Whether Vite dev serves the ES-module loader correctly inside a module worker.
- Side effects of blocking telemetry with CSP.
- Whether Chrome defaults to the iGPU on this laptop.
- Whether this laptop has Studio Effects or auto framing.

## Files (scratch only)

- `<research scratchpad, not included in the repo>/mediapipe/package/vision.d.ts` (the full 1.0.1 type definitions)
- `.../scratchpad/mptest/headmath.ts` (the pose math and 1€ filter with checks against the portrait test data; run with `node headmath.ts`)
- `.../scratchpad/mptest/sweep.ts` (the 1€ parameter sweep)
- `.../scratchpad/mptest/portrait_expected_face_geometry.pbtxt` (MediaPipe test data used for the convention checks)
- `.../scratchpad/gameface/` and `.../scratchpad/eviacam/` (the reference source excerpts)
- `.../scratchpad/pdf/*.txt` (text extracted from the Gizatdinova, Majaranta, Camera Mouse and 1€ papers)

Sources:
- [npm @mediapipe/tasks-vision](https://www.npmjs.com/package/@mediapipe/tasks-vision)
- [Face Landmarker web guide](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker/web_js)
- [Face Landmarker overview](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker)
- [geometry_pipeline.cc](https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/tasks/cc/vision/face_geometry/libs/geometry_pipeline.cc)
- [matrix.cc](https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/framework/formats/matrix.cc)
- [matrix_data.proto](https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/framework/formats/matrix_data.proto)
- [face_geometry.proto](https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/tasks/cc/vision/face_geometry/proto/face_geometry.proto)
- [face_geometry_from_landmarks_graph.cc](https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/tasks/cc/vision/face_geometry/face_geometry_from_landmarks_graph.cc)
- [Legacy face_mesh.md](https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/docs/solutions/face_mesh.md)
- [Project GameFace](https://github.com/google/project-gameface)
- [eViacam](https://github.com/cmauri/eviacam)
- [1€ filter site](https://gery.casiez.net/1euro/)
- [1€ CHI'12 paper](https://gery.casiez.net/publications/CHI2012-casiez.pdf)
- [OneEuroFilter repo](https://github.com/casiez/OneEuroFilter/)
- [MDN requestVideoFrameCallback](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)
- [Gizatdinova et al. AVI 2012](https://homepages.tuni.fi/oleg.spakov/publications/Gizatdinova_AVI_12.pdf)
- [Majaranta et al. UAIS 2006](https://www.yorku.ca/mack/UAIS2006.pdf)
- [Camera Mouse (Gips, Betke, Fleming)](https://www.cs.bu.edu/fac/betke/cs591/papers/gips-betke-fleming.pdf)
- [MarkerMouse ICCHP 2010](https://www.yorku.ca/mack/icchp2010a.html)
- [Lin et al. 1992](https://ergo.wisc.edu/wp-content/uploads/sites/901/2020/04/Lin-et-al-1992.pdf)
- [Schaab et al. 1996](https://ergo.wisc.edu/wp-content/uploads/sites/901/2020/04/Schaab-et-al-1996.pdf)
- [Hansen et al. 2004](https://www.researchgate.net/profile/Kristian-Torning/publication/220810980_Gaze_typing_compared_with_input_by_head_and_hand/links/0912f513092d1a2e8a000000/Gaze-typing-compared-with-input-by-head-and-hand.pdf)
- [HeadShift](https://research.lancaster-university.uk/en/publications/headshift-head-pointing-with-dynamic-control-display-gain/)
- [Ergonomics 2025 head/hand cursor](https://doi.org/10.1080/00140139.2024.2411302)
- [Roig-Maimó et al. IJHCS 2018](https://yorku.ca/mack/ijhcs2018.html)
- [WebEyeTrack paper](https://arxiv.org/pdf/2508.19544)