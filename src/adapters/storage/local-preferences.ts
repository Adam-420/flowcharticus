import type {
  PanelPreferences,
  PreferencesPort,
  ThemePreference,
} from '../../application/ports.js';

/** localStorage keys for panels and theme. */
export const STORAGE_KEYS = {
  PANEL_KEY: 'flowcharticus-panels',
  THEME_KEY: 'flowcharticus-theme',
  PENGUINS_KEY: 'flowcharticus-penguins',
} as const;

/** Minimal synchronous key-value storage abstraction (compatible with window.localStorage). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function resolveBrowserLocalStorage(): KeyValueStore | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function safeGetItem(store: KeyValueStore, key: string): string | null {
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

/** Browser localStorage adapter for UI preferences. Charts are never kept here. */
export class LocalPreferencesAdapter implements PreferencesPort {
  private readonly store: KeyValueStore | null;

  constructor(store?: KeyValueStore | null) {
    this.store = store !== undefined ? store : resolveBrowserLocalStorage();
  }

  /** Loads panel visibility preferences, defaulting safely to both panels open. */
  loadPanelPrefs(): PanelPreferences {
    if (!this.store) {
      return { outline: true, side: true };
    }

    const raw = safeGetItem(this.store, STORAGE_KEYS.PANEL_KEY);
    if (raw === null || raw.length === 0) {
      return { outline: true, side: true };
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        return {
          outline: record.outline !== false,
          side: record.side !== false,
        };
      }
    } catch {
      return { outline: true, side: true };
    }

    return { outline: true, side: true };
  }

  /** Persists panel visibility preferences safely, ignoring storage errors. */
  savePanelPrefs(prefs: PanelPreferences): void {
    if (!this.store) {
      return;
    }

    try {
      this.store.setItem(
        STORAGE_KEYS.PANEL_KEY,
        JSON.stringify({ outline: prefs.outline, side: prefs.side }),
      );
    } catch {
      // Ignore storage write errors for non-critical UI preferences.
    }
  }

  /** Loads the persisted color theme preference ('light' | 'dark' | null). */
  loadTheme(): ThemePreference | null {
    if (!this.store) {
      return null;
    }

    const raw = safeGetItem(this.store, STORAGE_KEYS.THEME_KEY);
    return raw === 'light' || raw === 'dark' ? raw : null;
  }

  /** Persists the color theme preference safely, ignoring storage errors. */
  saveTheme(theme: ThemePreference): void {
    if (!this.store) {
      return;
    }

    try {
      this.store.setItem(STORAGE_KEYS.THEME_KEY, theme);
    } catch {
      // Ignore storage write errors for non-critical theme preference.
    }
  }

  /** Penguins are on unless they have been explicitly switched off. */
  loadPenguins(): boolean {
    return !this.store || safeGetItem(this.store, STORAGE_KEYS.PENGUINS_KEY) !== 'off';
  }

  /** Persists whether penguins are shown, ignoring storage errors. */
  savePenguins(on: boolean): void {
    try {
      this.store?.setItem(STORAGE_KEYS.PENGUINS_KEY, on ? 'on' : 'off');
    } catch {
      // Ignore storage write errors for non-critical UI preferences.
    }
  }
}
