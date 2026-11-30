import type { IdGenerator } from '../domain/types.js';

export type { IdGenerator };

/** A chart file the user has chosen. read and write reject when the file cannot be used. */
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

export type ThemePreference = 'light' | 'dark';

export interface PanelPreferences {
  outline: boolean;
  side: boolean;
}

/** Persistence port for panel layout and color theme preferences. */
export interface PreferencesPort {
  loadPanelPrefs(): PanelPreferences;
  savePanelPrefs(prefs: PanelPreferences): void;
  loadTheme(): ThemePreference | null;
  saveTheme(theme: ThemePreference): void;
  loadPenguins(): boolean;
  savePenguins(on: boolean): void;
}

/** Port for writing plain text to the system clipboard. */
export interface ClipboardPort {
  copyText(text: string): Promise<boolean>;
}

/** Port for triggering file downloads (e.g. JSON exports). */
export interface FileTransferPort {
  downloadJson(filename: string, content: string): void;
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
