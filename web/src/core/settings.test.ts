import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  SETTINGS_VERSION,
  getSettings,
  loadSettings,
  reloadSettings,
  resetSettings,
  sanitizeSettings,
  saveSettings,
  setSettingsStorageForTests,
  subscribeSettings,
  updateSettings,
  type AppSettings,
  type StorageLike,
} from './settings.ts';
import { DEFAULT_DISPLAY } from './units.ts';

class MapStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

const stored = (settings: unknown, version: unknown = SETTINGS_VERSION) => JSON.stringify({ version, settings });

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  setSettingsStorageForTests(undefined);
});

describe('defaults', () => {
  it('match the agreed values', () => {
    expect(DEFAULT_SETTINGS.display).toEqual(DEFAULT_DISPLAY);
    expect(DEFAULT_SETTINGS.displayCalibrated).toBe(false);
    expect(DEFAULT_SETTINGS.cursorVisible).toEqual({ mouse: true, head: true, gaze: false });
    expect(DEFAULT_SETTINGS.controlsPosition).toBe('bottom');
    expect(DEFAULT_SETTINGS.dwellMsByChannel).toEqual({ mouse: 800, head: 800, gaze: 800 });
    expect(DEFAULT_SETTINGS.llmTimeoutMs).toBe(2000);
    expect(DEFAULT_SETTINGS.driftThresholdDeg).toBe(1.5);
    expect(DEFAULT_SETTINGS.test).toEqual({ autopilot: false });
    expect(DEFAULT_SETTINGS.geometry).toEqual({});
  });

  it('are deeply frozen', () => {
    expect(Object.isFrozen(DEFAULT_SETTINGS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_SETTINGS.display)).toBe(true);
    expect(Object.isFrozen(DEFAULT_SETTINGS.cursorVisible)).toBe(true);
  });
});

describe('sanitizeSettings', () => {
  it('returns a mutable copy of the defaults for garbage input', () => {
    for (const raw of [null, undefined, 42, 'x', [], { display: 'nope' }]) {
      const s = sanitizeSettings(raw);
      expect(s).toEqual(DEFAULT_SETTINGS);
      expect(Object.isFrozen(s.display)).toBe(false);
    }
  });

  it('keeps valid fields and replaces invalid ones field by field', () => {
    const s = sanitizeSettings({
      display: { pxPerCm: 40, viewingDistanceCm: -3 },
      displayCalibrated: 'yes',
      sound: { enabled: false, volume: 7 },
      cursorVisible: { gaze: true, head: 'no' },
      controlsPosition: 'left',
      dwellMsByChannel: { mouse: 600, head: Number.NaN, gaze: 1e9 },
      llmTimeoutMs: 1500,
      driftThresholdDeg: '2',
      test: { autopilot: true, autopilotDwellMs: 50 },
    });
    expect(s.display).toEqual({ pxPerCm: 40, viewingDistanceCm: DEFAULT_DISPLAY.viewingDistanceCm });
    expect(s.displayCalibrated).toBe(false);
    expect(s.sound).toEqual({ enabled: false, volume: 0.5 });
    expect(s.cursorVisible).toEqual({ mouse: true, head: true, gaze: true });
    expect(s.controlsPosition).toBe('bottom');
    expect(s.dwellMsByChannel).toEqual({ mouse: 600, head: 800, gaze: 800 });
    expect(s.llmTimeoutMs).toBe(1500);
    expect(s.driftThresholdDeg).toBe(1.5);
    expect(s.test).toEqual({ autopilot: true }); // 50 ms is below the accepted range
  });

  it('drops unknown fields, including unknown geometry overrides', () => {
    const s = sanitizeSettings({ foo: 1, geometry: { gapPx: 24, controlsPosition: 'top', letterFrac: 0 } });
    expect(s).not.toHaveProperty('foo');
    expect(s.geometry).toEqual({ gapPx: 24 });
  });

  it('keeps an optional autopilot dwell when valid', () => {
    expect(sanitizeSettings({ test: { autopilot: false, autopilotDwellMs: 300 } }).test).toEqual({
      autopilot: false,
      autopilotDwellMs: 300,
    });
  });
});

