import type { ConfirmPort } from '../application/ports.js';
import type { LayoutSettings } from '../domain/symmetric-layout.js';

// Ports that only the user interface calls. They sit outside the adapter folders because the
// browser and storage adapters implement them.

/** Every theme that can be chosen. 'auto' follows the computer's light or dark setting. */
export const THEMES = [
  'auto',
  'light',
  'dark',
  'high-contrast',
  'sepia',
  'midnight',
  'forest',
] as const;

export type ThemePreference = (typeof THEMES)[number];

/** The drifting star background. Speed and brightness are percentages of the standard. */
export interface BackgroundPreferences {
  readonly stars: boolean;
  readonly speed: number;
  readonly brightness: number;
  readonly twinkle: boolean;
}

export const DEFAULT_BACKGROUND: BackgroundPreferences = {
  stars: true,
  speed: 100,
  brightness: 100,
  twinkle: true,
};

export interface PanelPreferences {
  outline: boolean;
  side: boolean;
}

/** Persistence port for panel, color theme and background preferences. */
export interface AppearancePreferencesPort {
  loadPanelPrefs(): PanelPreferences;
  savePanelPrefs(prefs: PanelPreferences): void;
  loadTheme(): ThemePreference | null;
  saveTheme(theme: ThemePreference): void;
  loadBackground(): BackgroundPreferences;
  saveBackground(prefs: BackgroundPreferences): void;
}

/** Persistence port for Sym settings. */
export interface LayoutPreferencesPort {
  loadLayout(): LayoutSettings | null;
  saveLayout(settings: LayoutSettings): void;
}

/** Port for showing the app full screen. */
export interface FullscreenPort {
  isSupported(): boolean;
  isActive(): boolean;
  /** Enters or leaves full screen. A refusal by the browser is ignored. */
  toggle(): Promise<void>;
  /** Called whenever full screen starts or ends, including when the user presses Esc. */
  onChange(listener: () => void): void;
}

/** Options accepted by DialogPort.prompt. */
export interface PromptDialogOptions {
  readonly title: string;
  readonly message?: string;
  readonly defaultValue?: string;
  readonly placeholder?: string;
  readonly requiredError?: string;
}

/** Port for non-blocking in-app modal dialogs replacing native browser prompts. */
export interface DialogPort extends ConfirmPort {
  prompt(options: PromptDialogOptions): Promise<string | null>;
  isOpen(): boolean;
  closeIfOpen(): void;
}

/** Port abstracting scheduled timers for deterministic testing. */
export interface ClockPort {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

/** Port querying whether the user prefers reduced motion. */
export interface MotionPreferencePort {
  prefersReducedMotion(): boolean;
}
