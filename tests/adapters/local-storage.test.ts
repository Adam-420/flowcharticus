import { describe, expect, it } from 'vitest';
import {
  LocalStorageAdapter,
  STORAGE_KEYS,
  type KeyValueStore,
} from '../../src/adapters/storage/local-storage.js';
import type { FlowDocument, IdGenerator } from '../../src/domain/types.js';

function createSequenceIds(start = 1): IdGenerator {
  let counter = start;
  return {
    nextId(prefix = 'id'): string {
      const id = `${prefix}${counter}`;
      counter += 1;
      return id;
    },
  };
}

class FakeKeyValueStore implements KeyValueStore {
  private readonly map = new Map<string, string>();
  private readonly throwOnGet = new Set<string>();
  private readonly throwOnSet = new Set<string>();

  constructor(
    initial: Record<string, string> = {},
    options: { throwOnGet?: readonly string[]; throwOnSet?: readonly string[] } = {},
  ) {
    for (const [key, value] of Object.entries(initial)) {
      this.map.set(key, value);
    }
    for (const key of options.throwOnGet ?? []) {
      this.throwOnGet.add(key);
    }
    for (const key of options.throwOnSet ?? []) {
      this.throwOnSet.add(key);
    }
  }

  getItem(key: string): string | null {
    if (this.throwOnGet.has(key)) {
      throw new Error(`Read failed for ${key}`);
    }
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.throwOnSet.has(key)) {
      throw new Error(`QuotaExceededError for ${key}`);
    }
    this.map.set(key, value);
  }

  rawGet(key: string): string | undefined {
    return this.map.get(key);
  }
}

function makeV4Doc(title = 'Unified Chart'): FlowDocument {
  return {
    title,
    root: {
      nodes: [
        {
          id: 'n1',
          type: 'term',
          label: 'Start',
          x: 100,
          y: 120,
          who: 'Analyst',
          note: 'Initial step',
          child: null,
          link: null,
        },
        {
          id: 'n2',
          type: 'step',
          label: 'Process',
          x: 340,
          y: 120,
          who: '',
          note: '',
          child: null,
          link: null,
        },
      ],
      edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'next' }],
    },
  };
}

