import type {
  PanelPreferences,
  PreferencesPort,
  ThemePreference,
} from '../../application/ports.js';

/** Options for configuring an InMemoryPreferencesAdapter instance in tests. */
export interface InMemoryPreferencesOptions {
  readonly panelPrefs?: PanelPreferences;
  readonly theme?: ThemePreference | null;
}

/** Deterministic in-memory PreferencesPort implementation for tests. */
export class InMemoryPreferencesAdapter implements PreferencesPort {
  private panelPrefs: PanelPreferences;
  private theme: ThemePreference | null;
  private penguins = true;

  constructor(options: InMemoryPreferencesOptions = {}) {
    this.panelPrefs = { ...(options.panelPrefs ?? { outline: true, side: true }) };
    this.theme = options.theme ?? null;
  }

  /** Returns a defensive copy of the stored panel visibility preferences. */
  loadPanelPrefs(): PanelPreferences {
    return { ...this.panelPrefs };
  }

  /** Updates the stored panel visibility preferences. */
  savePanelPrefs(prefs: PanelPreferences): void {
    this.panelPrefs = { ...prefs };
  }

  /** Returns the stored color theme preference, or null if unset. */
  loadTheme(): ThemePreference | null {
    return this.theme;
  }

  /** Persists the selected color theme preference. */
  saveTheme(theme: ThemePreference): void {
    this.theme = theme;
  }

  loadPenguins(): boolean {
    return this.penguins;
  }

  savePenguins(on: boolean): void {
    this.penguins = on;
  }
}
