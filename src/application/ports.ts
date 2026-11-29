import type { FlowDocument, IdGenerator } from '../domain/types.js';

export type { IdGenerator };

/** Result returned by StoragePort.load, optionally carrying a recovery warning. */
export interface StorageLoadResult {
  readonly document: FlowDocument | null;
  readonly warning?: string;
}

/** Result returned by StoragePort.save, indicating success or a user-facing error. */
export interface StorageSaveResult {
  readonly ok: boolean;
  readonly error?: string;
}

/** Persistence port for documents, panel layout preferences, and color theme. */
export interface StoragePort {
  load(ids: IdGenerator): StorageLoadResult | Promise<StorageLoadResult>;
  save(doc: FlowDocument): StorageSaveResult | Promise<StorageSaveResult>;
  loadPanelPrefs?(): { outline: boolean; side: boolean };
  savePanelPrefs?(prefs: { outline: boolean; side: boolean }): void;
  loadTheme?(): 'light' | 'dark' | null;
  saveTheme?(theme: 'light' | 'dark'): void;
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

/** Options accepted by DialogPort.alert. */
export interface AlertDialogOptions {
  readonly title: string;
  readonly message: string;
}

/** Port for non-blocking in-app modal dialogs replacing native browser prompts. */
export interface DialogPort {
  prompt(options: PromptDialogOptions): Promise<string | null>;
  confirm(options: ConfirmDialogOptions): Promise<boolean>;
  alert(options: AlertDialogOptions): Promise<void>;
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
