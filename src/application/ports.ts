import type { LayoutSettings } from '../domain/symmetric-layout.js';
import type { IdGenerator } from '../domain/types.js';

export type { IdGenerator };

/** The user has not allowed the chart file to be used. */
export class FilePermissionError extends Error {
  constructor(options?: ErrorOptions) {
    super('Permission to use the file was not granted', options);
    this.name = 'FilePermissionError';
  }
}

/**
 * A chart file the user has chosen. read and write reject when the file cannot be used, with
 * FilePermissionError if that is for want of permission. The pickers do the same.
 */
export interface ChartFile {
  readonly name: string;
  read(): Promise<string>;
  write(content: string): Promise<void>;
}

/** Port for letting the user choose chart files. Both pickers resolve null when cancelled. */
export interface ChartFilePort {
  isSupported(): boolean;
  pickOpen(): Promise<ChartFile | null>;
  pickNew(suggestedName: string): Promise<ChartFile | null>;
}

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

export interface PanelPreferences {
  outline: boolean;
  side: boolean;
}

/** Persistence port for panel, color theme and Sym preferences. */
export interface PreferencesPort {
  loadPanelPrefs(): PanelPreferences;
  savePanelPrefs(prefs: PanelPreferences): void;
  loadTheme(): ThemePreference | null;
  saveTheme(theme: ThemePreference): void;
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

/** Options accepted by DialogPort.confirm. */
export interface ConfirmDialogOptions {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel?: string;
  readonly danger?: boolean;
}

/** Port for non-blocking in-app modal dialogs replacing native browser prompts. */
export interface DialogPort {
  prompt(options: PromptDialogOptions): Promise<string | null>;
  confirm(options: ConfirmDialogOptions): Promise<boolean>;
}

/** Port abstracting wall-clock time and scheduled timers for deterministic testing. */
export interface ClockPort {
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

/** Port querying whether the user prefers reduced motion. */
export interface MotionPreferencePort {
  prefersReducedMotion(): boolean;
}
