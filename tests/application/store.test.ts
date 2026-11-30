import { describe, expect, it, vi } from 'vitest';
import type {
  ClockPort,
  IdGenerator,
  StorageLoadResult,
  StoragePort,
  StorageSaveResult,
} from '../../src/application/ports.js';
import { AppStore, type StoreChangeTopic, type ToastEvent } from '../../src/application/store.js';
import type { FlowDocument, FlowNode, Layer, Point } from '../../src/domain/types.js';

function createMockIds(start = 1): IdGenerator {
  let counter = start;
  return {
    nextId(prefix = 'n'): string {
      const id = `${prefix}${counter}`;
      counter += 1;
      return id;
    },
  };
}

class MockClock implements ClockPort {
  private currentTime = 0;
  private nextTimerId = 1;
  private readonly timers = new Map<number, { fireAt: number; fn: () => void }>();

  now(): number {
    return this.currentTime;
  }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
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

  pendingCount(): number {
    return this.timers.size;
  }
}

class MockStorage implements StoragePort {
  loadResult: StorageLoadResult = { document: null };
  saveResults: StorageSaveResult[] = [];
  savedDocs: FlowDocument[] = [];
  asyncMode = false;

  load(_ids: IdGenerator): StorageLoadResult | Promise<StorageLoadResult> {
    if (this.asyncMode) {
      return Promise.resolve(this.loadResult);
    }
    return this.loadResult;
  }

  save(doc: FlowDocument): StorageSaveResult | Promise<StorageSaveResult> {
    this.savedDocs.push(doc);
    const next = this.saveResults.shift() ?? { ok: true };
    if (this.asyncMode) {
      return Promise.resolve(next);
    }
    return next;
  }
}

function makeNode(id: string, overrides: Partial<FlowNode> = {}): FlowNode {
  return {
    id,
    type: 'step',
    label: `Node ${id}`,
    x: 100,
    y: 100,
    who: '',
    note: '',
    child: null,
    link: null,
    ...overrides,
  };
}

function makeDoc(nodes: FlowNode[] = [], edges: Layer['edges'] = []): FlowDocument {
  return {
    title: 'Test Chart',
    root: { nodes, edges },
  };
}

