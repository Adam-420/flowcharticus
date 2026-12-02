import { describe, expect, it, vi } from 'vitest';
import {
  FilePermissionError,
  type ConfirmDialogOptions,
  type ConfirmPort,
  type IdGenerator,
} from '../../src/application/ports.js';
import {
  InMemoryChartFile,
  InMemoryChartFiles,
} from '../../src/adapters/storage/memory-chart-files.js';
import type { StoreChangeTopic, ToastEvent } from '../../src/application/inbound-ports.js';
import { AppStore } from '../../src/application/store.js';
import { defaultNodeRegistry } from '../../src/domain/node-registry.js';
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
  it('resets the path to root when a command removes the current layer', () => {
    const childLayer: Layer = { nodes: [makeNode('c1')], edges: [] };
    const doc = makeDoc([makeNode('p1', { child: childLayer })]);
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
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
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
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
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
      initialDoc: doc,
    });

    // ADD_NODE selects created node
    const addRes = store.dispatch({ type: 'ADD_NODE', path: [], nodeType: 'step', x: 500, y: 100 });
    expect(addRes.changed).toBe(true);
    expect(store.getState().selection).toEqual({ kind: 'node', id: addRes.createdNodeId });

    // No-op MOVE_NODE does not push undo
    const prevUndoCount = store['history'].undoStack.length;
    const noopRes = store.dispatch({ type: 'MOVE_NODE', path: [], nodeId: 'n1', x: 100, y: 100 });
    expect(noopRes.changed).toBe(false);
    expect(store['history'].undoStack).toHaveLength(prevUndoCount);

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
    store.toggleNote('n1');
    expect(store.getState().notes).toHaveLength(1);
    store.dispatch({ type: 'DROP_NODE_INTO', path: [], nodeId: 'n1', targetNodeId: 'n2' });
    expect(store.getState().notes).toEqual([]);
    expect(store.getState().selection).toEqual({ kind: 'node', id: 'n2' });

    // DELETE_SELECTION clears selection
    store.dispatch({ type: 'DELETE_SELECTION', path: [], selection: { kind: 'node', id: 'n2' } });
    expect(store.getState().selection).toBeNull();
  });

  it('resets navigation, selection, views, collapsedLayers, and navBack on WRAP_IN_PARENT_LAYER and REPLACE_DOCUMENT', () => {
    const child: Layer = { nodes: [makeNode('c1')], edges: [] };
    const doc = makeDoc([makeNode('p1', { child })]);
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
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

  it('makes one undo step of the changes in an edit session', () => {
    const doc = makeDoc([makeNode('n1', { label: 'Initial' })]);
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
      initialDoc: doc,
    });

    const session = store.beginEditSession();
    for (const label of ['Step', 'Step Final']) {
      session.apply({ type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label } });
    }
    session.end();

    expect(store['history'].undoStack).toHaveLength(1);
    expect(store.undo()).toBe(true);
    expect(store.getState().doc.root.nodes[0]?.label).toBe('Initial');
  });

  it('handles undo/redo, preserving or clearing views based on layerSignature and pruning invalid selection', () => {
    const doc = makeDoc([makeNode('n1', { label: 'One' })]);
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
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
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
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
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
      initialDoc: doc,
    });

    const listener = vi.fn();
    const unsub = store.subscribe(listener);
    store.toggleCollapsedLayer('n1');
    expect(store.getState().collapsedLayers['n1']).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    store.previewNote('n1');
    expect(store.getState().preview).toBe('n1');
    store.toggleNote('n1');
    expect(store.getState().preview).toBeNull();
    expect(store.isNotePinned('n1')).toBe(true);
    store.setNoteOffset('n1', 12, -8);
    expect(store.getState().notes[0]).toMatchObject({ nodeId: 'n1', offsetX: 12, offsetY: -8 });
    store.closeNote('n1');
    expect(store.getState().notes).toEqual([]);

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

  it('handles invalid navBack entries, empty edit sessions, and undo path invalidation', () => {
    const child: Layer = { nodes: [makeNode('c1')], edges: [] };
    const doc = makeDoc([
      makeNode('n1', { child, label: 'Sub' }),
      makeNode('n2', { link: ['n1'] }),
    ]);
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
      initialDoc: doc,
    });

    // A session in which nothing changes does not push undo
    const undoBefore = store['history'].undoStack.length;
    const session = store.beginEditSession();
    session.apply({ type: 'MOVE_NODE', path: [], nodeId: 'n1', x: 100, y: 100 });
    session.end();
    expect(store['history'].undoStack).toHaveLength(undoBefore);

    // Undo when currently inside a subflow that didn't exist in prior snapshot resets path to []
    store.dispatch({ type: 'ADD_NODE', path: [], nodeType: 'step', x: 300, y: 300 });
    const addedId = store.getState().selection!.id;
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
    store.closeNote('nope');
    store.setNoteOffset('nope', 5, 5);
    expect(store.getState().notes).toEqual([]);
  });
});