describe('loadSettings / saveSettings', () => {
  it('round-trips through storage', () => {
    const storage = new MapStorage();
    const s: AppSettings = {
      ...sanitizeSettings(DEFAULT_SETTINGS),
      display: { pxPerCm: 38.2, viewingDistanceCm: 55 },
      displayCalibrated: true,
      geometry: { marginPx: 24 },
    };
    expect(saveSettings(s, storage)).toBe(true);
    expect(JSON.parse(storage.getItem(SETTINGS_STORAGE_KEY)!).version).toBe(SETTINGS_VERSION);
    expect(loadSettings(storage)).toEqual(s);
  });

  it('gives the defaults without storage or without a record', () => {
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(new MapStorage())).toEqual(DEFAULT_SETTINGS);
    expect(saveSettings(sanitizeSettings(DEFAULT_SETTINGS), null)).toBe(false);
  });

  it('gives the defaults for corrupt JSON, a wrong shape or another version', () => {
    for (const text of ['{not json', '"text"', '[]', stored({ llmTimeoutMs: 900 }, 99), stored({ llmTimeoutMs: 900 }, '1')]) {
      const storage = new MapStorage();
      storage.setItem(SETTINGS_STORAGE_KEY, text);
      expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('sanitises a stored record with invalid fields', () => {
    const storage = new MapStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, stored({ llmTimeoutMs: 900, driftThresholdDeg: -1 }));
    const s = loadSettings(storage);
    expect(s.llmTimeoutMs).toBe(900);
    expect(s.driftThresholdDeg).toBe(1.5);
  });

  it('survives a storage that throws on every access', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    expect(loadSettings(throwing)).toEqual(DEFAULT_SETTINGS);
    expect(saveSettings(sanitizeSettings(DEFAULT_SETTINGS), throwing)).toBe(false);
  });
});

describe('settings store', () => {
  it('loads lazily, updates, saves and notifies', () => {
    const storage = new MapStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, stored({ llmTimeoutMs: 3000 }));
    setSettingsStorageForTests(storage);

    const first = getSettings();
    expect(first.llmTimeoutMs).toBe(3000);
    expect(getSettings()).toBe(first); // stable identity between changes

    const seen: AppSettings[] = [];
    const off = subscribeSettings((s) => seen.push(s));
    const next = updateSettings({ driftThresholdDeg: 2 });
    expect(next).not.toBe(first);
    expect(getSettings()).toBe(next);
    expect(seen).toEqual([next]);
    expect(loadSettings(storage).driftThresholdDeg).toBe(2);

    updateSettings((s) => ({ ...s, sound: { ...s.sound, volume: 0.25 } }));
    expect(getSettings().sound.volume).toBe(0.25);
    off();
    resetSettings();
    expect(seen).toHaveLength(2);
    expect(getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('sanitises updates', () => {
    setSettingsStorageForTests(new MapStorage());
    updateSettings({ llmTimeoutMs: -5 } as Partial<AppSettings>);
    expect(getSettings().llmTimeoutMs).toBe(2000);
  });

  it('reloads after another writer changed storage', () => {
    const storage = new MapStorage();
    setSettingsStorageForTests(storage);
    expect(getSettings().displayCalibrated).toBe(false);
    storage.setItem(SETTINGS_STORAGE_KEY, stored({ displayCalibrated: true }));
    const cb = vi.fn();
    const off = subscribeSettings(cb);
    reloadSettings();
    off();
    expect(getSettings().displayCalibrated).toBe(true);
    expect(cb).toHaveBeenCalledOnce();
  });

  it('works in memory when storage is unavailable', () => {
    setSettingsStorageForTests(null);
    updateSettings({ controlsPosition: 'top' });
    expect(getSettings().controlsPosition).toBe('top');
  });
});
