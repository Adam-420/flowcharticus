import type {
  StorageLoadResult,
  StoragePort,
  StorageSaveResult,
} from '../../application/ports.js';
import type { FlowDocument, IdGenerator } from '../../domain/types.js';

/** Panel visibility preferences persisted by StoragePort. */
export interface PanelPreferences {
  outline: boolean;
  side: boolean;
}

/** Supported color theme preference values. */
export type ThemePreference = 'light' | 'dark';

/** Options for configuring an InMemoryStorageAdapter instance in tests. */
export interface InMemoryStorageOptions {
  readonly initialDocument?: FlowDocument | null;
  readonly panelPrefs?: PanelPreferences;
  readonly theme?: ThemePreference | null;
  readonly failNextSave?: boolean;
  readonly saveErrorMessage?: string;
  readonly warning?: string;
}

const DEFAULT_SAVE_ERROR = 'Simulated storage write failure';

/** Deterministic in-memory StoragePort implementation for unit and integration tests. */
export class InMemoryStorageAdapter implements StoragePort {
  failNextSave: boolean;
  private document: FlowDocument | null;
  private panelPrefs: PanelPreferences;
  private theme: ThemePreference | null;
  private readonly saveErrorMessage: string;
  private readonly warning: string | undefined;

  constructor(options: InMemoryStorageOptions = {}) {
    this.document = options.initialDocument ?? null;
    this.panelPrefs = options.panelPrefs
      ? { outline: options.panelPrefs.outline, side: options.panelPrefs.side }
      : { outline: true, side: true };
    this.theme = options.theme ?? null;
    this.failNextSave = options.failNextSave ?? false;
    this.saveErrorMessage = options.saveErrorMessage ?? DEFAULT_SAVE_ERROR;
    this.warning = options.warning;
  }

  /** Returns the currently stored document and any configured load warning. */
  load(_ids: IdGenerator): StorageLoadResult {
    return this.warning !== undefined
      ? { document: this.document, warning: this.warning }
      : { document: this.document };
  }

  /** Stores the document in memory unless failNextSave is armed. */
  save(doc: FlowDocument): StorageSaveResult {
    if (this.failNextSave) {
      this.failNextSave = false;
      return { ok: false, error: this.saveErrorMessage };
    }
    this.document = doc;
    return { ok: true };
  }

  /** Returns a defensive copy of the stored panel visibility preferences. */
  loadPanelPrefs(): PanelPreferences {
    return { outline: this.panelPrefs.outline, side: this.panelPrefs.side };
  }

  /** Updates the stored panel visibility preferences. */
  savePanelPrefs(prefs: PanelPreferences): void {
    this.panelPrefs = { outline: prefs.outline, side: prefs.side };
  }

  /** Returns the stored color theme preference, or null if unset. */
  loadTheme(): ThemePreference | null {
    return this.theme;
  }

  /** Persists the selected color theme preference. */
  saveTheme(theme: ThemePreference): void {
    this.theme = theme;
  }
}
