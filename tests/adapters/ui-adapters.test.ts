// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ClockPort,
  FullscreenPort,
  MotionPreferencePort,
  ThemePreference,
} from '../../src/adapters/ui-ports.js';
import { AppStore } from '../../src/application/store.js';
import { SequenceIdGenerator } from '../../src/adapters/browser/browser-ports.js';
import {
  InMemoryChartFile,
  InMemoryChartFiles,
} from '../../src/adapters/storage/memory-chart-files.js';
import { InMemoryPreferencesAdapter } from '../../src/adapters/storage/memory-preferences.js';
import { AppShell } from '../../src/adapters/ui/app-shell.js';
import { BrowserDialogAdapter } from '../../src/adapters/ui/dialog-adapter.js';
import { armConfirmButton, escapeHtml, requireElement } from '../../src/adapters/ui/dom-utils.js';
import { ToastController } from '../../src/adapters/ui/toast.js';
import { createSeedDocument, serializeDocument } from '../../src/domain/codec.js';
import { defaultNodeRegistry } from '../../src/domain/node-registry.js';

class FakeClock implements ClockPort {
  private currentTime = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { readonly fireAt: number; readonly fn: () => void }>();

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { fireAt: this.currentTime + ms, fn });
    return id;
  }

  clearTimeout(id: number): void {
    this.timers.delete(id);
  }

  advanceBy(ms: number): void {
    this.currentTime += ms;
    const ready = Array.from(this.timers.entries())
      .filter(([, timer]) => timer.fireAt <= this.currentTime)
      .sort((a, b) => a[1].fireAt - b[1].fireAt);
    for (const [id, timer] of ready) {
      if (this.timers.has(id)) {
        this.timers.delete(id);
        timer.fn();
      }
    }
  }
}

interface TestHarness {
  readonly preferences: InMemoryPreferencesAdapter;
  readonly files: InMemoryChartFiles;
  readonly file: InMemoryChartFile;
  /** Starts the app and opens the chart file from the start screen. */
  readonly open: () => Promise<void>;
  readonly clock: FakeClock;
  readonly store: AppStore;
  readonly shell: AppShell;
  readonly fullscreen: FullscreenPort;
}

function loadBodyHtmlFromIndex(): string {
  const html = readFileSync('index.html', 'utf8');
  const match = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (!match?.[1]) {
    throw new Error('Could not extract <body> from index.html');
  }
  return match[1].replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
}

const INDEX_BODY_HTML = loadBodyHtmlFromIndex();

function makeRect(left = 0, top = 0, width = 800, height = 600): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

function createPointerEvent(
  type: string,
  init: {
    clientX?: number;
    clientY?: number;
    button?: number;
    pointerType?: string;
  } = {},
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(event, 'pointerType', {
    value: init.pointerType ?? 'mouse',
    configurable: true,
  });
  return event;
}

function createHarness(
  options: {
    prefersReducedMotion?: boolean;
    theme?: ThemePreference;
    panelPrefs?: { outline: boolean; side: boolean };
  } = {},
): TestHarness {
  const ids = new SequenceIdGenerator();
  const file = new InMemoryChartFile(
    'lab.json',
    serializeDocument(createSeedDocument(new SequenceIdGenerator())),
  );
  const files = new InMemoryChartFiles();
  files.nextOpen = file;
  const preferences = new InMemoryPreferencesAdapter({
    ...(options.theme ? { theme: options.theme } : {}),
    ...(options.panelPrefs ? { panelPrefs: options.panelPrefs } : {}),
  });
  const clock = new FakeClock();
  const motion: MotionPreferencePort = {
    prefersReducedMotion: () => options.prefersReducedMotion ?? true,
  };
  let isFullscreen = false;
  let fullscreenListener = (): void => {};
  const fullscreen: FullscreenPort = {
    isSupported: () => true,
    isActive: () => isFullscreen,
    async toggle() {
      isFullscreen = !isFullscreen;
      fullscreenListener();
    },
    onChange: (listener) => {
      fullscreenListener = listener;
    },
  };
  const store = new AppStore({ files, ids, registry: defaultNodeRegistry });
  const shell = new AppShell({
    doc: document,
    store,
    preferences,
    dialog: new BrowserDialogAdapter(document),
    clock,
    motion,
    fullscreen,
    registry: defaultNodeRegistry,
  });
  const open = async () => {
    shell.start();
    queryRequired<HTMLButtonElement>('#start-open').click();
    await vi.waitFor(() => {
      expect(queryRequired<HTMLElement>('#start').hidden).toBe(true);
    });
  };
  return {
    preferences,
    files,
    file,
    open,
    clock,
    store,
    shell,
    fullscreen,
  };
}

function queryRequired<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) {
    throw new Error(`Expected element matching "${selector}"`);
  }
  return el;
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function pressKey(
  key: string,
  options: {
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    target?: EventTarget;
  } = {},
): void {
  const event = new KeyboardEvent('keydown', {
    key,
    ctrlKey: options.ctrlKey ?? false,
    metaKey: options.metaKey ?? false,
    shiftKey: options.shiftKey ?? false,
    altKey: options.altKey ?? false,
    bubbles: true,
    cancelable: true,
  });
  (options.target ?? document.body).dispatchEvent(event);
}

