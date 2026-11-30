import { describe, expect, it } from 'vitest';
import { InMemoryPreferencesAdapter } from '../../src/adapters/storage/memory-preferences.js';

describe('InMemoryPreferencesAdapter', () => {
  it('defaults to visible panels and no theme', () => {
    const preferences = new InMemoryPreferencesAdapter();
    expect(preferences.loadPanelPrefs()).toEqual({ outline: true, side: true });
    expect(preferences.loadTheme()).toBeNull();
  });

  it('persists preferences and returns defensive copies', () => {
    const preferences = new InMemoryPreferencesAdapter();
    preferences.savePanelPrefs({ outline: false, side: false });
    preferences.saveTheme('dark');

    const loaded = preferences.loadPanelPrefs();
    loaded.outline = true;
    expect(preferences.loadPanelPrefs()).toEqual({ outline: false, side: false });
    expect(preferences.loadTheme()).toBe('dark');
  });
});
