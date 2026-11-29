import type {
  StorageLoadResult,
  StoragePort,
  StorageSaveResult,
} from '../../application/ports.js';
import {
  migrateV3Workspace,
  normalizeDocument,
  serializeDocument,
} from '../../domain/codec.js';
import type { FlowDocument, IdGenerator } from '../../domain/types.js';

/** Exact v4.11 localStorage keys for document, migrations, backup, panels, and theme. */
export const STORAGE_KEYS = {
  KEY: 'flowcharticus-unified-v4',
  WORKSPACE_KEY: 'flowcharticus-workspace-v3',
  LEGACY_KEY: 'layered-flowchart-v2',
  BACKUP_KEY: 'flowcharticus-unified-v4-unreadable-backup',
  PANEL_KEY: 'flowcharticus-panels',
  THEME_KEY: 'flowcharticus-theme',
} as const;

/** Minimal synchronous key-value storage abstraction (compatible with window.localStorage). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const SAVE_ERROR_MESSAGE =
  'Could not save to this browser. Download a JSON backup from Save / load.';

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

function parseDocument(
  rawJson: string,
  ids: IdGenerator,
  parser: (raw: unknown, ids: IdGenerator) => FlowDocument | null,
): FlowDocument | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return parser(parsed, ids);
  } catch {
    return null;
  }
}

function loadAndParse(
  store: KeyValueStore,
  key: string,
  ids: IdGenerator,
  parser: (raw: unknown, ids: IdGenerator) => FlowDocument | null,
): FlowDocument | null {
  const raw = safeGetItem(store, key);
  if (raw === null || raw.length === 0) {
    return null;
  }
  return parseDocument(raw, ids, parser);
}

function preserveUnreadableV4(store: KeyValueStore, rawV4: string): string {
  try {
    store.setItem(STORAGE_KEYS.BACKUP_KEY, rawV4);
    return `Your saved chart could not be read. The raw data was kept in this browser as "${STORAGE_KEYS.BACKUP_KEY}".`;
  } catch {
    return 'Your saved chart could not be read and could not be backed up. Do not edit; ask for help recovering it.';
  }
}

function buildLoadResult(document: FlowDocument | null, warning: string | undefined): StorageLoadResult {
  return warning !== undefined ? { document, warning } : { document };
}

/** Browser localStorage adapter preserving v4.11 fallback, backup, panel, and theme behavior. */
export class LocalStorageAdapter implements StoragePort {
  private readonly store: KeyValueStore | null;

  constructor(store?: KeyValueStore | null) {
    this.store = store !== undefined ? store : resolveBrowserLocalStorage();
  }

  /** Loads the v4 document, preserving corrupted data in BACKUP_KEY and falling back to v3/v2. */
  load(ids: IdGenerator): StorageLoadResult {
    if (!this.store) {
      return { document: null };
    }

    let warning: string | undefined;
    const rawV4 = safeGetItem(this.store, STORAGE_KEYS.KEY);
    if (rawV4 !== null && rawV4.length > 0) {
      const validV4 = parseDocument(rawV4, ids, normalizeDocument);
      if (validV4) {
        return { document: validV4 };
      }
      warning = preserveUnreadableV4(this.store, rawV4);
    }

    const migratedV3 = loadAndParse(
      this.store,
      STORAGE_KEYS.WORKSPACE_KEY,
      ids,
      migrateV3Workspace,
    );
    if (migratedV3) {
      return buildLoadResult(migratedV3, warning);
    }

    const legacyV2 = loadAndParse(
      this.store,
      STORAGE_KEYS.LEGACY_KEY,
      ids,
      normalizeDocument,
    );
    if (legacyV2) {
      return buildLoadResult(legacyV2, warning);
    }

    return buildLoadResult(null, warning);
  }

  /** Serializes and writes the v4 document, returning an error result if storage fails. */
  save(doc: FlowDocument): StorageSaveResult {
    if (!this.store) {
      return { ok: false, error: SAVE_ERROR_MESSAGE };
    }

    try {
      this.store.setItem(STORAGE_KEYS.KEY, serializeDocument(doc));
      return { ok: true };
    } catch {
      return { ok: false, error: SAVE_ERROR_MESSAGE };
    }
  }

  /** Loads panel visibility preferences, defaulting safely to both panels open. */
  loadPanelPrefs(): { outline: boolean; side: boolean } {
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
  savePanelPrefs(prefs: { outline: boolean; side: boolean }): void {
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
  loadTheme(): 'light' | 'dark' | null {
    if (!this.store) {
      return null;
    }

    const raw = safeGetItem(this.store, STORAGE_KEYS.THEME_KEY);
    return raw === 'light' || raw === 'dark' ? raw : null;
  }

  /** Persists the color theme preference safely, ignoring storage errors. */
  saveTheme(theme: 'light' | 'dark'): void {
    if (!this.store) {
      return;
    }

    try {
      this.store.setItem(STORAGE_KEYS.THEME_KEY, theme);
    } catch {
      // Ignore storage write errors for non-critical theme preference.
    }
  }
}
