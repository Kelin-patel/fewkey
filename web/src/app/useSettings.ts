import { useEffect, useSyncExternalStore } from 'react';
import {
  SETTINGS_STORAGE_KEY,
  getSettings,
  reloadSettings,
  subscribeSettings,
  type AppSettings,
} from '../core/settings.ts';

/** The current settings; re-renders when they change. Write with `updateSettings` (core/settings.ts). */
export function useSettings(): AppSettings {
  return useSyncExternalStore(subscribeSettings, getSettings);
}

/** Keep the settings store in sync with changes saved by another tab of the app. */
export function useCrossTabSettingsSync(): void {
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SETTINGS_STORAGE_KEY) reloadSettings();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
}
