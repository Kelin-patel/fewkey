/**
 * Application settings: what the experimenter configures once per machine (display size, sound,
 * cursor visibility, free-typing dwell, decoder timeout, drift threshold, test options).
 *
 * Persistence. Settings live in localStorage under SETTINGS_STORAGE_KEY as
 * `{version: SETTINGS_VERSION, settings}`. Every storage access is wrapped in try/catch: storage
 * can be missing (Node), blocked (privacy settings throw a SecurityError) or full. Loading never
 * throws: a missing, unparsable or differently-versioned record gives DEFAULT_SETTINGS, and within
 * a valid record each field is validated on its own, so one invalid or unknown field falls back to
 * (or is dropped in favour of) its default without discarding the rest.
 *
 * Store. A module-level current value with `getSettings()`, `updateSettings()` and
 * `subscribeSettings()`, so React can read it through useSyncExternalStore (app/useSettings.ts).
 * Every update is sanitised and saved immediately.
 *
 * DOM-free: storage is reached through `globalThis.localStorage` only when it exists, and every
 * function also accepts an injected StorageLike (tests, Node tools).
 */
import { Emitter } from './emitter.ts';
import type { ChannelKind, DisplayGeometry } from './types.ts';
import { CHANNELS } from './types.ts';
import { DEFAULT_DISPLAY } from './units.ts';

/** Bump when the stored shape changes incompatibly, and add a migration in `parseStored`. */
export const SETTINGS_VERSION = 1;
export const SETTINGS_STORAGE_KEY = 'fewkey.settings';

/** Same values as keyboard/geometry.ts `ControlsPosition` (core does not import the keyboard). */
export type SettingsControlsPosition = 'top' | 'bottom';

/**
 * Overrides of the keyboard geometry options (keyboard/geometry.ts DEFAULT_GEOMETRY_OPTIONS).
 * Every field is optional; an absent field keeps the geometry default. Structurally a
 * `Partial<KeyboardGeometryOptions>` without `controlsPosition`, which has its own setting.
 */
export interface GeometryOverrides {
  marginPx?: number;
  gapPx?: number;
  letterFrac?: number;
  textFrac?: number;
  controlFrac?: number;
}

export interface AppSettings {
  /** Physical display geometry for px <-> degree conversions. */
  display: DisplayGeometry;
  /** True once pxPerCm was set with the credit-card check (otherwise DEFAULT_DISPLAY is assumed). */
  displayCalibrated: boolean;
  /** Selection click and error tone. */
  sound: { enabled: boolean; volume: number };
  /** Whether the pointer cursor is drawn, per channel (ARCHITECTURE §6: hidden for gaze by default). */
  cursorVisible: Record<ChannelKind, boolean>;
  /** Where the control row goes; constant within a study (ARCHITECTURE §4). */
  controlsPosition: SettingsControlsPosition;
  /** Keyboard geometry overrides; `{}` uses the geometry defaults. */
  geometry: GeometryOverrides;
  /** Base dwell time per channel for free typing (the study protocol sets its own). */
  dwellMsByChannel: Record<ChannelKind, number>;
  /** LLM decoder: how long a decode waits for the scorer before falling back to n-gram ranking. */
  llmTimeoutMs: number;
  /** Pre-trial drift correction is applied when the measured offset exceeds this (degrees). */
  driftThresholdDeg: number;
  /** Testing and demo options; never on during a real session. */
  test: {
    /** Drive typing with the simulated typist (app/autopilot.ts) instead of the pointer. */
    autopilot: boolean;
    /** Dwell time used while the autopilot types (faster demos); absent = the configured dwell. */
    autopilotDwellMs?: number;
  };
}

/** Accepted ranges of the numeric settings (inclusive). Values outside fall back to the default. */
export const SETTINGS_LIMITS = Object.freeze({
  pxPerCm: [10, 200],
  viewingDistanceCm: [20, 200],
  volume: [0, 1],
  dwellMs: [200, 5000],
  llmTimeoutMs: [100, 30_000],
  driftThresholdDeg: [0, 10],
  autopilotDwellMs: [100, 5000],
  marginPx: [0, 200],
  gapPx: [0, 200],
  bandFrac: [0.05, 5],
} as const satisfies Record<string, readonly [number, number]>);