describe('AppStore chart files', () => {
  function setup() {
    const files = new InMemoryChartFiles();
    const store = new AppStore({ registry: defaultNodeRegistry, files, ids: createMockIds() });
    const toasts: string[] = [];
    store.onToast((event) => toasts.push(event.message));
    return { files, store, toasts };
  }

  function chartFile(name: string, title: string): InMemoryChartFile {
    return new InMemoryChartFile(name, JSON.stringify({ ...makeDoc([makeNode('n1')]), title }));
  }

  const rename = (title: string) => ({ type: 'SET_TITLE', title }) as const;
  const savedTitle = (file: InMemoryChartFile) => (JSON.parse(file.content) as FlowDocument).title;

  it('has no chart, nothing unsaved and nothing to save before a file is chosen', async () => {
    const { files, store } = setup();
    expect(store.canUseFiles()).toBe(true);
    expect(store.hasChart()).toBe(false);
    expect(store.getFileState()).toEqual({ name: null, unsaved: false });
    await expect(store.save()).resolves.toEqual({ status: 'cancelled' });
    expect(files.suggestedNames).toHaveLength(0);
  });

  it('opens a chart file and writes to it only when save is called', async () => {
    const { files, store, toasts } = setup();
    const file = chartFile('lab.json', 'Lab');
    files.nextOpen = file;

    await expect(store.openFile()).resolves.toEqual({ status: 'ok' });
    store.setMode('edit');
    expect(store.getState().doc.title).toBe('Lab');
    expect(store.getFileState()).toEqual({ name: 'lab.json', unsaved: false });

    store.dispatch(rename('Lab 2'));
    expect(file.writes).toHaveLength(0);
    expect(store.getFileState().unsaved).toBe(true);

    await expect(store.save()).resolves.toEqual({ status: 'ok' });
    expect(savedTitle(file)).toBe('Lab 2');
    expect(store.getFileState().unsaved).toBe(false);
    expect(toasts).toContain('Saved');

    // Undoing past the save is an unsaved change; redoing it matches the file again
    store.undo();
    expect(store.getFileState().unsaved).toBe(true);
    store.redo();
    expect(store.getFileState().unsaved).toBe(false);
  });

  it('keeps the current chart when picking is cancelled or the file is not a chart', async () => {
    const { files, store } = setup();
    files.nextOpen = chartFile('lab.json', 'Lab');
    await store.openFile();

    files.nextOpen = null;
    await expect(store.openFile()).resolves.toEqual({ status: 'cancelled' });

    for (const content of ['{not json', '{"title":"No layers"}', '']) {
      const bad = new InMemoryChartFile('bad.json', content);
      files.nextOpen = bad;
      const result = await store.openFile();
      expect(result.status).toBe('failed');
      expect(bad.writes).toHaveLength(0);
    }
    expect(store.getFileState().name).toBe('lab.json');
    expect(store.getState().doc.title).toBe('Lab');
  });

  it('does not let undo carry one file into another', async () => {
    const { files, store } = setup();
    files.nextOpen = chartFile('a.json', 'A');
    await store.openFile();
    store.setMode('edit');
    store.dispatch(rename('A changed'));

    files.nextOpen = chartFile('b.json', 'B');
    await store.openFile();
    expect(store.undo()).toBe(false);
    expect(store.getState().doc.title).toBe('B');
  });

  it('creates a new file containing a blank chart', async () => {
    const { files, store } = setup();
    const file = new InMemoryChartFile('new.json');
    files.nextNew = file;

    await expect(store.createFile()).resolves.toEqual({ status: 'ok' });
    expect(files.suggestedNames).toEqual(['FlowCharticus_My_lab_process.json']);
    expect(savedTitle(file)).toBe('My lab process');
    expect(store.getFileState()).toEqual({ name: 'new.json', unsaved: false });
  });

  it('asks where to save a chart that has no file', async () => {
    const files = new InMemoryChartFiles();
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files,
      ids: createMockIds(100),
      initialDoc: makeDoc([makeNode('x')]),
    });
    expect(store.getFileState()).toEqual({ name: null, unsaved: true });

    files.nextNew = null;
    await expect(store.save()).resolves.toEqual({ status: 'cancelled' });

    const copy = new InMemoryChartFile('copy.json');
    files.nextNew = copy;
    await expect(store.save()).resolves.toEqual({ status: 'ok' });
    expect(savedTitle(copy)).toBe('Test Chart');
    expect(store.getFileState()).toEqual({ name: 'copy.json', unsaved: false });
  });

  it('saves a copy under another name and carries on in the copy', async () => {
    const { files, store, toasts } = setup();
    await expect(store.saveAs()).resolves.toEqual({ status: 'cancelled' });
    const original = chartFile('original.json', 'Original');
    files.nextOpen = original;
    await store.openFile();
    store.setMode('edit');
    store.dispatch(rename('Changed'));

    files.nextNew = null;
    await expect(store.saveAs()).resolves.toEqual({ status: 'cancelled' });
    expect(store.getFileState()).toEqual({ name: 'original.json', unsaved: true });

    const copy = new InMemoryChartFile('copy.json');
    files.nextNew = copy;
    await expect(store.saveAs()).resolves.toEqual({ status: 'ok' });
    expect(toasts.at(-1)).toBe('Saved');
    expect(savedTitle(copy)).toBe('Changed');
    expect(original.writes).toHaveLength(0);
    expect(store.getFileState()).toEqual({ name: 'copy.json', unsaved: false });
    // The history belongs to the same chart, so it is kept
    expect(store.undo()).toBe(true);
  });

  it('reports failed writes and keeps the chart marked unsaved', async () => {
    const { files, store, toasts } = setup();
    const file = chartFile('lab.json', 'Lab');
    files.nextOpen = file;
    await store.openFile();
    store.setMode('edit');
    store.dispatch(rename('Changed'));

    file.failWrite = new Error('disk full');
    await expect(store.save()).resolves.toEqual({
      status: 'failed',
      error: 'Could not save to lab.json: disk full',
    });
    expect(store.getFileState().unsaved).toBe(true);

    file.failWrite = new FilePermissionError();
    await store.save();
    expect(toasts.at(-1)).toBe(
      'Could not save to lab.json: permission to use the file was not granted.',
    );

    file.failWrite = null;
    await expect(store.save()).resolves.toEqual({ status: 'ok' });
  });

  it('reports a file that cannot be created or read', async () => {
    const { files, store } = setup();
    const unwritable = new InMemoryChartFile('locked.json');
    unwritable.failWrite = new Error('locked');
    files.nextNew = unwritable;
    await expect(store.createFile()).resolves.toEqual({
      status: 'failed',
      error: 'Could not create the file: locked',
    });
    expect(store.hasChart()).toBe(false);

    vi.spyOn(files, 'pickOpen').mockRejectedValue('boom');
    await expect(store.openFile()).resolves.toEqual({
      status: 'failed',
      error: 'Could not open the file: unknown error',
    });
  });

  it('finishes overlapping saves in order', async () => {
    const { files, store } = setup();
    const written: string[] = [];
    const delays = [20, 0];
    files.nextOpen = {
      name: 'slow.json',
      read: async () => JSON.stringify(makeDoc()),
      write: async (content: string) => {
        await new Promise((resolve) => setTimeout(resolve, delays.shift()));
        written.push((JSON.parse(content) as FlowDocument).title);
      },
    };
    await store.openFile();
    store.setMode('edit');

    store.dispatch(rename('First'));
    const first = store.save();
    store.dispatch(rename('Second'));
    await Promise.all([first, store.save()]);

    expect(written).toEqual(['First', 'Second']);
    expect(store.getFileState().unsaved).toBe(false);
  });

  it('does not reconnect an old file when another is opened during a save', async () => {
    const { files, store } = setup();
    files.nextOpen = chartFile('lab.json', 'Lab');
    await store.openFile();

    const saving = store.save();
    files.nextOpen = chartFile('other.json', 'Other');
    await Promise.all([saving, store.openFile()]);

    expect(store.getFileState().name).toBe('other.json');
  });

  it('opens only one file explorer at a time', async () => {
    const { files, store } = setup();
    files.nextOpen = chartFile('lab.json', 'Lab');
    const first = store.openFile();
    await expect(store.openFile()).resolves.toEqual({ status: 'cancelled' });
    await expect(first).resolves.toEqual({ status: 'ok' });
  });

  it('copies, cuts and pastes steps in edit mode, keeping the clipboard across charts', async () => {
    const files = new InMemoryChartFiles();
    const store = new AppStore({
      registry: defaultNodeRegistry,
      files,
      ids: createMockIds(100),
      initialDoc: makeDoc([makeNode('n1', { x: 200, y: 200 })]),
    });

    expect(store.copySelection()).toBe(false);
    expect(store.paste({ x: 200, y: 200 })).toBeNull();

    store.select({ kind: 'node', id: 'n1' });
    store.setMode('present');
    expect(store.cutSelection()).toBe(false);
    store.setMode('edit');

    expect(store.cutSelection()).toBe(true);
    expect(store.getCurrentLayer().layer.nodes).toEqual([]);
    store.paste({ x: 200, y: 200 });
    store.paste({ x: 200, y: 200 });
    const [first, second] = store.getCurrentLayer().layer.nodes;
    expect(first!.id).toBe('n1');
    expect(second!.id).not.toBe('n1');
    // The second one is placed clear of the first
    expect(Math.abs(first!.x - second!.x) + Math.abs(first!.y - second!.y)).toBeGreaterThan(60);
    expect(store.getState().selection).toEqual({ kind: 'node', id: second!.id });

    store.undo();
    expect(store.getCurrentLayer().layer.nodes).toHaveLength(1);

    files.nextOpen = new InMemoryChartFile('empty.json', JSON.stringify(makeDoc()));
    await store.openFile();
    expect(store.canPaste()).toBe(true);
    store.paste({ x: 0, y: 0 });
    expect(store.getCurrentLayer().layer.nodes.map((n) => n.label)).toEqual(['Node n1']);
  });
});

