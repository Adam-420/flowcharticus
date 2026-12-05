import {
  DEFAULT_BACKGROUND,
  type AppearancePreferencesPort,
  type BackgroundPreferences,
  type LayoutPreferencesPort,
  type PanelPreferences,
  type ThemePreference,
} from '../ui-ports.js';
import type { LayoutSettings } from '../../domain/symmetric-layout.js';

/** Options for configuring an InMemoryPreferencesAdapter instance in tests. */
export interface InMemoryPreferencesOptions {
  readonly panelPrefs?: PanelPreferences;
  readonly theme?: ThemePreference | null;
}

/** Deterministic in-memory preferences implementation for tests. */
export class InMemoryPreferencesAdapter
  implements AppearancePreferencesPort, LayoutPreferencesPort
{
  private panelPrefs: PanelPreferences;
  private theme: ThemePreference | null;
  private layout: LayoutSettings | null = null;
  private background: BackgroundPreferences = DEFAULT_BACKGROUND;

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

  /** Returns the stored background settings. */
  loadBackground(): BackgroundPreferences {
    return { ...this.background };
  }

  /** Persists the background settings. */
  saveBackground(prefs: BackgroundPreferences): void {
    this.background = { ...prefs };
  }

  /** Returns the stored Sym settings, or null if unset. */
  loadLayout(): LayoutSettings | null {
    return this.layout;
  }

  /** Persists the Sym settings. */
  saveLayout(settings: LayoutSettings): void {
    this.layout = { ...settings };
  }
}
