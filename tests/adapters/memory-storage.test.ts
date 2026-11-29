import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/adapters/storage/memory-storage.js';
import type { FlowDocument, IdGenerator } from '../../src/domain/types.js';

function createStubIds(): IdGenerator {
  let count = 1;
  return {
    nextId(prefix = 'id'): string {
      const id = `${prefix}${count}`;
      count += 1;
      return id;
    },
  };
}

function makeDoc(title = 'Test Chart'): FlowDocument {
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
          who: '',
          note: '',
          child: null,
          link: null,
        },
      ],
      edges: [],
    },
  };
}

describe('InMemoryStorageAdapter', () => {
  it('defaults to null document, visible panels, and null theme', () => {
    const storage = new InMemoryStorageAdapter();
    const ids = createStubIds();

    expect(storage.load(ids)).toEqual({ document: null });
    expect(storage.loadPanelPrefs()).toEqual({ outline: true, side: true });
    expect(storage.loadTheme()).toBeNull();
  });

  it('supports optional initial document, panel prefs, theme, and warning', () => {
    const initialDoc = makeDoc('Initial');
    const storage = new InMemoryStorageAdapter({
      initialDocument: initialDoc,
      panelPrefs: { outline: false, side: true },
      theme: 'dark',
      warning: 'Recovered from backup',
    });

    expect(storage.load(createStubIds())).toEqual({
      document: initialDoc,
      warning: 'Recovered from backup',
    });
    expect(storage.loadPanelPrefs()).toEqual({ outline: false, side: true });
    expect(storage.loadTheme()).toBe('dark');
  });

  it('saves and loads documents', () => {
    const storage = new InMemoryStorageAdapter();
    const doc = makeDoc('Saved Flow');

    const result = storage.save(doc);
    expect(result).toEqual({ ok: true });
    expect(storage.load(createStubIds())).toEqual({ document: doc });
  });

  it('simulates save failure once when failNextSave is true and preserves prior document', () => {
    const initialDoc = makeDoc('Existing');
    const storage = new InMemoryStorageAdapter({
      initialDocument: initialDoc,
      failNextSave: true,
    });

    const failed = storage.save(makeDoc('Should Not Persist'));
    expect(failed.ok).toBe(false);
    expect(failed.error).toBeTruthy();
    expect(storage.load(createStubIds()).document).toEqual(initialDoc);
    expect(storage.failNextSave).toBe(false);

    const retry = storage.save(makeDoc('Updated'));
    expect(retry).toEqual({ ok: true });
    expect(storage.load(createStubIds()).document?.title).toBe('Updated');
  });

  it('allows toggling failNextSave dynamically', () => {
    const storage = new InMemoryStorageAdapter();
    storage.save(makeDoc('First'));

    storage.failNextSave = true;
    const failed = storage.save(makeDoc('Second'));
    expect(failed.ok).toBe(false);
    expect(storage.load(createStubIds()).document?.title).toBe('First');
  });

  it('persists panel preferences and returns defensive copies', () => {
    const storage = new InMemoryStorageAdapter();
    storage.savePanelPrefs({ outline: false, side: false });

    const loaded = storage.loadPanelPrefs();
    expect(loaded).toEqual({ outline: false, side: false });

    loaded.outline = true;
    expect(storage.loadPanelPrefs()).toEqual({ outline: false, side: false });
  });

  it('persists color theme', () => {
    const storage = new InMemoryStorageAdapter();
    storage.saveTheme('light');
    expect(storage.loadTheme()).toBe('light');

    storage.saveTheme('dark');
    expect(storage.loadTheme()).toBe('dark');
  });
});