describe('UI adapters integration (jsdom)', () => {
  const registeredWindowListeners: Array<{
    readonly type: string;
    readonly listener: EventListenerOrEventListenerObject;
    readonly options: boolean | AddEventListenerOptions | undefined;
  }> = [];
  const origWindowAdd = window.addEventListener.bind(window);
  const origWindowRemove = window.removeEventListener.bind(window);

  beforeAll(() => {
    if (typeof globalThis.CSS === 'undefined') {
      Object.defineProperty(globalThis, 'CSS', {
        value: { escape: (value: string) => value },
        configurable: true,
        writable: true,
      });
    } else if (typeof globalThis.CSS.escape !== 'function') {
      globalThis.CSS.escape = (value: string) => value;
    }

    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
      cb(0);
      return 1;
    });

    if (typeof SVGSVGElement !== 'undefined') {
      SVGSVGElement.prototype.getBoundingClientRect = () => makeRect(0, 0, 800, 600);
    }
  });

  beforeEach(() => {
    document.body.innerHTML = INDEX_BODY_HTML;
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.outline;
    delete document.documentElement.dataset.side;
    delete document.body.dataset.mode;

    window.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      registeredWindowListeners.push({ type, listener, options });
      origWindowAdd(type, listener, options);
    }) as typeof window.addEventListener;
  });

  afterEach(() => {
    window.addEventListener = origWindowAdd;
    for (const entry of registeredWindowListeners.splice(0)) {
      origWindowRemove(entry.type, entry.listener, entry.options);
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('1. AppShell.start() bootstrap and initial render', () => {
    it('boots into present mode, builds toolbar from NodeTypeRegistry, and renders outline, crumbs, SVG, and sidebar overview', async () => {
      const { open, store } = createHarness();
      await open();

      expect(store.getState().mode).toBe('present');
      expect(document.body.dataset.mode).toBe('present');
      expect(queryRequired('#m-present').getAttribute('aria-pressed')).toBe('true');
      expect(queryRequired('#m-edit').getAttribute('aria-pressed')).toBe('false');
      expect(document.getElementById('splash')).toBeNull();

      const toolbarButtons = Array.from(
        document.querySelectorAll<HTMLElement>('#toolbar [data-add]'),
      );
      expect(toolbarButtons.map((btn) => btn.dataset.add)).toEqual(
        defaultNodeRegistry.list().map((spec) => spec.id),
      );

      expect(document.querySelectorAll('#outline .tree-row').length).toBeGreaterThan(1);
      expect(queryRequired('#crumbs').textContent).toContain('Example: sample lifecycle');
      expect(document.querySelectorAll('#svg .node').length).toBe(8);
      expect(document.querySelectorAll('#svg .edge').length).toBe(8);

      // A step starts highlighted for the keyboard; clearing it shows the chart overview
      expect(document.querySelector('#svg .node.sel')).not.toBeNull();
      store.select(null);
      const sideText = queryRequired('#side').textContent ?? '';
      expect(sideText).toContain('This chart');
      expect(sideText).toContain('Example: sample lifecycle');
      expect(sideText).toContain('8');
    });
  });

  describe('2. Mode switching and adding nodes from toolbar', () => {
    it('switches between edit and present modes and adds a step via toolbar button', async () => {
      const { open, store } = createHarness();
      await open();

      queryRequired<HTMLButtonElement>('#m-edit').click();
      expect(store.getState().mode).toBe('edit');
      expect(document.body.dataset.mode).toBe('edit');
      expect(queryRequired('#m-edit').getAttribute('aria-pressed')).toBe('true');

      const initialCount = document.querySelectorAll('#svg .node').length;
      queryRequired<HTMLButtonElement>('#toolbar [data-add="step"]').click();

      expect(document.querySelectorAll('#svg .node').length).toBe(initialCount + 1);
      expect(store.getState().selection?.kind).toBe('node');

      const labelField = queryRequired<HTMLTextAreaElement>('#f-label');
      expect(document.activeElement).toBe(labelField);
      expect(queryRequired<HTMLSelectElement>('#f-type').value).toBe('step');
      expect(queryRequired<HTMLInputElement>('#f-who')).toBeInstanceOf(HTMLInputElement);
      expect(queryRequired<HTMLTextAreaElement>('#f-note')).toBeInstanceOf(HTMLTextAreaElement);

      queryRequired<HTMLButtonElement>('#m-present').click();
      expect(store.getState().mode).toBe('present');
      expect(document.getElementById('f-label')).toBeNull();
      expect(queryRequired('#side .kicker').textContent).toBe('Step');
    });
  });

  describe('3. Editing node fields, chart title, and undo/redo', () => {
    it('updates node properties and document title, keeps sidebar mounted while typing, and supports undo/redo', async () => {
      const { open, store } = createHarness();
      await open();
      queryRequired<HTMLButtonElement>('#m-edit').click();

      const undoBtn = queryRequired<HTMLButtonElement>('#undo');
      const redoBtn = queryRequired<HTMLButtonElement>('#redo');
      expect(undoBtn.disabled).toBe(true);
      expect(redoBtn.disabled).toBe(true);

      queryRequired<HTMLButtonElement>('#toolbar [data-add="step"]').click();
      const createdId = store.getState().selection?.id;
      expect(createdId).toBeDefined();

      const labelEl = queryRequired<HTMLTextAreaElement>('#f-label');
      labelEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      setInputValue(labelEl, 'Centrifuge sample');
      expect(document.getElementById('f-label')).toBe(labelEl);

      const whoEl = queryRequired<HTMLInputElement>('#f-who');
      whoEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      setInputValue(whoEl, 'Senior Chemist');

      const noteEl = queryRequired<HTMLTextAreaElement>('#f-note');
      noteEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      setInputValue(noteEl, 'Spin at 3000 RPM for 5 minutes.');

      const typeEl = queryRequired<HTMLSelectElement>('#f-type');
      typeEl.value = 'dec';
      typeEl.dispatchEvent(new Event('change', { bubbles: true }));
      noteEl.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

      const nodeGroup = queryRequired<SVGGElement>(`#svg .node[data-id="${createdId}"]`);
      expect(nodeGroup.classList.contains('t-dec')).toBe(true);
      const wrappedLabel = Array.from(nodeGroup.querySelectorAll('.label tspan'))
        .map((el) => el.textContent ?? '')
        .join(' ');
      expect(wrappedLabel).toBe('Centrifuge sample');
      expect(nodeGroup.textContent).toContain('Senior Chemist');
      expect(nodeGroup.querySelector('.info')).not.toBeNull();

      store.dispatch({ type: 'RENAME_LAYER', path: [], name: 'Lab Workflow v5' });

      expect(store.getState().doc.title).toBe('Lab Workflow v5');
      expect(queryRequired('#outline').textContent).toContain('Lab Workflow v5');

      expect(undoBtn.disabled).toBe(false);
      undoBtn.click();
      expect(store.getState().doc.title).toBe('Example: sample lifecycle');
      expect(redoBtn.disabled).toBe(false);

      redoBtn.click();
      expect(store.getState().doc.title).toBe('Lab Workflow v5');
    });
  });

  it('opens one top bar menu at a time and applies background settings', async () => {
    const { open, preferences } = createHarness();
    await open();
    const file = queryRequired<HTMLElement>('#file-menu');
    const view = queryRequired<HTMLElement>('#view-menu');
    const button = (id: string) => queryRequired<HTMLButtonElement>(id);

    button('#file-menu-btn').click();
    expect(file.hidden).toBe(false);
    button('#view-menu-btn').click();
    expect([file.hidden, view.hidden]).toEqual([true, false]);

    const speed = queryRequired<HTMLInputElement>('#star-speed');
    speed.value = '200';
    speed.dispatchEvent(new Event('input', { bubbles: true }));
    expect(preferences.loadBackground().speed).toBe(200);
    button('#stars-reset').click();
    expect(preferences.loadBackground().speed).toBe(100);
    expect(view.hidden).toBe(false);

    pressKey('Escape');
    expect(view.hidden).toBe(true);
    button('#view-menu-btn').click();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(view.hidden).toBe(true);
  });

  describe('4. Edge selection, label editing, flipping, and deletion', () => {
    it('selects an edge, edits its label, flips its direction, and deletes it', async () => {
      const { open, store } = createHarness();
      await open();
      queryRequired<HTMLButtonElement>('#m-edit').click();

      const firstEdge = queryRequired<SVGGElement>('#svg .edge[data-from="n1"][data-to="n2"]');
      const edgeId = firstEdge.dataset.id ?? '';
      firstEdge.dispatchEvent(createPointerEvent('pointerdown'));

      expect(store.getState().selection).toEqual({ kind: 'edge', id: edgeId });

      const edgeLabelInput = queryRequired<HTMLInputElement>('#e-label');
      edgeLabelInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      setInputValue(edgeLabelInput, 'Logged');
      edgeLabelInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      expect(queryRequired(`#svg .edge[data-id="${edgeId}"] .elabel`).textContent).toBe('Logged');

      queryRequired<HTMLButtonElement>('#side [data-act="flip"]').click();
      const flippedEl = queryRequired<SVGGElement>(`#svg .edge[data-id="${edgeId}"]`);
      expect(flippedEl.dataset.from).toBe('n2');
      expect(flippedEl.dataset.to).toBe('n1');

      const side = queryRequired<HTMLSelectElement>('#e-from-side');
      side.value = 'top';
      side.dispatchEvent(new Event('change', { bubbles: true }));
      expect(store.findConnection(edgeId)?.fromSide).toBe('top');

      const line = () => queryRequired(`#svg .edge[data-id="${edgeId}"] .line`).getAttribute('d');
      const before = line();
      queryRequired('#svg .bend[data-end="from"]').dispatchEvent(
        createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }),
      );
      window.dispatchEvent(createPointerEvent('pointermove', { clientX: 160, clientY: 220 }));
      expect(line()).not.toBe(before);
      expect(store.findConnection(edgeId)?.curve).toBeUndefined();
      window.dispatchEvent(createPointerEvent('pointerup', { clientX: 160, clientY: 220 }));
      expect(store.findConnection(edgeId)?.curve).toBeDefined();
      expect(store.getState().selection).toEqual({ kind: 'edge', id: edgeId });

      queryRequired<HTMLButtonElement>('#side [data-act="reset-curve"]').click();
      expect(store.findConnection(edgeId)?.curve).toBeUndefined();

      queryRequired('#svg .bend').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(store.findConnection(edgeId)).not.toHaveProperty('fromSide');

      queryRequired<HTMLButtonElement>('#side [data-act="del-edge"]').click();
      expect(document.querySelector(`#svg .edge[data-id="${edgeId}"]`)).toBeNull();
      expect(store.getState().selection).toBeNull();
    });
  });

  describe('Panel slide', () => {
    it('marks a panel as sliding for the length of the transition, even if re-toggled', async () => {
      const { open, clock } = createHarness({ prefersReducedMotion: false });
      await open();
      const root = document.documentElement;
      // The shared stub runs frames instantly, which would never let a frame loop yield
      vi.stubGlobal('requestAnimationFrame', () => 1);
      const chevron = queryRequired<HTMLButtonElement>('#edge-side');

      chevron.click();
      expect(root.hasAttribute('data-sliding-side')).toBe(true);
      clock.advanceBy(100);
      chevron.click();
      clock.advanceBy(200);
      expect(root.hasAttribute('data-sliding-side')).toBe(true);
      clock.advanceBy(40);
      expect(root.hasAttribute('data-sliding-side')).toBe(false);
      expect(root.dataset.side).toBeUndefined();
    });
  });

  describe('Present mode keyboard navigation', () => {
    it('highlights a step, moves with arrows, enters and leaves sub-flows, and ignores edit mode', async () => {
      const { open, store } = createHarness();
      await open();
      const selected = () => store.getState().selection?.id;
      const first = selected();
      expect(first).toBeDefined();

      const visited = new Set([first]);
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) {
        pressKey(key);
        visited.add(selected());
      }
      expect(visited.size).toBeGreaterThan(1);

      // Open a sub-flow, then Backspace returns with that step highlighted
      store.setMode('edit');
      const parentId = store.getCurrentLayer().layer.nodes[1]!.id;
      store.enterNode(parentId);
      store.navigateUp();
      store.setMode('present');
      store.select({ kind: 'node', id: parentId });
      pressKey('Enter');
      expect(store.getState().path).toEqual([parentId]);
      pressKey('Backspace');
      expect(store.getState().path).toEqual([]);
      expect(selected()).toBe(parentId);

      pressKey(' ');
      pressKey('f');
      pressKey('l');

      store.setMode('edit');
      store.select(null);
      pressKey('ArrowRight');
      expect(store.getState().selection).toBeNull();
    });
  });

  describe('Process model notes', () => {
    it('switches style without losing text and shows the four headings', async () => {
      const harness = createHarness();
      await harness.open();
      const { store } = harness;
      store.setMode('edit');
      const id = store.getCurrentLayer().layer.nodes[0]!.id;
      const node = () => store.getCurrentLayer().layer.nodes.find((n) => n.id === id)!;
      const badge = () => document.querySelector(`#svg .node[data-id="${id}"] .info`);
      const choose = (style: string): void =>
        queryRequired<HTMLButtonElement>(`#side [data-note-style="${style}"]`).click();

      store.select({ kind: 'node', id });
      setInputValue(queryRequired<HTMLTextAreaElement>('#f-note'), 'Plain text');
      choose('process');
      expect(document.querySelector('#f-note')).toBeNull();
      expect(badge()).toBeNull();

      setInputValue(queryRequired<HTMLTextAreaElement>('#f-inputs'), '<Sample>');
      setInputValue(queryRequired<HTMLTextAreaElement>('#f-controls'), 'SOP 12');
      expect(badge()!.classList.contains('process')).toBe(true);

      store.toggleNote(id);
      const card = queryRequired<HTMLElement>('#tips .tip');
      const texts = (selector: string) =>
        Array.from(card.querySelectorAll(selector), (el) => el.textContent);
      expect(texts('dt')).toEqual(['Inputs', 'Outputs', 'Resources', 'Controls']);
      expect(texts('dd')).toEqual(['<Sample>', '\u2014', '\u2014', 'SOP 12']);

      choose('info');
      expect(node().note).toBe('Plain text');
      expect(node()).not.toHaveProperty('noteStyle');
      expect(badge()!.classList.contains('process')).toBe(false);
      choose('process');
      expect(node().process!.inputs).toBe('<Sample>');

      store.setMode('present');
      store.select({ kind: 'node', id });
      expect(queryRequired('#side .process-notes').textContent).toContain('SOP 12');
      // Presenting never changes the chart, so Undo waits for edit mode
      pressKey('z', { ctrlKey: true });
      expect(node().noteStyle).toBe('process');
      store.setMode('edit');
      store.undo();
      expect(node()).not.toHaveProperty('noteStyle');
    });
  });

  describe('Undo steps from the details panel and the canvas', () => {
    it('makes one step of everything typed while a field has focus', async () => {
      const { open, store } = createHarness();
      await open();
      store.setMode('edit');
      const id = store.getCurrentLayer().layer.nodes[0]!.id;
      store.select({ kind: 'node', id });
      const steps = () => store['history'].undoStack.length;
      const typeInto = (values: string[]) => {
        const field = queryRequired<HTMLTextAreaElement>('#f-label');
        field.focus();
        field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        for (const value of values) setInputValue(field, value);
        field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      };

      typeInto([]);
      expect(steps()).toBe(0);
      typeInto(['A', 'Ab']);
      expect(steps()).toBe(1);
      typeInto(['Abc', 'Abcd']);
      expect(steps()).toBe(2);
      store.undo();
      expect(store.getCurrentLayer().layer.nodes[0]!.label).toBe('Ab');
    });

    it('makes one step of a drag', async () => {
      const { open, store } = createHarness();
      await open();
      store.setMode('edit');
      const before = store.getState().doc;
      const node = store.getCurrentLayer().layer.nodes[0]!;
      const view = store.getOrFitView({ width: 800, height: 600 });
      const at = { clientX: view.x + node.x * view.k, clientY: view.y + node.y * view.k };

      queryRequired(`#svg .node[data-id="${node.id}"]`).dispatchEvent(
        createPointerEvent('pointerdown', at),
      );
      for (const dy of [-60, -120]) {
        window.dispatchEvent(
          createPointerEvent('pointermove', { clientX: at.clientX, clientY: at.clientY + dy }),
        );
      }
      window.dispatchEvent(
        createPointerEvent('pointerup', { clientX: at.clientX, clientY: at.clientY - 120 }),
      );

      expect(store['history'].undoStack).toHaveLength(1);
      store.undo();
      expect(store.getState().doc).toEqual(before);
    });
  });

  describe('Corner buttons', () => {
    it('opens help, blocks shortcuts behind it and closes it', async () => {
      const harness = createHarness();
      await harness.open();
      const help = queryRequired<HTMLElement>('#help');
      const selection = harness.store.getState().selection;

      queryRequired<HTMLButtonElement>('#help-open').click();
      expect(help.hidden).toBe(false);
      pressKey('ArrowRight');
      expect(harness.store.getState().selection).toEqual(selection);

      pressKey('Escape');
      expect(help.hidden).toBe(true);
      queryRequired<HTMLButtonElement>('#help-open').click();
      queryRequired<HTMLButtonElement>('#help-close').click();
      expect(help.hidden).toBe(true);
      queryRequired<HTMLButtonElement>('#help-open').click();
      help.click();
      expect(help.hidden).toBe(true);
    });

    it('toggles full screen', async () => {
      const harness = createHarness();
      await harness.open();
      const button = queryRequired<HTMLButtonElement>('#fullscreen');

      button.click();
      expect(harness.fullscreen.isActive()).toBe(true);
      expect(button.getAttribute('aria-pressed')).toBe('true');
      button.click();
      expect(button.getAttribute('aria-pressed')).toBe('false');
    });
  });

  describe('Copy and paste', () => {
    const press = (key: string): void => {
      const init = { key, ctrlKey: true, bubbles: true, cancelable: true };
      document.body.dispatchEvent(new KeyboardEvent('keydown', init));
    };

    it('works from the keyboard and from the details panel', async () => {
      const harness = createHarness();
      await harness.open();
      const { store } = harness;
      store.setMode('edit');
      const count = (): number => store.getCurrentLayer().layer.nodes.length;
      const before = count();
      const button = (act: string): HTMLButtonElement =>
        document.querySelector<HTMLButtonElement>(`#side [data-act="${act}"]`)!;

      store.select({ kind: 'node', id: store.getCurrentLayer().layer.nodes[0]!.id });
      expect(button('paste').disabled).toBe(true);
      press('c');
      expect(button('paste').disabled).toBe(false);
      press('v');
      expect(count()).toBe(before + 1);

      button('cut').click();
      expect(count()).toBe(before);
      button('paste').click();
      expect(count()).toBe(before + 1);

      store.setMode('present');
      press('v');
      expect(count()).toBe(before + 1);
    });
  });

  describe('Several note cards', () => {
    it('stay open across steps and layers until they are closed', async () => {
      const { open, store } = createHarness();
      await open();
      const cards = () => document.querySelectorAll('#tips .tip');
      const noted = store.getCurrentLayer().layer.nodes.filter((node) => node.note.trim());
      expect(noted.length).toBeGreaterThan(1);

      for (const node of noted.slice(0, 2)) {
        store.select({ kind: 'node', id: node.id });
        pressKey(' ');
      }
      pressKey('ArrowRight');
      expect(cards()).toHaveLength(2);

      // Hidden on another layer, back again on return, and Escape does not close them
      store.setMode('edit');
      store.enterNode(noted[0]!.id);
      expect(cards()).toHaveLength(0);
      store.setMode('present');
      pressKey('Escape');
      expect(cards()).toHaveLength(2);

      store.select({ kind: 'node', id: noted[0]!.id });
      pressKey(' ');
      expect(cards()).toHaveLength(1);
    });
  });

  describe('5. Sub-flow creation, navigation, outline collapse/rename, and + Layer above', () => {
    it('opens sub-flows, navigates via crumbs and outline, collapses/renames layers, wraps in parent layer, and removes sub-flow', async () => {
      const { open, store } = createHarness();
      await open();
      queryRequired<HTMLButtonElement>('#m-edit').click();

      // Enter sub-flow via badge click on node n2
      queryRequired('#svg .node[data-id="n2"] .badge').dispatchEvent(
        createPointerEvent('pointerdown'),
      );
      expect(store.getState().path).toEqual(['n2']);
      expect(queryRequired('#crumbs').textContent).toContain('Reception and logging');

      // Enter nested sub-flow via sidebar [data-act="open"] on node a2
      queryRequired('#svg .node[data-id="a2"]').dispatchEvent(createPointerEvent('pointerdown'));
      queryRequired<HTMLButtonElement>('#side [data-act="open"]').click();
      expect(store.getState().path).toEqual(['n2', 'a2']);

      // Up one layer via #up
      queryRequired<HTMLButtonElement>('#up').click();
      expect(store.getState().path).toEqual(['n2']);

      // Breadcrumb root click via [data-depth="0"]
      queryRequired<HTMLButtonElement>('#crumbs [data-depth="0"]').click();
      expect(store.getState().path).toEqual([]);

      // Outline collapse & expand
      const toggleBtn = queryRequired<HTMLButtonElement>('#outline [data-toggle-layer=\'["n2"]\']');
      toggleBtn.click();
      expect(store.getState().collapsedLayers['["n2"]']).toBe(true);
      expect(document.querySelector('#outline [data-path=\'["n2","a2"]\']')).toBeNull();
      queryRequired<HTMLButtonElement>('#outline [data-toggle-layer=\'["n2"]\']').click();
      expect(document.querySelector('#outline [data-path=\'["n2","a2"]\']')).not.toBeNull();

      // Outline navigation click
      queryRequired<HTMLButtonElement>('#outline [data-path=\'["n2"]\']').click();
      expect(store.getState().path).toEqual(['n2']);

      // Logo click navigates back to root when nested, or fits view when at root
      queryRequired<HTMLButtonElement>('#logo').click();
      expect(store.getState().path).toEqual([]);
      queryRequired<HTMLButtonElement>('#logo').click();

      // Outline rename via in-app modal prompt
      queryRequired<HTMLButtonElement>('#outline [data-rename-layer=\'["n2"]\']').click();
      expect(queryRequired<HTMLElement>('#modal').hidden).toBe(false);
      const modalInput = queryRequired<HTMLInputElement>('#modal-input');
      modalInput.value = 'Sample intake';
      queryRequired<HTMLButtonElement>('#modal-ok').click();
      await vi.waitFor(() => {
        expect(queryRequired('#outline').textContent).toContain('Sample intake');
      });

      // + Layer above via in-app modal prompt
      queryRequired<HTMLButtonElement>('#add-parent').click();
      queryRequired<HTMLInputElement>('#modal-input').value = 'Master SOP';
      queryRequired<HTMLButtonElement>('#modal-ok').click();
      await vi.waitFor(() => {
        expect(store.getState().doc.title).toBe('Master SOP');
      });
      expect(store.getState().doc.root.nodes).toHaveLength(1);

      // Remove sub-flow via armed confirm button in sidebar
      const parentNodeId = store.getState().doc.root.nodes[0]?.id ?? '';
      queryRequired(`#svg .node[data-id="${parentNodeId}"]`).dispatchEvent(
        createPointerEvent('pointerdown'),
      );
      const rmChildBtn = queryRequired<HTMLButtonElement>('#side [data-act="rm-child"]');
      rmChildBtn.click();
      expect(rmChildBtn.textContent).toBe('Click again to confirm');
      rmChildBtn.click();
      expect(store.getState().doc.root.nodes[0]?.child).toBeNull();

      // Delete node via sidebar button
      queryRequired<HTMLButtonElement>('#side [data-act="del-node"]').click();
      expect(store.getState().doc.root.nodes).toHaveLength(0);
    });
  });

  describe('6. Layer linking and LayerPickerController', () => {
    it('opens layer picker, filters layers, links a node, follows link via sidebar and SVG badge, navigates back, and removes link', async () => {
      const { open, store } = createHarness();
      await open();
      queryRequired<HTMLButtonElement>('#m-edit').click();

      // Select root node n1
      queryRequired('#svg .node[data-id="n1"]').dispatchEvent(createPointerEvent('pointerdown'));
      queryRequired<HTMLButtonElement>('#side [data-act="link-pick"]').click();
      expect(queryRequired<HTMLElement>('#pick').hidden).toBe(false);

      // Filter layers
      const filterInput = queryRequired<HTMLInputElement>('#pick-q');
      setInputValue(filterInput, 'Instrument');
      const items = Array.from(document.querySelectorAll<HTMLLIElement>('#pick-list li'));
      const visibleItems = items.filter((li) => !li.hidden);
      expect(visibleItems).toHaveLength(1);

      // Pick "Instrument analysis"
      const pickBtn = visibleItems[0]?.querySelector<HTMLButtonElement>('.pick-item');
      expect(pickBtn).not.toBeNull();
      pickBtn?.click();
      expect(queryRequired<HTMLElement>('#pick').hidden).toBe(true);
      expect(store.getState().doc.root.nodes[0]?.link).toEqual(['n4']);

      // Follow link via sidebar button
      queryRequired<HTMLButtonElement>('#side [data-act="link-go"]').click();
      expect(store.getState().path).toEqual(['n4']);
      expect(store.getState().navBack).toEqual([[]]);

      // Navigate back via #back button in crumbs
      queryRequired<HTMLButtonElement>('#back').click();
      expect(store.getState().path).toEqual([]);

      // Follow link via SVG .lnk badge in present mode
      queryRequired<HTMLButtonElement>('#m-present').click();
      queryRequired('#svg .node[data-id="n1"] .lnk').dispatchEvent(
        createPointerEvent('pointerdown'),
      );
      expect(store.getState().path).toEqual(['n4']);

      // Navigate back via Alt+ArrowLeft
      pressKey('ArrowLeft', { altKey: true });
      expect(store.getState().path).toEqual([]);

      // Remove link in edit mode
      queryRequired<HTMLButtonElement>('#m-edit').click();
      queryRequired('#svg .node[data-id="n1"]').dispatchEvent(createPointerEvent('pointerdown'));
      queryRequired<HTMLButtonElement>('#side [data-act="link-rm"]').click();
      expect(store.getState().doc.root.nodes[0]?.link).toBeNull();

      // Open picker again and close via Escape and close button
      queryRequired<HTMLButtonElement>('#side [data-act="link-pick"]').click();
      expect(queryRequired<HTMLElement>('#pick').hidden).toBe(false);
      pressKey('Escape');
      expect(queryRequired<HTMLElement>('#pick').hidden).toBe(true);

      queryRequired<HTMLButtonElement>('#side [data-act="link-pick"]').click();
      queryRequired<HTMLButtonElement>('#pick-close').click();
      expect(queryRequired<HTMLElement>('#pick').hidden).toBe(true);
    });
  });

  describe('8. Panel toggles, theme toggle, keyboard shortcuts, tooltips, and BrowserDialogAdapter', () => {
    it('toggles panels, switches theme, handles keyboard shortcuts, renders/pins/drags/closes tooltips, and validates modals', async () => {
      const { open, store, preferences, clock } = createHarness();
      await open();

      // Panel toggles via buttons and keyboard shortcuts [ and ]
      const tgOutline = queryRequired<HTMLButtonElement>('#tg-outline');
      const tgSide = queryRequired<HTMLButtonElement>('#tg-side');
      tgOutline.click();
      expect(document.documentElement.dataset.outline).toBe('off');
      expect(tgOutline.getAttribute('aria-pressed')).toBe('false');
      expect(preferences.loadPanelPrefs()).toEqual({ outline: false, side: true });

      pressKey('[');
      expect(document.documentElement.dataset.outline).toBeUndefined();
      expect(tgOutline.getAttribute('aria-pressed')).toBe('true');

      tgSide.click();
      expect(document.documentElement.dataset.side).toBe('off');
      pressKey(']');
      expect(document.documentElement.dataset.side).toBeUndefined();

      // Sidebar edge chevrons stay in sync with the top bar buttons
      for (const which of ['outline', 'side'] as const) {
        const edge = queryRequired<HTMLButtonElement>(`#edge-${which}`);
        edge.click();
        expect(document.documentElement.dataset[which]).toBe('off');
        expect(edge.getAttribute('aria-expanded')).toBe('false');
        expect(edge.getAttribute('aria-label')).toMatch(/^Show /);
        expect(queryRequired(`#tg-${which}`).getAttribute('aria-pressed')).toBe('false');
        edge.click();
        expect(document.documentElement.dataset[which]).toBeUndefined();
        expect(edge.getAttribute('aria-expanded')).toBe('true');
      }

      // Clicking a node in edit mode reopens a hidden details panel; present mode and drags do not
      const press = (x: number) => {
        queryRequired('#svg .node[data-id="n2"]').dispatchEvent(
          createPointerEvent('pointerdown', { clientX: 100, clientY: 100 }),
        );
        window.dispatchEvent(createPointerEvent('pointermove', { clientX: x, clientY: 100 }));
        window.dispatchEvent(createPointerEvent('pointerup', { clientX: x, clientY: 100 }));
      };
      tgSide.click();
      press(100);
      expect(document.documentElement.dataset.side).toBe('off');
      queryRequired<HTMLButtonElement>('#m-edit').click();
      press(200);
      expect(document.documentElement.dataset.side).toBe('off');
      press(100);
      expect(document.documentElement.dataset.side).toBeUndefined();
      expect(tgSide.getAttribute('aria-pressed')).toBe('true');
      expect(preferences.loadPanelPrefs()).toEqual({ outline: true, side: true });
      store.undo();
      queryRequired<HTMLButtonElement>('#m-present').click();

      // Theme list
      const themes = queryRequired<HTMLSelectElement>('#theme');
      expect(themes.value).toBe('auto');
      const choose = (value: string): void => {
        themes.value = value;
        themes.dispatchEvent(new Event('change'));
      };
      for (const theme of ['dark', 'high-contrast', 'sepia', 'midnight', 'forest', 'light']) {
        choose(theme);
        expect(document.documentElement.dataset.theme).toBe(theme);
        expect(preferences.loadTheme()).toBe(theme);
      }
      choose('auto');
      expect(document.documentElement.dataset.theme).toBeUndefined();
      expect(preferences.loadTheme()).toBe('auto');

      // Tooltip hover, pin, drag, and close
      const stageEl = queryRequired<HTMLElement>('#stage');
      Object.defineProperty(stageEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(stageEl, 'clientHeight', { value: 600, configurable: true });
      const card = () => document.querySelector<HTMLElement>('#tips .tip');
      const badge = queryRequired('#svg .node[data-id="n2"] .info');
      badge.dispatchEvent(createPointerEvent('pointerover'));
      expect(card()?.textContent).toContain('Reception and logging');
      badge.dispatchEvent(createPointerEvent('pointerout'));
      expect(card()).toBeNull();

      // Hovering must leave the badge element in place, or a real browser loops on pointerover
      badge.dispatchEvent(createPointerEvent('pointerover'));
      expect(queryRequired('#svg .node[data-id="n2"] .info')).toBe(badge);

      // Click .info to pin, then drag
      badge.dispatchEvent(createPointerEvent('pointerdown'));
      const pinned = card()!;
      expect(pinned.classList.contains('locked')).toBe(true);
      expect(badge.classList.contains('on')).toBe(true);
      pinned.getBoundingClientRect = () => makeRect(10, 10, 180, 80);
      Object.defineProperty(pinned, 'clientWidth', { value: 180, configurable: true });
      Object.defineProperty(pinned, 'clientHeight', { value: 80, configurable: true });
      pinned.dispatchEvent(createPointerEvent('pointerdown', { clientX: 20, clientY: 20 }));
      window.dispatchEvent(createPointerEvent('pointermove', { clientX: 60, clientY: 50 }));
      window.dispatchEvent(createPointerEvent('pointerup', { clientX: 60, clientY: 50 }));
      expect(store.getState().notes[0]?.offsetX).not.toBeNull();

      queryRequired<HTMLButtonElement>('#tips .tip-x').click();
      expect(card()).toBeNull();
      expect(store.getState().notes).toEqual([]);
      expect(badge.classList.contains('on')).toBe(false);

      // Keyboard shortcuts: Ctrl+Z, Ctrl+Y, Delete, Escape
      queryRequired<HTMLButtonElement>('#m-edit').click();
      queryRequired<HTMLButtonElement>('#toolbar [data-add="step"]').click();
      const addedId = store.getState().selection?.id ?? '';
      expect(store.getState().doc.root.nodes.some((node) => node.id === addedId)).toBe(true);

      // Blur focus from #f-label so keyboard shortcuts apply globally
      (document.activeElement as HTMLElement | null)?.blur();

      // Escape clears selection
      pressKey('Escape');
      expect(store.getState().selection).toBeNull();

      // Select and Delete via keyboard
      queryRequired(`#svg .node[data-id="${addedId}"]`).dispatchEvent(
        createPointerEvent('pointerdown'),
      );
      pressKey('Delete');
      expect(store.getState().doc.root.nodes.some((node) => node.id === addedId)).toBe(false);

      // Ctrl+Z undoes deletion, Ctrl+Y redoes deletion
      pressKey('z', { ctrlKey: true });
      expect(store.getState().doc.root.nodes.some((node) => node.id === addedId)).toBe(true);
      pressKey('y', { ctrlKey: true });
      expect(store.getState().doc.root.nodes.some((node) => node.id === addedId)).toBe(false);

      // Ctrl+Shift+Z undoes/redoes
      pressKey('z', { ctrlKey: true });
      expect(store.getState().doc.root.nodes.some((node) => node.id === addedId)).toBe(true);
      pressKey('z', { ctrlKey: true, shiftKey: true });
      expect(store.getState().doc.root.nodes.some((node) => node.id === addedId)).toBe(false);

      // Toast clock expiry
      store.emitToast('Temporary toast', 500);
      expect(queryRequired('#toast').classList.contains('on')).toBe(true);
      clock.advanceBy(500);
      expect(queryRequired('#toast').classList.contains('on')).toBe(false);

      // BrowserDialogAdapter prompt validation and confirm
      const dialog = new BrowserDialogAdapter(document);
      const promptPromise = dialog.prompt({
        title: 'Rename item',
        defaultValue: '',
        requiredError: 'Cannot be blank',
      });
      queryRequired<HTMLButtonElement>('#modal-ok').click();
      expect(queryRequired('#modal-err').textContent).toBe('Cannot be blank');
      queryRequired<HTMLInputElement>('#modal-input').value = 'Valid name';
      queryRequired<HTMLButtonElement>('#modal-ok').click();
      await expect(promptPromise).resolves.toBe('Valid name');

      const confirmPromise = dialog.confirm({
        title: 'Confirm action',
        message: 'Proceed?',
        danger: true,
      });
      queryRequired<HTMLButtonElement>('#modal-cancel').click();
      await expect(confirmPromise).resolves.toBe(false);
    });
  });

  describe('9. CanvasRenderer incremental drag, connection, pan, dblclick, and zoom', () => {
    it('supports zoom buttons, wheel zoom, dblclick add step, incremental node drag, connection drag, and canvas pan', async () => {
      const { open, store } = createHarness();
      await open();
      queryRequired<HTMLButtonElement>('#m-edit').click();

      const svg = queryRequired<SVGSVGElement>('#svg');
      const rect = { width: 800, height: 600 };

      // Zoom in, zoom out, zoom fit
      const initialK = store.getOrFitView(rect).k;
      queryRequired<HTMLButtonElement>('#z-in').click();
      const zoomedInK = store.getOrFitView(rect).k;
      expect(zoomedInK).toBeGreaterThan(initialK);

      queryRequired<HTMLButtonElement>('#z-out').click();
      expect(store.getOrFitView(rect).k).toBeLessThan(zoomedInK);

      queryRequired<HTMLButtonElement>('#z-fit').click();
      const fittedK = store.getOrFitView(rect).k;

      // Wheel zoom
      svg.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: -120,
          clientX: 400,
          clientY: 300,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(store.getOrFitView(rect).k).toBeGreaterThan(fittedK);

      // Double-click empty canvas in edit mode adds a step
      const countBefore = store.getCurrentLayer().layer.nodes.length;
      svg.dispatchEvent(
        new MouseEvent('dblclick', {
          clientX: 700,
          clientY: 500,
          bubbles: true,
        }),
      );
      expect(store.getCurrentLayer().layer.nodes.length).toBe(countBefore + 1);
      const newStep = store.getCurrentLayer().layer.nodes[countBefore];
      expect(newStep).toBeDefined();

      // Incremental node drag: pointerdown on node -> pointermove -> pointerup
      const newStepId = newStep?.id ?? '';
      const nodeEl = queryRequired<SVGGElement>(`#svg .node[data-id="${newStepId}"]`);
      const origX = newStep?.x ?? 0;
      const origY = newStep?.y ?? 0;

      nodeEl.dispatchEvent(createPointerEvent('pointerdown', { clientX: 700, clientY: 500 }));
      window.dispatchEvent(createPointerEvent('pointermove', { clientX: 740, clientY: 540 }));
      expect(nodeEl.getAttribute('transform')).not.toBe(`translate(${origX} ${origY})`);
      window.dispatchEvent(createPointerEvent('pointerup', { clientX: 740, clientY: 540 }));

      const movedNode = store.getCurrentLayer().layer.nodes.find((n) => n.id === newStepId);
      expect(movedNode?.x).not.toBe(origX);

      // Drag from handle to empty space -> creates connected step
      const nodesBeforeConnect = store.getCurrentLayer().layer.nodes.length;
      const handleEl = queryRequired(`#svg .node[data-id="${newStepId}"] .handle`);
      handleEl.dispatchEvent(createPointerEvent('pointerdown', { clientX: 740, clientY: 540 }));
      window.dispatchEvent(createPointerEvent('pointermove', { clientX: 600, clientY: 540 }));
      expect(svg.querySelector('path.tmp')).not.toBeNull();
      window.dispatchEvent(createPointerEvent('pointerup', { clientX: 600, clientY: 540 }));
      expect(svg.querySelector('path.tmp')).toBeNull();
      expect(store.getCurrentLayer().layer.nodes.length).toBe(nodesBeforeConnect + 1);

      // Canvas pan: pointerdown on empty SVG -> pointermove -> pointerup
      const viewBeforePan = store.getOrFitView(rect);
      svg.dispatchEvent(createPointerEvent('pointerdown', { clientX: 50, clientY: 50 }));
      window.dispatchEvent(createPointerEvent('pointermove', { clientX: 110, clientY: 90 }));
      expect(store.getOrFitView(rect).x).toBe(viewBeforePan.x + 60);
      expect(store.getOrFitView(rect).y).toBe(viewBeforePan.y + 40);
      window.dispatchEvent(createPointerEvent('pointerup', { clientX: 110, clientY: 90 }));

      // Connect handle to another node (commitAddEdge)
      queryRequired<HTMLButtonElement>('#z-fit').click();
      const view = store.getOrFitView(rect);
      const nodeA = store.getCurrentLayer().layer.nodes.find((n) => n.id === 'n1');
      const nodeB = store.getCurrentLayer().layer.nodes.find((n) => n.id === 'n3');
      if (!nodeA || !nodeB) throw new Error('Expected seed nodes n1 and n3');
      const aScreenX = view.x + nodeA.x * view.k;
      const aScreenY = view.y + nodeA.y * view.k;
      const bScreenX = view.x + nodeB.x * view.k;
      const bScreenY = view.y + nodeB.y * view.k;

      const edgesBefore = store.getCurrentLayer().layer.edges.length;
      queryRequired('#svg .node[data-id="n1"] .handle').dispatchEvent(
        createPointerEvent('pointerdown', { clientX: aScreenX, clientY: aScreenY }),
      );
      window.dispatchEvent(
        createPointerEvent('pointermove', { clientX: bScreenX, clientY: bScreenY }),
      );
      expect(queryRequired('#svg .node[data-id="n3"]').classList.contains('target')).toBe(true);
      window.dispatchEvent(
        createPointerEvent('pointerup', { clientX: bScreenX, clientY: bScreenY }),
      );
      expect(store.getCurrentLayer().layer.edges.length).toBe(edgesBefore + 1);

      // Drag node n1 onto node n3 (commitDropInto)
      const rootCountBeforeDrop = store.getCurrentLayer().layer.nodes.length;
      queryRequired('#svg .node[data-id="n1"]').dispatchEvent(
        createPointerEvent('pointerdown', { clientX: aScreenX, clientY: aScreenY }),
      );
      window.dispatchEvent(
        createPointerEvent('pointermove', { clientX: bScreenX, clientY: bScreenY }),
      );
      expect(queryRequired('#svg .node[data-id="n3"]').classList.contains('drop')).toBe(true);
      window.dispatchEvent(
        createPointerEvent('pointerup', { clientX: bScreenX, clientY: bScreenY }),
      );
      expect(store.getCurrentLayer().layer.nodes.length).toBe(rootCountBeforeDrop - 1);
      expect(queryRequired('#toast').textContent).toContain('Moved');

      // Double-click node n3 to enter its sub-flow, and pointercancel during drag
      queryRequired('#svg .node[data-id="n3"]').dispatchEvent(
        new MouseEvent('dblclick', { bubbles: true }),
      );
      expect(store.getState().path).toEqual(['n3']);
      const childNode = store.getCurrentLayer().layer.nodes[0];
      if (!childNode) throw new Error('Expected child node in n3');
      const childView = store.getOrFitView(rect);
      queryRequired(`#svg .node[data-id="${childNode.id}"]`).dispatchEvent(
        createPointerEvent('pointerdown', {
          clientX: childView.x + childNode.x * childView.k,
          clientY: childView.y + childNode.y * childView.k,
        }),
      );
      window.dispatchEvent(createPointerEvent('pointercancel'));
      expect(store.getState().selection).toEqual({ kind: 'node', id: childNode.id });
    });
  });

  describe('10. Additional UI adapter edge cases (splash, flash, dom-utils, toast)', () => {
    it('handles splash animation, flash animation, node link/subflow edge cases, and keyboard navigation', async () => {
      vi.useFakeTimers();
      const { open, store } = createHarness({ prefersReducedMotion: false });
      const svg = queryRequired<SVGSVGElement>('#svg');
      const animateSpy = vi.fn();
      Object.defineProperty(svg, 'animate', { value: animateSpy, configurable: true });

      expect(document.getElementById('splash')).not.toBeNull();
      const opened = open();
      await vi.advanceTimersByTimeAsync(0);
      await opened;

      // Dismiss splash via timer
      vi.advanceTimersByTime(2100);
      expect(queryRequired('#splash').classList.contains('out')).toBe(true);
      vi.advanceTimersByTime(550);
      expect(document.getElementById('splash')).toBeNull();

      // Flash animation on entering subflow and navigating back up
      queryRequired('#svg .node[data-id="n2"] .badge').dispatchEvent(
        createPointerEvent('pointerdown'),
      );
      expect(animateSpy).toHaveBeenCalledTimes(1);
      queryRequired<HTMLButtonElement>('#up').click();
      expect(animateSpy).toHaveBeenCalledTimes(2);

      // Present mode sidebar with sub-flow + link + broken link + long who
      queryRequired<HTMLButtonElement>('#m-edit').click();
      store.dispatch({
        type: 'UPDATE_NODE',
        path: [],
        nodeId: 'n2',
        patch: {
          who: 'Very Long Instrument Name Exceeding Twenty Eight Chars',
        },
      });
      store.dispatch({ type: 'SET_LINK', path: [], nodeId: 'n2', targetPath: ['n4'] });
      store.dispatch({ type: 'DELETE_SELECTION', path: [], selection: { kind: 'node', id: 'n4' } });
      queryRequired('#svg .node[data-id="n2"]').dispatchEvent(createPointerEvent('pointerdown'));
      expect(queryRequired('#side').textContent).toContain('The linked layer no longer exists.');
      store.dispatch({ type: 'SET_LINK', path: [], nodeId: 'n2', targetPath: ['n3'] });
      queryRequired<HTMLButtonElement>('#m-present').click();
      expect(queryRequired('#side').textContent).toContain('Open sub-flow');
      expect(queryRequired('#side').textContent).toContain('Go to linked layer');

      // Keyboard Enter enters selected node; Escape navigates up when unselected
      (document.activeElement as HTMLElement | null)?.blur();
      pressKey('Enter');
      expect(store.getState().path).toEqual(['n2']);
      pressKey('Escape');
      expect(store.getState().path).toEqual([]);

      // A second .info click closes the card; Escape leaves cards open
      const clickInfo = () =>
        queryRequired('#svg .node[data-id="n2"] .info').dispatchEvent(
          createPointerEvent('pointerdown'),
        );
      clickInfo();
      expect(document.querySelectorAll('#tips .tip')).toHaveLength(1);
      clickInfo();
      expect(document.querySelectorAll('#tips .tip')).toHaveLength(0);
      clickInfo();
      pressKey('Escape');
      expect(document.querySelectorAll('#tips .tip')).toHaveLength(1);

      // pagehide and resize handlers
      window.dispatchEvent(new Event('resize'));
    });

    it('handles BrowserDialogAdapter keyboard/backdrop interactions, dom-utils helpers, and ToastController destroy', async () => {
      vi.useFakeTimers();
      const ids = new SequenceIdGenerator();
      const clock = new FakeClock();
      const store = new AppStore({
        files: new InMemoryChartFiles(),
        ids,
        registry: defaultNodeRegistry,
      });

      // BrowserDialogAdapter Enter, Escape, and backdrop paths
      const dialog = new BrowserDialogAdapter(document);
      const p1 = dialog.prompt({ title: 'Prompt', defaultValue: 'abc' });
      const modalInput = queryRequired<HTMLInputElement>('#modal-input');
      pressKey('Escape', { target: modalInput });
      await expect(p1).resolves.toBeNull();

      const p1b = dialog.prompt({ title: 'Prompt Enter', defaultValue: 'entered' });
      pressKey('Enter', { target: modalInput });
      await expect(p1b).resolves.toBe('entered');

      const p2 = dialog.confirm({ title: 'Confirm', message: 'Sure?' });
      queryRequired('#modal').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await expect(p2).resolves.toBe(false);

      // dom-utils helpers
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml('<a&"b">')).toBe('&lt;a&amp;&quot;b&quot;&gt;');
      expect(requireElement(document.body, 'save').id).toBe('save');
      expect(() => requireElement(document, 'non-existent-id')).toThrow();

      const btn = document.createElement('button');
      btn.textContent = 'Delete';
      document.body.appendChild(btn);
      expect(armConfirmButton(btn, 1000)).toBe(false);
      expect(btn.textContent).toBe('Click again to confirm');
      vi.advanceTimersByTime(1000);
      expect(btn.textContent).toBe('Delete');
      expect(btn.dataset.armed).toBeUndefined();

      // ToastController destroy cleans up timer and subscription
      const toastEl = document.createElement('div');
      const toast = new ToastController(toastEl, store, clock);
      toast.show('Hi', 1000);
      expect(toastEl.classList.contains('on')).toBe(true);
      toast.destroy();
      expect(toastEl.classList.contains('on')).toBe(false);
    });
  });

  describe('11. Opening, saving and switching chart files', () => {
    const status = () => queryRequired('#file-status').textContent;
    const typeInField = () => {
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();
      return input;
    };
    const closeTabIsBlocked = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it('shows the start screen and loads nothing until a file is chosen', async () => {
      const { shell, store, files, file } = createHarness();
      shell.start();

      expect(queryRequired<HTMLElement>('#start').hidden).toBe(false);
      expect(queryRequired('.app').hasAttribute('inert')).toBe(true);
      expect(store.hasChart()).toBe(false);
      pressKey('s', { ctrlKey: true });
      pressKey('[');
      expect(document.documentElement.dataset.outline).toBeUndefined();

      // A file that is not a chart is reported and left alone
      files.nextOpen = new InMemoryChartFile('notes.json', 'hello');
      queryRequired<HTMLButtonElement>('#start-open').click();
      await vi.waitFor(() => {
        expect(queryRequired('#start-err').textContent).toContain('notes.json is not');
      });

      files.nextOpen = file;
      queryRequired<HTMLButtonElement>('#start-open').click();
      await vi.waitFor(() => {
        expect(status()).toBe('lab.json \u00b7 Saved');
      });
      expect(queryRequired('.app').hasAttribute('inert')).toBe(false);
      expect(file.writes).toHaveLength(0);
    });

    it('creates a new file from the start screen and switches to edit mode', async () => {
      const { shell, store, files } = createHarness();
      shell.start();
      files.nextNew = new InMemoryChartFile('fresh.json');
      queryRequired<HTMLButtonElement>('#start-new').click();
      await vi.waitFor(() => {
        expect(status()).toBe('fresh.json \u00b7 Saved');
      });
      expect(store.getState().mode).toBe('edit');
    });

    it('explains that other browsers are not supported', () => {
      const { shell, files } = createHarness();
      files.supported = false;
      shell.start();

      expect(queryRequired('#start-err').textContent).toContain('Chrome or Edge');
      expect(queryRequired<HTMLButtonElement>('#start-open').disabled).toBe(true);
      expect(queryRequired<HTMLButtonElement>('#start-new').disabled).toBe(true);
    });

    it('saves with Ctrl+S while typing or with the Save button, and not otherwise', async () => {
      const { open, file, store } = createHarness();
      const rename = (title: string) => store.dispatch({ type: 'SET_TITLE', title });
      await open();
      store.setMode('edit');
      expect(closeTabIsBlocked()).toBe(false);

      rename('Typed title');
      const input = typeInField();
      expect(file.writes).toHaveLength(0);
      expect(status()).toBe('lab.json \u00b7 Unsaved changes');
      expect(closeTabIsBlocked()).toBe(true);
      expect(queryRequired('#save').classList.contains('unsaved')).toBe(true);

      pressKey('s', { ctrlKey: true, target: input });
      await vi.waitFor(() => {
        expect(status()).toBe('lab.json \u00b7 Saved');
      });
      expect(file.content).toContain('Typed title');
      expect(queryRequired('#save').classList.contains('unsaved')).toBe(false);
      expect(closeTabIsBlocked()).toBe(false);

      rename('Button title');
      queryRequired<HTMLButtonElement>('#save').click();
      await vi.waitFor(() => {
        expect(file.content).toContain('Button title');
      });
      expect(file.writes).toHaveLength(2);
    });

    it('saves a copy with Save as or Alt+Shift+S', async () => {
      const { open, file, files, store } = createHarness();
      await open();
      store.setMode('edit');
      store.dispatch({ type: 'SET_TITLE', title: 'Copied title' });

      const first = new InMemoryChartFile('first-copy.json');
      files.nextNew = first;
      queryRequired<HTMLButtonElement>('#save-as').click();
      await vi.waitFor(() => {
        expect(status()).toBe('first-copy.json \u00b7 Saved');
      });
      expect(first.content).toContain('Copied title');

      const second = new InMemoryChartFile('second-copy.json');
      files.nextNew = second;
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'S',
          code: 'KeyS',
          altKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
      await vi.waitFor(() => {
        expect(status()).toBe('second-copy.json \u00b7 Saved');
      });
      expect(file.writes).toHaveLength(0);
      expect(first.writes).toHaveLength(1);
    });

    it('creates a new chart with New, asking before unsaved changes are lost', async () => {
      const { open, files, store } = createHarness();
      await open();
      store.setMode('edit');
      store.dispatch({ type: 'SET_TITLE', title: 'Unsaved title' });
      files.nextNew = new InMemoryChartFile('blank.json');
      const newBtn = queryRequired<HTMLButtonElement>('#new-file');

      newBtn.click();
      queryRequired<HTMLButtonElement>('#modal-cancel').click();
      await Promise.resolve();
      expect(store.getState().doc.title).toBe('Unsaved title');

      newBtn.click();
      queryRequired<HTMLButtonElement>('#modal-ok').click();
      await vi.waitFor(() => {
        expect(status()).toBe('blank.json \u00b7 Saved');
      });
      expect(store.getState().doc.title).toBe('My lab process');
      expect(store.getState().mode).toBe('edit');

      const locked = new InMemoryChartFile('locked.json');
      locked.failWrite = new Error('locked');
      files.nextNew = locked;
      newBtn.click();
      await vi.waitFor(() => {
        expect(queryRequired('#toast').textContent).toContain('Could not create the file');
      });
      expect(status()).toBe('blank.json \u00b7 Saved');
    });

    it('asks before opening another file over unsaved changes', async () => {
      const { open, store, files } = createHarness();
      await open();
      store.setMode('edit');
      store.dispatch({ type: 'SET_TITLE', title: 'Unsaved title' });

      const other = createSeedDocument(new SequenceIdGenerator());
      files.nextOpen = new InMemoryChartFile(
        'other.json',
        serializeDocument({ ...other, title: 'Other chart' }),
      );
      const openBtn = queryRequired<HTMLButtonElement>('#open-file');
      openBtn.click();
      queryRequired<HTMLButtonElement>('#modal-cancel').click();
      await Promise.resolve();
      expect(store.getState().doc.title).toBe('Unsaved title');

      openBtn.click();
      queryRequired<HTMLButtonElement>('#modal-ok').click();
      await vi.waitFor(() => {
        expect(status()).toBe('other.json \u00b7 Saved');
      });
      expect(store.getState().doc.title).toBe('Other chart');

      files.nextOpen = new InMemoryChartFile('bad.json', 'nope');
      openBtn.click();
      await vi.waitFor(() => {
        expect(queryRequired('#toast').textContent).toContain('bad.json is not');
      });
    });

    it('applies the saved theme and panel visibility on start', async () => {
      const { shell } = createHarness({
        theme: 'dark',
        panelPrefs: { outline: false, side: true },
      });
      await shell.start();

      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(document.documentElement.dataset.outline).toBe('off');
      expect(document.documentElement.dataset.side).toBeUndefined();
      expect(queryRequired('#tg-outline').getAttribute('aria-pressed')).toBe('false');
    });
  });
});