export const DEFAULT_SETTINGS: Readonly<AppSettings> = deepFreeze({
  display: { ...DEFAULT_DISPLAY },
  displayCalibrated: false,
  sound: { enabled: true, volume: 0.5 },
  cursorVisible: { mouse: true, head: true, gaze: false },
  controlsPosition: 'bottom',
  geometry: {},
  dwellMsByChannel: { mouse: 800, head: 800, gaze: 800 },
  llmTimeoutMs: 2000,
  driftThresholdDeg: 1.5,
  test: { autopilot: false },
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Limits = readonly [number, number];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `v` when it is a finite number within `limits`, otherwise `fallback`. */
function num(v: unknown, limits: Limits, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= limits[0] && v <= limits[1] ? v : fallback;
}

/** Like `num`, but an absent or invalid value stays absent. */
function optNum(v: unknown, limits: Limits): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= limits[0] && v <= limits[1] ? v : undefined;
}

const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

function perChannel<T>(v: unknown, read: (x: unknown, fallback: T) => T, defaults: Record<ChannelKind, T>): Record<ChannelKind, T> {
  const o = isRecord(v) ? v : {};
  return Object.fromEntries(CHANNELS.map((c) => [c, read(o[c], defaults[c])])) as Record<ChannelKind, T>;
}

/**
 * A complete, valid AppSettings from any value: known fields that pass validation are kept,
 * everything else takes its default, and unknown fields are dropped. Never throws.
 */
export function sanitizeSettings(raw: unknown): AppSettings {
  const d = DEFAULT_SETTINGS;
  const L = SETTINGS_LIMITS;
  const o = isRecord(raw) ? raw : {};
  const display = isRecord(o.display) ? o.display : {};
  const sound = isRecord(o.sound) ? o.sound : {};
  const geometry = isRecord(o.geometry) ? o.geometry : {};
  const test = isRecord(o.test) ? o.test : {};

  const geo: GeometryOverrides = {};
  const marginPx = optNum(geometry.marginPx, L.marginPx);
  const gapPx = optNum(geometry.gapPx, L.gapPx);
  const letterFrac = optNum(geometry.letterFrac, L.bandFrac);
  const textFrac = optNum(geometry.textFrac, L.bandFrac);
  const controlFrac = optNum(geometry.controlFrac, L.bandFrac);
  if (marginPx !== undefined) geo.marginPx = marginPx;
  if (gapPx !== undefined) geo.gapPx = gapPx;
  if (letterFrac !== undefined) geo.letterFrac = letterFrac;
  if (textFrac !== undefined) geo.textFrac = textFrac;
  if (controlFrac !== undefined) geo.controlFrac = controlFrac;

  const autopilotDwellMs = optNum(test.autopilotDwellMs, L.autopilotDwellMs);

  return {
    display: {
      pxPerCm: num(display.pxPerCm, L.pxPerCm, d.display.pxPerCm),
      viewingDistanceCm: num(display.viewingDistanceCm, L.viewingDistanceCm, d.display.viewingDistanceCm),
    },
    displayCalibrated: bool(o.displayCalibrated, d.displayCalibrated),
    sound: {
      enabled: bool(sound.enabled, d.sound.enabled),
      volume: num(sound.volume, L.volume, d.sound.volume),
    },
    cursorVisible: perChannel(o.cursorVisible, bool, d.cursorVisible),
    controlsPosition: o.controlsPosition === 'top' || o.controlsPosition === 'bottom' ? o.controlsPosition : d.controlsPosition,
    geometry: geo,
    dwellMsByChannel: perChannel(o.dwellMsByChannel, (v, f: number) => num(v, L.dwellMs, f), d.dwellMsByChannel),
    llmTimeoutMs: num(o.llmTimeoutMs, L.llmTimeoutMs, d.llmTimeoutMs),
    driftThresholdDeg: num(o.driftThresholdDeg, L.driftThresholdDeg, d.driftThresholdDeg),
    test: {
      autopilot: bool(test.autopilot, d.test.autopilot),
      ...(autopilotDwellMs !== undefined ? { autopilotDwellMs } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** The subset of the Web Storage API used here. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** localStorage when it exists and may be accessed, else null. Reading the property itself can throw. */
export function defaultStorage(): StorageLike | null {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    return s ?? null;
  } catch {
    return null;
  }
}

/** Interprets a stored record: only the current version is understood. */
function parseStored(text: string): AppSettings | null {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || parsed.version !== SETTINGS_VERSION) return null;
  return sanitizeSettings(parsed.settings);
}

/** Read the stored settings; DEFAULT_SETTINGS (a fresh copy) when absent, unreadable or invalid. */
export function loadSettings(storage: StorageLike | null = defaultStorage()): AppSettings {
  try {
    const text = storage?.getItem(SETTINGS_STORAGE_KEY);
    if (text) {
      const s = parseStored(text);
      if (s) return s;
      console.warn('[settings] stored settings have an unknown version; using defaults');
    }
  } catch (err) {
    console.warn('[settings] could not read stored settings; using defaults', err);
  }
  return sanitizeSettings(DEFAULT_SETTINGS);
}

/** Store `settings` (sanitised). Returns false when storage is unavailable or the write failed. */
export function saveSettings(settings: AppSettings, storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ version: SETTINGS_VERSION, settings: sanitizeSettings(settings) }));
    return true;
  } catch (err) {
    console.warn('[settings] could not save settings', err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

let current: AppSettings | null = null;
let storeStorage: StorageLike | null | undefined; // undefined: use defaultStorage()
const changes = new Emitter<AppSettings>();

const storage = (): StorageLike | null => (storeStorage === undefined ? defaultStorage() : storeStorage);

/** The current settings. The same object is returned until the next change (useSyncExternalStore). */
export function getSettings(): AppSettings {
  current ??= loadSettings(storage());
  return current;
}

/**
 * Change settings: a partial object is shallow-merged at the top level (pass whole nested
 * objects), a function receives the current value. The result is sanitised, saved and announced.
 */
export function updateSettings(update: Partial<AppSettings> | ((s: AppSettings) => AppSettings)): AppSettings {
  const base = getSettings();
  const next = sanitizeSettings(typeof update === 'function' ? update(base) : { ...base, ...update });
  current = next;
  saveSettings(next, storage());
  changes.emit(next);
  return next;
}

/** Back to DEFAULT_SETTINGS (saved). */
export function resetSettings(): AppSettings {
  return updateSettings(() => sanitizeSettings(DEFAULT_SETTINGS));
}

/** Re-read storage, e.g. after another tab changed it (`storage` event). */
export function reloadSettings(): AppSettings {
  current = loadSettings(storage());
  changes.emit(current);
  return current;
}

/** Called with the new settings after every change; returns an unsubscribe function. */
export function subscribeSettings(cb: (settings: AppSettings) => void): () => void {
  return changes.on(cb);
}

/** Tests only: use `s` as the store's storage (undefined restores localStorage) and drop the cached value. */
export function setSettingsStorageForTests(s: StorageLike | null | undefined): void {
  storeStorage = s;
  current = null;
}

function deepFreeze<T>(o: T): T {
  if (typeof o === 'object' && o !== null) {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}
