import { describe, expect, it } from 'vitest';
import {
  LocalPreferencesAdapter,
  STORAGE_KEYS,
  type KeyValueStore,
} from '../../src/adapters/storage/local-preferences.js';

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

describe('LocalPreferencesAdapter', () => {
  it('defines exact storage keys', () => {
    expect(STORAGE_KEYS).toEqual({
      PANEL_KEY: 'flowcharticus-panels',
      THEME_KEY: 'flowcharticus-theme',
      LAYOUT_KEY: 'flowcharticus-layout',
      BACKGROUND_KEY: 'flowcharticus-background',
    });
  });

  it('falls back to defaults when storage is unavailable', () => {
    const adapter = new LocalPreferencesAdapter(null);
    expect(adapter.loadPanelPrefs()).toEqual({ outline: true, side: true });
    expect(adapter.loadTheme()).toBeNull();
    expect(() => adapter.saveTheme('dark')).not.toThrow();
    expect(() => adapter.savePanelPrefs({ outline: false, side: false })).not.toThrow();
  });

  it('loads and saves panel preferences safely', () => {
    const store = new FakeKeyValueStore();
    const adapter = new LocalPreferencesAdapter(store);

    expect(adapter.loadPanelPrefs()).toEqual({ outline: true, side: true });

    adapter.savePanelPrefs({ outline: false, side: true });
    expect(store.rawGet(STORAGE_KEYS.PANEL_KEY)).toBe('{"outline":false,"side":true}');
    expect(adapter.loadPanelPrefs()).toEqual({ outline: false, side: true });

    const badStore = new FakeKeyValueStore({
      [STORAGE_KEYS.PANEL_KEY]: '{invalid-json',
    });
    expect(new LocalPreferencesAdapter(badStore).loadPanelPrefs()).toEqual({
      outline: true,
      side: true,
    });

    const throwingStore = new FakeKeyValueStore(
      {},
      { throwOnGet: [STORAGE_KEYS.PANEL_KEY], throwOnSet: [STORAGE_KEYS.PANEL_KEY] },
    );
    const throwingAdapter = new LocalPreferencesAdapter(throwingStore);
    expect(() => throwingAdapter.savePanelPrefs({ outline: false, side: false })).not.toThrow();
    expect(throwingAdapter.loadPanelPrefs()).toEqual({ outline: true, side: true });
  });

  it('loads and saves theme safely', () => {
    const store = new FakeKeyValueStore();
    const adapter = new LocalPreferencesAdapter(store);

    expect(adapter.loadTheme()).toBeNull();

    adapter.saveTheme('dark');
    expect(store.rawGet(STORAGE_KEYS.THEME_KEY)).toBe('dark');
    expect(adapter.loadTheme()).toBe('dark');

    adapter.saveTheme('light');
    expect(adapter.loadTheme()).toBe('light');

    const invalidStore = new FakeKeyValueStore({
      [STORAGE_KEYS.THEME_KEY]: 'neon',
    });
    expect(new LocalPreferencesAdapter(invalidStore).loadTheme()).toBeNull();

    const throwingStore = new FakeKeyValueStore(
      {},
      { throwOnGet: [STORAGE_KEYS.THEME_KEY], throwOnSet: [STORAGE_KEYS.THEME_KEY] },
    );
    const throwingAdapter = new LocalPreferencesAdapter(throwingStore);
    expect(() => throwingAdapter.saveTheme('dark')).not.toThrow();
    expect(throwingAdapter.loadTheme()).toBeNull();
  });
});

describe('Sym settings', () => {
  function adapter(initial?: string) {
    const values = new Map<string, string>();
    if (initial !== undefined) values.set(STORAGE_KEYS.LAYOUT_KEY, initial);
    return new LocalPreferencesAdapter({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
    });
  }

  it('round trips, and ignores anything unreadable', () => {
    const settings = {
      style: 'radial',
      across: 40,
      along: 20,
      ring: 60,
      turn: 3,
      flip: true,
    } as const;
    const preferences = adapter();
    expect(preferences.loadLayout()).toBeNull();
    preferences.saveLayout(settings);
    expect(preferences.loadLayout()).toEqual(settings);
    expect(adapter('not json').loadLayout()).toBeNull();
    expect(adapter('{"style":"nope"}').loadLayout()).toBeNull();
    expect(adapter('{"style":"radial","ring":"big"}').loadLayout()?.ring).toBe(0);
  });
});

describe('background preferences', () => {
  it('round-trips, falls back for invalid values and survives storage that fails', () => {
    const saved = new Map<string, string>();
    const prefs = new LocalPreferencesAdapter({
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => void saved.set(key, value),
    });
    const standard = { stars: true, speed: 100, brightness: 100, twinkle: true };
    expect(prefs.loadBackground()).toEqual(standard);
    const chosen = { stars: false, speed: 200, brightness: 40, twinkle: false };
    prefs.saveBackground(chosen);
    expect(prefs.loadBackground()).toEqual(chosen);

    for (const bad of ['nonsense', 'null', '{"speed":-1,"stars":"no"}']) {
      saved.set(STORAGE_KEYS.BACKGROUND_KEY, bad);
      expect(prefs.loadBackground()).toEqual(standard);
    }

    const broken = new LocalPreferencesAdapter({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => broken.saveBackground(chosen)).not.toThrow();
    expect(broken.loadBackground()).toEqual(standard);
    expect(new LocalPreferencesAdapter(null).loadBackground()).toEqual(standard);
  });
});