function makeV3Workspace() {
  return {
    version: 3,
    businessFunctions: [
      {
        id: 'fn1',
        name: 'Lab Operations',
        owner: 'Lab Lead',
        description: 'Core function',
        areas: [
          {
            id: 'ar1',
            name: 'Intake',
            workstreams: [
              {
                id: 'ws1',
                name: 'Sample Logging',
                chart: {
                  title: 'Sample Logging',
                  root: {
                    nodes: [{ id: 's1', type: 'term', label: 'Receive', x: 100, y: 100 }],
                    edges: [],
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('LocalStorageAdapter', () => {
  it('defines exact v4.11 storage keys', () => {
    expect(STORAGE_KEYS.KEY).toBe('flowcharticus-unified-v4');
    expect(STORAGE_KEYS.WORKSPACE_KEY).toBe('flowcharticus-workspace-v3');
    expect(STORAGE_KEYS.LEGACY_KEY).toBe('layered-flowchart-v2');
    expect(STORAGE_KEYS.BACKUP_KEY).toBe('flowcharticus-unified-v4-unreadable-backup');
    expect(STORAGE_KEYS.PANEL_KEY).toBe('flowcharticus-panels');
    expect(STORAGE_KEYS.THEME_KEY).toBe('flowcharticus-theme');
  });

  it('returns null document when storage is empty or unavailable', () => {
    const emptyAdapter = new LocalStorageAdapter(new FakeKeyValueStore());
    expect(emptyAdapter.load(createSequenceIds())).toEqual({ document: null });

    const nullAdapter = new LocalStorageAdapter(null);
    expect(nullAdapter.load(createSequenceIds())).toEqual({ document: null });
  });

  it('loads and normalizes a valid v4 document without warnings', () => {
    const store = new FakeKeyValueStore({
      [STORAGE_KEYS.KEY]: JSON.stringify(makeV4Doc('Valid v4')),
    });
    const adapter = new LocalStorageAdapter(store);

    const result = adapter.load(createSequenceIds());
    expect(result.warning).toBeUndefined();
    expect(result.document?.title).toBe('Valid v4');
    expect(result.document?.root.nodes).toHaveLength(2);
    expect(result.document?.root.edges).toHaveLength(1);
    expect(store.rawGet(STORAGE_KEYS.BACKUP_KEY)).toBeUndefined();
  });

  it('preserves raw corrupted v4 data in BACKUP_KEY with exact warning message', () => {
    const corrupted = '{not valid json!!!';
    const store = new FakeKeyValueStore({
      [STORAGE_KEYS.KEY]: corrupted,
    });
    const adapter = new LocalStorageAdapter(store);

    const result = adapter.load(createSequenceIds());
    expect(result.document).toBeNull();
    expect(result.warning).toBe(
      'Your saved chart could not be read. The raw data was kept in this browser as "flowcharticus-unified-v4-unreadable-backup".',
    );
    expect(store.rawGet(STORAGE_KEYS.BACKUP_KEY)).toBe(corrupted);
  });

  it('preserves structurally invalid v4 data in BACKUP_KEY', () => {
    const invalidShape = JSON.stringify({ title: 'Broken', root: 'not-a-layer' });
    const store = new FakeKeyValueStore({
      [STORAGE_KEYS.KEY]: invalidShape,
    });
    const adapter = new LocalStorageAdapter(store);

    const result = adapter.load(createSequenceIds());
    expect(result.document).toBeNull();
    expect(result.warning).toBe(
      'Your saved chart could not be read. The raw data was kept in this browser as "flowcharticus-unified-v4-unreadable-backup".',
    );
    expect(store.rawGet(STORAGE_KEYS.BACKUP_KEY)).toBe(invalidShape);
  });

  it('returns recovery warning when corrupted v4 backup write fails', () => {
    const store = new FakeKeyValueStore(
      { [STORAGE_KEYS.KEY]: '{corrupted' },
      { throwOnSet: [STORAGE_KEYS.BACKUP_KEY] },
    );
    const adapter = new LocalStorageAdapter(store);

    const result = adapter.load(createSequenceIds());
    expect(result.document).toBeNull();
    expect(result.warning).toBe(
      'Your saved chart could not be read and could not be backed up. Do not edit; ask for help recovering it.',
    );
  });

  it('falls back to v3 workspace migration when v4 key is absent', () => {
    const store = new FakeKeyValueStore({
      [STORAGE_KEYS.WORKSPACE_KEY]: JSON.stringify(makeV3Workspace()),
    });
    const adapter = new LocalStorageAdapter(store);

    const result = adapter.load(createSequenceIds());
    expect(result.warning).toBeUndefined();
    expect(result.document?.title).toBe('Flow~Charticus');
    expect(result.document?.root.nodes[0]?.label).toBe('Lab Operations');
    expect(result.document?.root.nodes[0]?.child?.nodes[0]?.label).toBe('Intake');
  });

  it('preserves corrupted v4 backup warning even when falling back to v3 workspace', () => {
    const corrupted = '{"broken": true}';
    const store = new FakeKeyValueStore({
      [STORAGE_KEYS.KEY]: corrupted,
      [STORAGE_KEYS.WORKSPACE_KEY]: JSON.stringify(makeV3Workspace()),
    });
    const adapter = new LocalStorageAdapter(store);

    const result = adapter.load(createSequenceIds());
    expect(result.document?.title).toBe('Flow~Charticus');
    expect(result.warning).toBe(
      'Your saved chart could not be read. The raw data was kept in this browser as "flowcharticus-unified-v4-unreadable-backup".',
    );
    expect(store.rawGet(STORAGE_KEYS.BACKUP_KEY)).toBe(corrupted);
  });

  it('falls back to v2 legacy document when v4 and v3 are absent', () => {
    const legacyDoc = makeV4Doc('Legacy v2 Chart');
    const store = new FakeKeyValueStore({
      [STORAGE_KEYS.LEGACY_KEY]: JSON.stringify(legacyDoc),
    });
    const adapter = new LocalStorageAdapter(store);

    const result = adapter.load(createSequenceIds());
    expect(result.warning).toBeUndefined();
    expect(result.document?.title).toBe('Legacy v2 Chart');
    expect(result.document?.root.nodes).toHaveLength(2);
  });

  it('saves serialized v4 document and returns ok: true', () => {
    const store = new FakeKeyValueStore();
    const adapter = new LocalStorageAdapter(store);
    const doc = makeV4Doc('Saved v4');

    const saveResult = adapter.save(doc);
    expect(saveResult).toEqual({ ok: true });

    const raw = store.rawGet(STORAGE_KEYS.KEY);
    expect(raw).toBeDefined();
    expect(adapter.load(createSequenceIds())).toEqual({ document: doc });
  });

  it('returns ok: false with error when save throws a quota error or store is null', () => {
    const quotaStore = new FakeKeyValueStore({}, { throwOnSet: [STORAGE_KEYS.KEY] });
    const quotaAdapter = new LocalStorageAdapter(quotaStore);
    const quotaResult = quotaAdapter.save(makeV4Doc());

    expect(quotaResult.ok).toBe(false);
    expect(quotaResult.error).toBe(
      'Could not save to this browser. Download a JSON backup from Save / load.',
    );

    const nullAdapter = new LocalStorageAdapter(null);
    const nullResult = nullAdapter.save(makeV4Doc());
    expect(nullResult.ok).toBe(false);
    expect(nullResult.error).toBeTruthy();
  });

  it('loads and saves panel preferences safely', () => {
    const store = new FakeKeyValueStore();
    const adapter = new LocalStorageAdapter(store);

    expect(adapter.loadPanelPrefs()).toEqual({ outline: true, side: true });

    adapter.savePanelPrefs({ outline: false, side: true });
    expect(store.rawGet(STORAGE_KEYS.PANEL_KEY)).toBe('{"outline":false,"side":true}');
    expect(adapter.loadPanelPrefs()).toEqual({ outline: false, side: true });

    const badStore = new FakeKeyValueStore({
      [STORAGE_KEYS.PANEL_KEY]: '{invalid-json',
    });
    expect(new LocalStorageAdapter(badStore).loadPanelPrefs()).toEqual({
      outline: true,
      side: true,
    });

    const throwingStore = new FakeKeyValueStore(
      {},
      { throwOnGet: [STORAGE_KEYS.PANEL_KEY], throwOnSet: [STORAGE_KEYS.PANEL_KEY] },
    );
    const throwingAdapter = new LocalStorageAdapter(throwingStore);
    expect(() => throwingAdapter.savePanelPrefs({ outline: false, side: false })).not.toThrow();
    expect(throwingAdapter.loadPanelPrefs()).toEqual({ outline: true, side: true });
  });

  it('loads and saves theme safely', () => {
    const store = new FakeKeyValueStore();
    const adapter = new LocalStorageAdapter(store);

    expect(adapter.loadTheme()).toBeNull();

    adapter.saveTheme('dark');
    expect(store.rawGet(STORAGE_KEYS.THEME_KEY)).toBe('dark');
    expect(adapter.loadTheme()).toBe('dark');

    adapter.saveTheme('light');
    expect(adapter.loadTheme()).toBe('light');

    const invalidStore = new FakeKeyValueStore({
      [STORAGE_KEYS.THEME_KEY]: 'sepia',
    });
    expect(new LocalStorageAdapter(invalidStore).loadTheme()).toBeNull();

    const throwingStore = new FakeKeyValueStore(
      {},
      { throwOnGet: [STORAGE_KEYS.THEME_KEY], throwOnSet: [STORAGE_KEYS.THEME_KEY] },
    );
    const throwingAdapter = new LocalStorageAdapter(throwingStore);
    expect(() => throwingAdapter.saveTheme('dark')).not.toThrow();
    expect(throwingAdapter.loadTheme()).toBeNull();
  });
});
