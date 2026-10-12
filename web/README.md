# FewKey web app

The browser side of FewKey: pointer sources (mouse, head, gaze), the dwell engine, the letter-group keyboard,
the n-gram and LLM decoders, the study runner and the Node tools. Vite 8, React 19 and TypeScript 6. The module
contracts are in [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md); setup is in the [top-level README](../README.md).

## Commands

| Command | What it does |
|---|---|
| `npm ci` | Install the exact dependency versions from `package-lock.json` (Node 24.15+ or 22.22+) |
| `npm run dev` | Copy the MediaPipe WASM into `public/mediapipe/wasm/`, then serve on <http://localhost:5173> (`/api` is proxied to the server on 127.0.0.1:8765) |
| `npm run build` | The same copy, a TypeScript build check, then a production build in `dist/` |
| `npm run preview` | Serve `dist/` on <http://localhost:4173> with the same `/api` proxy |
| `npm test` | vitest, once (`npm run test:watch` to watch) |
| `npm run typecheck` | `tsc` over the app, the tests and the Node tools |
| `npx oxlint src tools` | Lint |
| `npm run data` | Rebuild `public/data/lexicon.json` and `phrases.json` from `../data/raw/` |
| `npm run ambiguity` | Layout ambiguity metrics → `../analysis/out/ambiguity.csv` |
| `npm run simulate -- --decoders ngram,llm --layouts all` | Oracle-key decoder replay → `../analysis/out/offline_sim*.csv` (the LLM needs the server) |

Set `FEWKEY_API` to proxy `/api` to another server address.

## Layout

| Path | Contents |
|---|---|
| `src/core/` | Shared types (`types.ts`), settings, units (px ↔ degrees) |
| `src/input/` | Mouse, head (MediaPipe FaceLandmarker) and gaze (WebEyeTrack in a worker) sources, 1€ filter, camera hub, calibration and validation screens |
| `src/dwell/` | `DwellEngine` (framework-free), cursor, selection sounds |
| `src/keyboard/` | Layouts, screen geometry, `Composer` (editing state machine), keyboard and text panel views |
| `src/decoder/` | Keymap, lexicon, trie, bigram model, `NgramDecoder`, `LLMDecoder` and its scorer client |
| `src/study/` | Protocol and counterbalancing, logger, trial metrics, the study runner and its screens |
| `src/app/` | App shell, hash routes (`#/study`, `#/free`, `#/check`, `#/settings`, `#/data`), the typing surface, the autopilot |
| `src/dev/` | A dwell keyboard playground (`#/playground`, development builds only) |
| `tools/` | Node CLI tools run with tsx: `build-data`, `ambiguity`, `simulate` |
| `scripts/copy-assets.mjs` | Copies the MediaPipe WASM (run by the `predev` and `prebuild` hooks) |
| `public/` | Generated data files, the face model and the WebEyeTrack weights (committed); `mediapipe/wasm/` (copied, ignored) |

## Notes

- Modules in `src/core`, `src/decoder`, the pure keyboard and dwell modules and the study model files are
  DOM-free, so the Node tools and the vitest node environment can import them.
- TypeScript runs with `erasableSyntaxOnly`, `verbatimModuleSyntax` and `strict`; imports use `.ts`/`.tsx`
  extensions.
- In development only, free typing and the playground expose `window.fewkey` for console debugging.
- The gaze channel loads MediaPipe from cdn.jsdelivr.net and storage.googleapis.com (hardcoded in WebEyeTrack),
  so it needs internet. The app must be served at the domain root, because WebEyeTrack loads its weights from
  `/web/model.json`.