describe('AppStore rules', () => {
  const child: Layer = { nodes: [makeNode('c1')], edges: [] };
  const setup = (nodes: FlowNode[] = [makeNode('n1', { x: 200, y: 200 })]) =>
    new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(100),
      initialDoc: makeDoc(nodes),
    });
  const move = (x: number) => ({ type: 'MOVE_NODE', path: [], nodeId: 'n1', x, y: 200 }) as const;
  const steps = (store: AppStore) => store['history'].undoStack.length;

  it('refuses every change to the chart in present mode', () => {
    const store = setup();
    store.dispatch(move(300));
    store.dispatch(move(400));
    store.undo();
    store.setMode('present');
    const { doc } = store.getState();
    const history = store['history'];

    expect(store.dispatch(move(500))).toEqual({ doc, changed: false });
    expect(store.dispatch({ type: 'REPLACE_DOCUMENT', doc: makeDoc() }).changed).toBe(false);
    expect(store.beginEditSession().apply(move(500)).changed).toBe(false);
    expect(store.addNodeAt({ x: 0, y: 0 }).changed).toBe(false);
    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);
    expect(store.getState().doc).toBe(doc);
    expect(store['history']).toBe(history);
  });

  it('starts a new undo step in a session after another change, and after it ends', () => {
    const store = setup();
    const session = store.beginEditSession();
    session.apply(move(220));
    session.apply(move(240));
    expect(steps(store)).toBe(1);

    store.dispatch(move(260));
    session.apply(move(280));
    session.apply(move(300));
    expect(steps(store)).toBe(3);

    store.undo();
    session.apply(move(320));
    expect(steps(store)).toBe(3);

    session.end();
    session.apply(move(340));
    session.apply(move(360));
    expect(steps(store)).toBe(5);
  });

  it('keeps a step active in present mode, and after going up the one just left', () => {
    const store = setup([makeNode('a'), makeNode('b', { x: 400, child })]);
    expect(store.getState().selection).toBeNull();
    store.setMode('present');
    expect(store.getState().selection).toEqual({ kind: 'node', id: 'a' });
    store.enterNode('b');
    expect(store.getState().selection).toEqual({ kind: 'node', id: 'c1' });
    store.navigateUp();
    expect(store.getState().selection).toEqual({ kind: 'node', id: 'b' });
  });

  it('highlights the start of a chart opened while inside a sub-flow', async () => {
    const files = new InMemoryChartFiles();
    const store = new AppStore({ registry: defaultNodeRegistry, files, ids: createMockIds() });
    // Two copies of one chart share ids, as after Save as
    const doc = makeDoc([makeNode('a'), makeNode('b', { x: 400, child })]);
    files.nextOpen = new InMemoryChartFile('a.json', JSON.stringify(doc));
    await store.openFile();
    store.enterNode('b');
    await store.openFile();
    expect(store.getState().path).toEqual([]);
    expect(store.getState().selection).toEqual({ kind: 'node', id: 'a' });
  });

  it('shows notes only for a step that has some or is already pinned', () => {
    const store = setup([makeNode('a', { note: 'Why' }), makeNode('b')]);
    const toasts: string[] = [];
    store.onToast((event) => toasts.push(event.message));
    store.requestNote('b');
    expect(toasts).toEqual(['This step has no notes']);
    store.requestNote('a');
    expect(store.isNotePinned('a')).toBe(true);
    store.dispatch({ type: 'UPDATE_NODE', path: [], nodeId: 'a', patch: { note: '' } });
    store.requestNote('a');
    expect(store.isNotePinned('a')).toBe(false);
  });

  it('asks before discarding only when something is unsaved', async () => {
    const asked: ConfirmDialogOptions[] = [];
    const dialog: ConfirmPort = {
      confirm: async (options) => {
        asked.push(options);
        return false;
      },
    };
    const empty = new AppStore({
      registry: defaultNodeRegistry,
      files: new InMemoryChartFiles(),
      ids: createMockIds(),
    });
    await expect(empty.confirmDiscard(dialog)).resolves.toBe(true);
    expect(asked).toHaveLength(0);
    await expect(setup().confirmDiscard(dialog)).resolves.toBe(false);
    expect(asked[0]).toMatchObject({ title: 'Discard unsaved changes?', danger: true });
  });

  it('opens the first chart ready to present, keeps the mode after, and edits a new one', async () => {
    const files = new InMemoryChartFiles();
    const store = new AppStore({ registry: defaultNodeRegistry, files, ids: createMockIds() });
    files.nextOpen = new InMemoryChartFile('a.json', JSON.stringify(makeDoc([makeNode('n1')])));
    await store.openFile();
    expect(store.getState().mode).toBe('present');
    store.setMode('edit');
    await store.openFile();
    expect(store.getState().mode).toBe('edit');
    store.setMode('present');
    await store.openFile();
    expect(store.getState().mode).toBe('present');
    files.nextNew = new InMemoryChartFile('new.json');
    await store.createFile();
    expect(store.getState().mode).toBe('edit');
  });

  it('adds steps near a point or at it, using the default type', () => {
    const store = setup();
    const added = () => store.getCurrentLayer().layer.nodes.at(-1)!;
    store.addNodeNear('dec', { x: 200, y: 200 });
    expect(added().type).toBe('dec');
    expect(added()).not.toMatchObject({ x: 200, y: 200 });
    store.addNodeAt({ x: 509, y: 311 });
    expect(added()).toMatchObject({ type: 'step', x: 500, y: 320 });
    store.addConnectedNode('n1', { x: 700, y: 200 });
    expect(added()).toMatchObject({ type: 'step', x: 700, y: 200 });
  });

  it('says what happened when a step is dropped into another', () => {
    const store = setup([makeNode('a'), makeNode('b', { x: 400 })]);
    store.dispatch({ type: 'ADD_EDGE', path: [], from: 'a', to: 'b' });
    const toasts: ToastEvent[] = [];
    store.onToast((event) => toasts.push(event));
    store.dropNodeInto('a', 'b');
    expect(toasts).toEqual([
      {
        message:
          'Moved \u201cNode a\u201d into \u201cNode b\u201d (new sub-flow); 1 connection removed',
        durationMs: 4200,
      },
    ]);
  });
});