describe('Sym panel', () => {
  function setUp() {
    document.body.innerHTML = INDEX_BODY_HTML;
    const store = new AppStore({
      files: new InMemoryChartFiles(),
      ids: new SequenceIdGenerator(),
      registry: defaultNodeRegistry,
      initialDoc: createSeedDocument(new SequenceIdGenerator()),
    });
    const preferences = new InMemoryPreferencesAdapter();
    new AppShell({
      doc: document,
      store,
      preferences,
      dialog: new BrowserDialogAdapter(document),
      clock: new FakeClock(),
      motion: { prefersReducedMotion: () => true },
      fullscreen: {
        isSupported: () => false,
        isActive: () => false,
        toggle: async () => undefined,
        onChange: () => undefined,
      },
      registry: defaultNodeRegistry,
    });
    const button = requireElement<HTMLButtonElement>(document, 'z-sym');
    const panel = requireElement<HTMLElement>(document, 'sym-panel');
    const choose = (style: string): void =>
      panel.querySelector<HTMLElement>(`[data-layout="${style}"]`)!.click();
    const slide = (id: string, value: string): void => {
      const slider = requireElement<HTMLInputElement>(document, id);
      slider.value = value;
      slider.dispatchEvent(new Event('input'));
      slider.dispatchEvent(new Event('change'));
    };
    const press = (target: Element, init: KeyboardEventInit): void => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    };
    return { store, preferences, button, panel, choose, slide, press };
  }

  it('changes nothing on opening, and closes on Escape or a press elsewhere', () => {
    const { store, button, panel, press } = setUp();
    const before = store.getState().doc;
    button.click();
    expect(panel.hidden).toBe(false);
    expect(store.getState().doc).toBe(before);
    press(document.body, { key: 'Escape' });
    expect(panel.hidden).toBe(true);

    button.click();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(panel.hidden).toBe(true);
  });

  it('applies changes live and undoes a whole session at once', () => {
    const { store, preferences, button, choose, slide, press } = setUp();
    const before = store.getState().doc;
    button.click();
    choose('left-right');
    const first = store.getState().doc;
    expect(first).not.toEqual(before);
    slide('sym-along', '100');
    expect(store.getState().doc).not.toEqual(first);
    expect(preferences.loadLayout()).toMatchObject({ style: 'left-right', along: 100 });

    // Ctrl+Z works with a slider focused
    press(requireElement(document, 'sym-along'), { key: 'z', ctrlKey: true });
    expect(store.getState().doc).toEqual(before);
  });

  it('starts a new undo step after another edit or reopening', () => {
    const { store, button, choose } = setUp();
    button.click();
    choose('top-down');
    const first = store.getState().doc;
    button.click();
    button.click();
    choose('radial');
    store.undo();
    expect(store.getState().doc).toEqual(first);
  });

  it('shows the controls for the style, and describes the turn', () => {
    const { button, choose, slide } = setUp();
    const row = (id: string) => requireElement(document, id).closest<HTMLElement>('label')!;
    button.click();
    expect(row('sym-ring').hidden).toBe(true);
    choose('radial');
    expect(row('sym-ring').hidden).toBe(false);
    expect(row('sym-across').hidden).toBe(true);
    slide('sym-turn', '1');
    expect(requireElement(document, 'sym-degrees').textContent).not.toBe('0\u00b0');
    requireElement<HTMLInputElement>(document, 'sym-flip').click();
    expect(requireElement<HTMLInputElement>(document, 'sym-flip').checked).toBe(true);
  });

  it('shows the settings saved on the layer', () => {
    const { preferences, button, panel, choose } = setUp();
    button.click();
    choose('radial');
    button.click();
    preferences.saveLayout({ ...preferences.loadLayout()!, style: 'left-right' });
    button.click();
    const pressed = panel.querySelector<HTMLElement>('[aria-pressed="true"]');
    expect(pressed!.dataset.layout).toBe('radial');
  });

  it('does nothing in present mode', () => {
    const { store, button, choose } = setUp();
    const before = store.getState().doc;
    button.click();
    store.setMode('present');
    choose('radial');
    expect(store.getState().doc).toBe(before);
  });
});