describe('AppStore', () => {
  it('bootstraps from storage or falls back to a blank document', async () => {
    const storage = new MockStorage();
    const clock = new MockClock();
    const store = new AppStore({ storage, ids: createMockIds(), clock });

    await store.bootstrap();
    expect(store.getState().doc.title).toBe('My lab process');
    expect(store.getState().doc.root.nodes).toHaveLength(2);

    const existingDoc = makeDoc([makeNode('x1')]);
    storage.asyncMode = true;
    storage.loadResult = { document: existingDoc, warning: 'Recovered from backup' };

    const toasts: ToastEvent[] = [];
    store.onToast((event) => toasts.push(event));

    await store.bootstrap();
    expect(store.getState().doc).toEqual(existingDoc);
    expect(toasts).toEqual([{ message: 'Recovered from backup', durationMs: 9000 }]);
  });

  it('resets the path to root when a command removes the current layer', () => {
    const childLayer: Layer = { nodes: [makeNode('c1')], edges: [] };
    const doc = makeDoc([makeNode('p1', { child: childLayer })]);
    const store = new AppStore({
      storage: new MockStorage(),
      ids: createMockIds(),
      clock: new MockClock(),
      initialDoc: doc,
    });

    store.navigateTo(['p1']);
    expect(store.getState().path).toEqual(['p1']);
    expect(store.getCurrentLayer().layer.nodes.map((n) => n.id)).toEqual(['c1']);

    // Remove the subflow at root while path is ['p1']
    store.dispatch({ type: 'REMOVE_SUBFLOW', path: [], nodeId: 'p1' });
    const ctx = store.getCurrentLayer();
    expect(ctx.parents).toEqual([]);
    expect(ctx.layer.nodes.map((n) => n.id)).toEqual(['p1']);
    expect(store.getState().path).toEqual([]);
  });

  it('caches, updates, resets, and clears viewport views per layer', () => {
    const doc = makeDoc([makeNode('n1', { x: 200, y: 200 })]);
    const store = new AppStore({
      storage: new MockStorage(),
      ids: createMockIds(),
      clock: new MockClock(),
      initialDoc: doc,
    });

    const topicsLog: ReadonlySet<StoreChangeTopic>[] = [];
    store.subscribe((topics) => topicsLog.push(topics));

    const rect = { width: 800, height: 600 };
    const computed = store.getOrFitView(rect);
    expect(store.getOrFitView(rect)).toBe(computed);
    expect(topicsLog).toHaveLength(0);

    const customView = { x: 42, y: 84, k: 1.5 };
    store.setView(customView);
    expect(store.getOrFitView(rect)).toEqual(customView);
    expect(topicsLog.some((t) => t.has('view'))).toBe(true);

    const reset = store.resetCurrentView(rect);
    expect(reset).toEqual(computed);
    expect(store.getOrFitView(rect)).toEqual(computed);

    store.clearAllViews();
    expect(store.getState().views).toEqual({});
  });

  it('dispatches commands, updates selection/tooltip/path consistently, and skips no-op changes', () => {
    const doc = makeDoc([makeNode('n1', { x: 100, y: 100 }), makeNode('n2', { x: 300, y: 100 })]);
    const storage = new MockStorage();
    const clock = new MockClock();
    const store = new AppStore({ storage, ids: createMockIds(), clock, initialDoc: doc });

    // ADD_NODE selects created node
    const addRes = store.dispatch({ type: 'ADD_NODE', path: [], nodeType: 'step', x: 500, y: 100 });
    expect(addRes.changed).toBe(true);
    expect(store.getState().selection).toEqual({ kind: 'node', id: addRes.createdNodeId });
    expect(storage.savedDocs).toHaveLength(1);

    // No-op MOVE_NODE does not push undo or save
    const prevUndoCount = store.getState().history.undoStack.length;
    const noopRes = store.dispatch({ type: 'MOVE_NODE', path: [], nodeId: 'n1', x: 100, y: 100 });
    expect(noopRes.changed).toBe(false);
    expect(store.getState().history.undoStack).toHaveLength(prevUndoCount);
    expect(storage.savedDocs).toHaveLength(1);

    // ADD_CONNECTED_NODE selects created node
    const connRes = store.dispatch({
      type: 'ADD_CONNECTED_NODE',
      path: [],
      fromNodeId: 'n1',
      nodeType: 'dec',
      x: 100,
      y: 300,
    });
    expect(connRes.changed).toBe(true);
    expect(store.getState().selection).toEqual({ kind: 'node', id: connRes.createdNodeId });

    // ADD_EDGE selects created edge
    const edgeRes = store.dispatch({ type: 'ADD_EDGE', path: [], from: 'n1', to: 'n2' });
    expect(edgeRes.changed).toBe(true);
    expect(store.getState().selection).toEqual({ kind: 'edge', id: edgeRes.createdEdgeId });

    // FLIP_EDGE failure emits toast
    store.dispatch({ type: 'ADD_EDGE', path: [], from: 'n2', to: 'n1' });
    const toasts: ToastEvent[] = [];
    store.onToast((e) => toasts.push(e));
    const flipRes = store.dispatch({ type: 'FLIP_EDGE', path: [], edgeId: edgeRes.createdEdgeId! });
    expect(flipRes.changed).toBe(false);
    expect(toasts[0]?.message).toBe('A connection already runs the other way');

    // DROP_NODE_INTO hides tooltip and selects targetNodeId
    store.showTooltip('n1', true);
    expect(store.getState().tooltip).not.toBeNull();
    store.dispatch({ type: 'DROP_NODE_INTO', path: [], nodeId: 'n1', targetNodeId: 'n2' });
    expect(store.getState().tooltip).toBeNull();
    expect(store.getState().selection).toEqual({ kind: 'node', id: 'n2' });

    // DELETE_SELECTION clears selection
    store.dispatch({ type: 'DELETE_SELECTION', path: [], selection: { kind: 'node', id: 'n2' } });
    expect(store.getState().selection).toBeNull();
  });

  it('resets navigation, selection, views, collapsedLayers, and navBack on WRAP_IN_PARENT_LAYER and REPLACE_DOCUMENT', () => {
    const child: Layer = { nodes: [makeNode('c1')], edges: [] };
    const doc = makeDoc([makeNode('p1', { child })]);
    const store = new AppStore({
      storage: new MockStorage(),
      ids: createMockIds(),
      clock: new MockClock(),
      initialDoc: doc,
    });

    store.navigateTo(['p1']);
    store.select({ kind: 'node', id: 'c1' });
    store.setView({ x: 10, y: 20, k: 1.1 });
    store.toggleCollapsedLayer('');

    store.dispatch({ type: 'WRAP_IN_PARENT_LAYER', title: 'Top Level' });
    expect(store.getState().path).toEqual([]);
    expect(store.getState().selection).toBeNull();
    expect(store.getState().views).toEqual({});
    expect(store.getState().collapsedLayers).toEqual({});
    expect(store.getState().navBack).toEqual([]);

    store.setView({ x: 5, y: 5, k: 1 });
    store.toggleCollapsedLayer('abc');
    store.dispatch({ type: 'REPLACE_DOCUMENT', doc: makeDoc([makeNode('r1')]) });
    expect(store.getState().path).toEqual([]);
    expect(store.getState().selection).toBeNull();
    expect(store.getState().views).toEqual({});
    expect(store.getState().collapsedLayers).toEqual({});
    expect(store.getState().navBack).toEqual([]);
  });

  it('supports debounced saves, flushSave, and throttles save error toasts every 15000ms', () => {
    const doc = makeDoc([makeNode('n1')]);
    const storage = new MockStorage();
    const clock = new MockClock();
    const store = new AppStore({ storage, ids: createMockIds(), clock, initialDoc: doc });

    const toasts: ToastEvent[] = [];
    store.onToast((e) => toasts.push(e));

    // Debounced saves coalesce within 400ms
    store.dispatch(
      { type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label: 'A' } },
      { recordUndo: false, saveMode: 'debounced' },
    );
    clock.advanceBy(200);
    store.dispatch(
      { type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label: 'AB' } },
      { recordUndo: false, saveMode: 'debounced' },
    );
    expect(storage.savedDocs).toHaveLength(0);

    clock.advanceBy(399);
    expect(storage.savedDocs).toHaveLength(0);
    clock.advanceBy(1);
    expect(storage.savedDocs).toHaveLength(1);
    expect(storage.savedDocs[0]?.root.nodes[0]?.label).toBe('AB');

    // flushSave executes pending debounced save immediately
    store.dispatch(
      { type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label: 'ABC' } },
      { recordUndo: false, saveMode: 'debounced' },
    );
    expect(clock.pendingCount()).toBe(1);
    store.flushSave();
    expect(clock.pendingCount()).toBe(0);
    expect(storage.savedDocs).toHaveLength(2);

    // Save error throttling (15000ms)
    storage.saveResults = [
      { ok: false, error: 'Quota exceeded 1' },
      { ok: false, error: 'Quota exceeded 2' },
      { ok: false, error: 'Quota exceeded 3' },
    ];
    store.dispatch({ type: 'SET_TITLE', title: 'T1' });
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.message).toBe('Quota exceeded 1');

    clock.advanceBy(14999);
    store.dispatch({ type: 'SET_TITLE', title: 'T2' });
    expect(toasts).toHaveLength(1);

    clock.advanceBy(1);
    store.dispatch({ type: 'SET_TITLE', title: 'T3' });
    expect(toasts).toHaveLength(2);
    expect(toasts[1]?.message).toBe('Quota exceeded 3');
  });

  it('coalesces continuous text edits with beginTextEdit and commitTextEdit', () => {
    const doc = makeDoc([makeNode('n1', { label: 'Initial' })]);
    const storage = new MockStorage();
    const clock = new MockClock();
    const store = new AppStore({ storage, ids: createMockIds(), clock, initialDoc: doc });

    store.beginTextEdit();
    store.dispatch(
      { type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label: 'Step' } },
      { recordUndo: false, saveMode: 'debounced' },
    );
    store.dispatch(
      { type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label: 'Step Final' } },
      { recordUndo: false, saveMode: 'debounced' },
    );
    store.commitTextEdit();

    expect(store.getState().history.undoStack).toHaveLength(1);
    expect(storage.savedDocs).toHaveLength(1);
    expect(store.undo()).toBe(true);
    expect(store.getState().doc.root.nodes[0]?.label).toBe('Initial');
  });

  it('handles undo/redo, preserving or clearing views based on layerSignature and pruning invalid selection', () => {
    const doc = makeDoc([makeNode('n1', { label: 'One' })]);
    const store = new AppStore({
      storage: new MockStorage(),
      ids: createMockIds(),
      clock: new MockClock(),
      initialDoc: doc,
    });

    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);

    // Same structure change preserves cached views
    store.setView({ x: 11, y: 22, k: 1 });
    store.dispatch({ type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label: 'Two' } });
    expect(store.undo()).toBe(true);
    expect(store.getState().views['']).toEqual({ x: 11, y: 22, k: 1 });
    expect(store.redo()).toBe(true);
    expect(store.getState().doc.root.nodes[0]?.label).toBe('Two');

    // Structural change (adding subflow) clears views on undo
    store.dispatch({ type: 'ENSURE_SUBFLOW', path: [], nodeId: 'n1' });
    store.setView({ x: 33, y: 44, k: 1.2 });
    expect(store.undo()).toBe(true);
    expect(store.getState().views).toEqual({});

    // Undo removing newly added & selected node clears selection
    const addRes = store.dispatch({ type: 'ADD_NODE', path: [], nodeType: 'step', x: 200, y: 200 });
    expect(store.getState().selection).toEqual({ kind: 'node', id: addRes.createdNodeId });
    expect(store.undo()).toBe(true);
    expect(store.getState().selection).toBeNull();
  });

  it('navigates layers, enters nodes in edit/present modes, follows links with navBack cap 50, and navigates back', () => {
    const subLayer: Layer = { nodes: [makeNode('c1')], edges: [] };
    const doc = makeDoc([
      makeNode('n1', { label: 'Parent', child: subLayer }),
      makeNode('n2', { label: 'Leaf' }),
      makeNode('n3', { label: 'Linker', link: ['n1'] }),
      makeNode('n4', { label: 'SelfLinker', link: [] }),
      makeNode('n5', { label: 'BrokenLinker', link: ['missing'] }),
    ]);
    const store = new AppStore({
      storage: new MockStorage(),
      ids: createMockIds(),
      clock: new MockClock(),
      initialDoc: doc,
    });
    const toasts: ToastEvent[] = [];
    store.onToast((e) => toasts.push(e));

    // Present mode: entering leaf without child emits toast
    store.setMode('present');
    expect(store.getState().mode).toBe('present');
    expect(store.enterNode('n2')).toEqual({ entered: false, createdSubflow: false });
    expect(toasts.at(-1)?.message).toBe('This step has no sub-flow');

    // Edit mode: entering leaf creates subflow and enters
    store.setMode('edit');
    expect(store.enterNode('n2')).toEqual({ entered: true, createdSubflow: true });
    expect(store.getState().path).toEqual(['n2']);
    expect(store.navigateUp()).toBe(true);
    expect(store.getState().path).toEqual([]);
    expect(store.navigateUp()).toBe(false);

    // Entering existing child
    store.setView({ x: 9, y: 9, k: 1 });
    expect(store.enterNode('n1')).toEqual({ entered: true, createdSubflow: false });
    expect(store.getState().path).toEqual(['n1']);

    // Same layer navigation returns direction 'same'
    expect(store.navigateTo(['n1'])).toEqual({ moved: false, direction: 'same' });
    expect(store.navigateTo([])).toEqual({ moved: true, direction: 'out' });

    // followLink validations
    expect(store.followLink('n4')).toBe(false); // same layer
    expect(store.followLink('n5')).toBe(false); // missing target

    // followLink pushes navBack capped at 50 and navigates + toasts
    for (let i = 0; i < 55; i += 1) {
      store.navigateTo([]);
      expect(store.followLink('n3')).toBe(true);
    }
    expect(store.getState().path).toEqual(['n1']);
    expect(store.getState().navBack).toHaveLength(50);
    expect(toasts.some((t) => t.message.includes('Parent'))).toBe(true);

    expect(store.navigateBack()).toBe(true);
    expect(store.getState().path).toEqual([]);
  });

  it('manages collapsed layers, tooltips, subscriptions, and non-overlapping spots', () => {
    const doc = makeDoc([makeNode('n1', { x: 120, y: 160 }), makeNode('n2', { x: 160, y: 160 })]);
    const store = new AppStore({
      storage: new MockStorage(),
      ids: createMockIds(),
      clock: new MockClock(),
      initialDoc: doc,
    });

    const listener = vi.fn();
    const unsub = store.subscribe(listener);
    store.toggleCollapsedLayer('n1');
    expect(store.getState().collapsedLayers['n1']).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    store.showTooltip('n1', false);
    expect(store.getState().tooltip).toEqual({
      nodeId: 'n1',
      layerKey: '',
      locked: false,
      offsetX: null,
      offsetY: null,
    });
    store.setTooltipOffset(12, -8);
    expect(store.getState().tooltip?.offsetX).toBe(12);
    expect(store.getState().tooltip?.offsetY).toBe(-8);
    store.hideTooltip();
    expect(store.getState().tooltip).toBeNull();

    const countBeforeUnsub = listener.mock.calls.length;
    expect(countBeforeUnsub).toBeGreaterThanOrEqual(4);
    unsub();
    store.toggleCollapsedLayer('n1');
    expect(listener).toHaveBeenCalledTimes(countBeforeUnsub);

    // Non-overlapping spot checks
    const clearSpot: Point = store.findNonOverlappingSpot({ x: 400, y: 400 });
    expect(clearSpot).toEqual({ x: 400, y: 400 });

    const spiralSpot = store.findNonOverlappingSpot({ x: 120, y: 160 });
    const collides = store
      .getCurrentLayer()
      .layer.nodes.some(
        (n) => Math.abs(n.x - spiralSpot.x) < 40 && Math.abs(n.y - spiralSpot.y) < 40,
      );
    expect(collides).toBe(false);
    expect(spiralSpot.x % 20).toBe(0);
    expect(spiralSpot.y % 20).toBe(0);
  });

  it('handles async storage save errors, invalid navBack entries, no-op text edits, and undo path invalidation', async () => {
    const child: Layer = { nodes: [makeNode('c1')], edges: [] };
    const doc = makeDoc([
      makeNode('n1', { child, label: 'Sub' }),
      makeNode('n2', { link: ['n1'] }),
    ]);
    const storage = new MockStorage();
    storage.asyncMode = true;
    const clock = new MockClock();
    const store = new AppStore({ storage, ids: createMockIds(), clock, initialDoc: doc });

    const toasts: ToastEvent[] = [];
    store.onToast((e) => toasts.push(e));

    // Async save failure emits toast
    storage.saveResults = [{ ok: false, error: 'Async disk full' }];
    store.dispatch({ type: 'SET_TITLE', title: 'Async Title' });
    await Promise.resolve();
    await Promise.resolve();
    expect(toasts).toEqual([{ message: 'Async disk full', durationMs: 3200 }]);

    // No-op beginTextEdit/commitTextEdit does not push undo
    const undoBefore = store.getState().history.undoStack.length;
    store.beginTextEdit();
    store.commitTextEdit();
    expect(store.getState().history.undoStack).toHaveLength(undoBefore);

    // Undo when currently inside a subflow that didn't exist in prior snapshot resets path to []
    store.dispatch({ type: 'ADD_NODE', path: [], nodeType: 'step', x: 300, y: 300 });
    const addedId = store.getState().selection?.id!;
    store.enterNode(addedId);
    expect(store.getState().path).toEqual([addedId]);
    // Undo ENSURE_SUBFLOW inside enterNode -> path [addedId] no longer exists -> resets to []
    expect(store.undo()).toBe(true);
    expect(store.getState().path).toEqual([]);

    // navigateBack skips invalid entries and returns false when none remain
    const addSub = store.dispatch({ type: 'ADD_NODE', path: [], nodeType: 'step', x: 400, y: 300 });
    const subId = addSub.createdNodeId!;
    store.dispatch({ type: 'ENSURE_SUBFLOW', path: [], nodeId: subId });
    store.navigateTo([subId]);
    const childLinkerId = store.getCurrentLayer().layer.nodes[0]!.id;
    store.dispatch({ type: 'SET_LINK', path: [subId], nodeId: childLinkerId, targetPath: ['n1'] });
    expect(store.followLink(childLinkerId)).toBe(true);
    expect(store.getState().path).toEqual(['n1']);
    expect(store.getState().navBack).toEqual([[subId]]);
    store.dispatch({ type: 'REMOVE_SUBFLOW', path: [], nodeId: subId });
    expect(store.navigateBack()).toBe(false);
    expect(store.getState().navBack).toEqual([]);

    // No-op UI helpers when idle/unchanged
    store.setMode('edit');
    store.select(null);
    store.hideTooltip();
    store.setTooltipOffset(5, 5);
    expect(store.getState().tooltip).toBeNull();
  });
});
