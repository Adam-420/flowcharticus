import type {
  PanelPreferences,
  PreferencesPort,
  ThemePreference,
} from '../../application/ports.js';
import { THEMES } from '../../application/ports.js';
import { parseLayoutSettings, type LayoutSettings } from '../../domain/symmetric-layout.js';

/** localStorage keys for panels, theme and Sym settings. */
export const STORAGE_KEYS = {
  PANEL_KEY: 'flowcharticus-panels',
  THEME_KEY: 'flowcharticus-theme',
  LAYOUT_KEY: 'flowcharticus-layout',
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

  /** Loads the persisted color theme preference, or null if unset or unrecognised. */
  loadTheme(): ThemePreference | null {
    if (!this.store) {
      return null;
    }

    const raw = safeGetItem(this.store, STORAGE_KEYS.THEME_KEY);
    return THEMES.find((theme) => theme === raw) ?? null;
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

  /** Loads the last Sym settings, or null if unset or unreadable. */
  loadLayout(): LayoutSettings | null {
    if (!this.store) {
      return null;
    }

    try {
      const raw = safeGetItem(this.store, STORAGE_KEYS.LAYOUT_KEY) ?? '';
      return parseLayoutSettings(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  /** Persists the Sym settings safely, ignoring storage errors. */
  saveLayout(settings: LayoutSettings): void {
    try {
      this.store?.setItem(STORAGE_KEYS.LAYOUT_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage write errors for non-critical Sym settings.
    }
  }
}
