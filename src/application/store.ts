import { createBlankDocument } from '../domain/codec.js';
import { executeCommand, type CommandResult, type DocumentCommand } from '../domain/commands.js';
import { fitViewport, snapToGrid } from '../domain/geometry.js';
import {
  beginPendingEdit,
  commitPendingEdit,
  createHistory,
  pushSnapshot,
  redoHistory,
  undoHistory,
  type HistoryState,
} from '../domain/history.js';
import { defaultNodeRegistry, type NodeTypeRegistry } from '../domain/node-registry.js';
import {
  findEdge,
  findNode,
  getLayerAt,
  getLayerNames,
  isSamePath,
  layerSignature,
  pathKey,
} from '../domain/tree.js';
import type {
  AppMode,
  FlowDocument,
  IdGenerator,
  LayerContext,
  LayerPath,
  Point,
  Rect,
  Selection,
  Viewport,
} from '../domain/types.js';
import type { ClockPort, StoragePort, StorageSaveResult } from './ports.js';

const SAVE_DEBOUNCE_MS = 400;
const SAVE_ERROR_THROTTLE_MS = 15_000;
const DEFAULT_TOAST_DURATION_MS = 3200;
const BOOTSTRAP_WARNING_DURATION_MS = 9000;
const MAX_NAV_BACK = 50;
const OVERLAP_GUARD_PX = 40;
const MAX_SPIRAL_STEPS = 40;

const SPIRAL_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/** Active node tooltip state tracked by AppStore. */
export type TooltipState = {
  readonly nodeId: string;
  readonly layerKey: string;
  readonly locked: boolean;
  readonly offsetX: number | null;
  readonly offsetY: number | null;
} | null;

/** Granular change topics emitted to store subscribers. */
export type StoreChangeTopic =
  | 'doc'
  | 'selection'
  | 'navigation'
  | 'view'
  | 'mode'
  | 'tooltip'
  | 'outline'
  | 'toast';

/** Toast notification payload emitted by AppStore. */
export interface ToastEvent {
  readonly message: string;
  readonly durationMs: number;
}

/** Readonly snapshot of the full application state. */
export interface AppState {
  readonly doc: FlowDocument;
  readonly path: LayerPath;
  readonly selection: Selection;
  readonly mode: AppMode;
  readonly views: Readonly<Record<string, Viewport>>;
  readonly navBack: readonly LayerPath[];
  readonly collapsedLayers: Readonly<Record<string, boolean>>;
  readonly tooltip: TooltipState;
  readonly history: HistoryState;
}

/** Dependencies and optional initial document for constructing an AppStore. */
export interface AppStoreOptions {
  readonly storage: StoragePort;
  readonly ids: IdGenerator;
  readonly clock: ClockPort;
  readonly registry?: NodeTypeRegistry;
  readonly initialDoc?: FlowDocument;
}

/** Options controlling undo history and persistence behavior during dispatch. */
export interface DispatchOptions {
  readonly recordUndo?: boolean;
  readonly saveMode?: 'immediate' | 'debounced' | 'none';
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as PromiseLike<T>).then === 'function'
  );
}

function isSameSelection(first: Selection, second: Selection): boolean {
  if (first === null || second === null) {
    return first === second;
  }
  return first.kind === second.kind && first.id === second.id;
}

function createEmptyPlaceholderDocument(): FlowDocument {
  return {
    title: 'My lab process',
    root: { nodes: [], edges: [] },
  };
}

/** Central reactive application store orchestrating document commands, history, navigation, and persistence. */
export class AppStore {
  private readonly storage: StoragePort;
  private readonly ids: IdGenerator;
  private readonly clock: ClockPort;
  private readonly registry: NodeTypeRegistry;

  private doc: FlowDocument;
  private path: LayerPath = [];
  private selection: Selection = null;
  private mode: AppMode = 'edit';
  private views: Record<string, Viewport> = {};
  private navBack: LayerPath[] = [];
  private collapsedLayers: Record<string, boolean> = {};
  private tooltip: TooltipState = null;
  private history: HistoryState = createHistory();

  private saveTimerId: number | null = null;
  private lastSaveErrorToastAt: number | null = null;

  private readonly subscribers = new Set<(topics: ReadonlySet<StoreChangeTopic>) => void>();
  private readonly toastListeners = new Set<(event: ToastEvent) => void>();

  constructor(options: AppStoreOptions) {
    this.storage = options.storage;
    this.ids = options.ids;
    this.clock = options.clock;
    this.registry = options.registry ?? defaultNodeRegistry;
    this.doc = options.initialDoc ?? createEmptyPlaceholderDocument();
  }

  /** Loads the initial document from StoragePort, falling back to a blank document if empty. */
  async bootstrap(): Promise<void> {
    const result = await this.storage.load(this.ids);
    this.clearPendingSaveTimer();
    this.doc = result.document ?? createBlankDocument(this.ids);
    this.path = [];
    this.selection = null;
    this.views = {};
    this.navBack = [];
    this.collapsedLayers = {};
    this.tooltip = null;
    this.history = createHistory();

    this.notify(['doc', 'selection', 'navigation', 'view', 'outline', 'tooltip']);

    if (result.warning) {
      this.emitToast(result.warning, BOOTSTRAP_WARNING_DURATION_MS);
    }
  }

  /** Returns a readonly snapshot of the current application state. */
  getState(): AppState {
    return {
      doc: this.doc,
      path: this.path,
      selection: this.selection,
      mode: this.mode,
      views: this.views,
      navBack: this.navBack,
      collapsedLayers: this.collapsedLayers,
      tooltip: this.tooltip,
      history: this.history,
    };
  }

  /** Resolves the current LayerContext, resetting path to root if it has become invalid. */
  getCurrentLayer(): LayerContext {
    const context = getLayerAt(this.doc, this.path);
    if (context !== null) {
      return context;
    }
    this.path = [];
    const rootContext = getLayerAt(this.doc, []);
    if (rootContext === null) {
      return { layer: this.doc.root, parents: [] };
    }
    return rootContext;
  }

  /** Returns the cached viewport for the current layer, or computes and caches it via fitViewport. */
  getView(viewportRect: Rect): Viewport {
    const context = this.getCurrentLayer();
    const key = pathKey(this.path);
    const existing = this.views[key];
    if (existing !== undefined) {
      return existing;
    }
    const fitted = fitViewport(context.layer, viewportRect, this.registry);
    this.views = { ...this.views, [key]: fitted };
    return fitted;
  }

  /** Updates the cached viewport for the current layer and notifies 'view' subscribers. */
  setView(view: Viewport): void {
    this.getCurrentLayer();
    const key = pathKey(this.path);
    this.views = { ...this.views, [key]: view };
    this.notify(['view']);
  }

  /** Recomputes and caches the fitted viewport for the current layer and notifies 'view' subscribers. */
  resetCurrentView(viewportRect: Rect): Viewport {
    const context = this.getCurrentLayer();
    const key = pathKey(this.path);
    const fitted = fitViewport(context.layer, viewportRect, this.registry);
    this.views = { ...this.views, [key]: fitted };
    this.notify(['view']);
    return fitted;
  }

  /** Clears all cached layer viewports and notifies 'view' subscribers. */
  clearAllViews(): void {
    this.views = {};
    this.notify(['view']);
  }

  /** Executes a DocumentCommand, updates derived state, records undo history, and persists changes. */
  dispatch(command: DocumentCommand, options: DispatchOptions = {}): CommandResult {
    const recordUndo = options.recordUndo ?? true;
    const saveMode = options.saveMode ?? 'immediate';

    const prevDoc = this.doc;
    const result = executeCommand(prevDoc, command, this.ids, this.registry);

    if (!result.changed) {
      if (command.type === 'FLIP_EDGE' && result.error) {
        this.emitToast(result.error);
      }
      return result;
    }

    if (recordUndo) {
      this.history = pushSnapshot(this.history, prevDoc);
    }
    this.doc = result.doc;

    const topics = new Set<StoreChangeTopic>(['doc', 'outline']);
    this.applyPostCommandConsistency(command, result, topics);
    this.persistWithMode(saveMode);
    this.notify(topics);

    return result;
  }

  /** Captures a pending undo snapshot before a continuous text-editing session. */
  beginTextEdit(): void {
    this.history = beginPendingEdit(this.history, this.doc);
  }

  /** Commits any pending text-edit snapshot if the document changed, and flushes pending debounced saves. */
  commitTextEdit(): void {
    this.history = commitPendingEdit(this.history, this.doc);
    this.flushSave();
  }

  /** Immediately runs any pending debounced save timer. */
  flushSave(): void {
    if (this.saveTimerId !== null) {
      this.clearPendingSaveTimer();
      this.saveNow();
    }
  }

  /** Reverts to the previous undo snapshot if available, returning true when applied. */
  undo(): boolean {
    const prevSignature = layerSignature(this.doc);
    const transition = undoHistory(this.history, this.doc);
    if (transition === null) {
      return false;
    }
    this.applyHistoryTransition(transition.history, transition.doc, prevSignature);
    return true;
  }

  /** Re-applies the next redo snapshot if available, returning true when applied. */
  redo(): boolean {
    const prevSignature = layerSignature(this.doc);
    const transition = redoHistory(this.history, this.doc);
    if (transition === null) {
      return false;
    }
    this.applyHistoryTransition(transition.history, transition.doc, prevSignature);
    return true;
  }

  /** Switches between 'edit' and 'present' modes. */
  setMode(mode: AppMode): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    this.notify(['mode']);
  }

  /** Updates the current node/edge selection. */
  select(selection: Selection): void {
    if (isSameSelection(this.selection, selection)) {
      return;
    }
    this.selection = selection;
    this.notify(['selection']);
  }

  /** Navigates to the given LayerPath, clearing selection, target cached view, and active tooltip. */
  navigateTo(path: LayerPath): { readonly moved: boolean; readonly direction: 'in' | 'out' | 'same' } {
    if (isSamePath(this.path, path) || getLayerAt(this.doc, path) === null) {
      return { moved: false, direction: 'same' };
    }

    const direction: 'in' | 'out' = path.length < this.path.length ? 'out' : 'in';
    const topics = new Set<StoreChangeTopic>(['navigation']);

    this.path = path.slice();
    if (this.selection !== null) {
      this.selection = null;
      topics.add('selection');
    }

    const targetKey = pathKey(this.path);
    if (Object.prototype.hasOwnProperty.call(this.views, targetKey)) {
      const nextViews = { ...this.views };
      delete nextViews[targetKey];
      this.views = nextViews;
      topics.add('view');
    }

    if (this.tooltip !== null) {
      this.tooltip = null;
      topics.add('tooltip');
    }

    this.notify(topics);
    return { moved: true, direction };
  }

  /** Navigates up one layer toward root, returning false if already at root. */
  navigateUp(): boolean {
    if (this.path.length === 0) {
      return false;
    }
    return this.navigateTo(this.path.slice(0, -1)).moved;
  }

  /** Enters a node's sub-flow, creating one in edit mode or showing a toast in present mode if absent. */
  enterNode(nodeId: string): { readonly entered: boolean; readonly createdSubflow: boolean } {
    const context = this.getCurrentLayer();
    const node = findNode(context.layer, nodeId);
    if (!node) {
      return { entered: false, createdSubflow: false };
    }

    if (node.child === null) {
      if (this.mode === 'present') {
        this.emitToast('This step has no sub-flow');
        return { entered: false, createdSubflow: false };
      }
      const ensureResult = this.dispatch({ type: 'ENSURE_SUBFLOW', path: this.path, nodeId });
      if (!ensureResult.changed && !findNode(this.getCurrentLayer().layer, nodeId)?.child) {
        return { entered: false, createdSubflow: false };
      }
      const nav = this.navigateTo([...this.path, nodeId]);
      return { entered: nav.moved, createdSubflow: true };
    }

    const nav = this.navigateTo([...this.path, nodeId]);
    return { entered: nav.moved, createdSubflow: false };
  }

  /** Follows a node's cross-layer link, pushing the current path to navBack (max 50) and emitting a toast. */
  followLink(nodeId: string): boolean {
    const context = this.getCurrentLayer();
    const node = findNode(context.layer, nodeId);
    if (!node || node.link === null) {
      return false;
    }

    const targetPath = node.link;
    if (isSamePath(this.path, targetPath)) {
      return false;
    }
    if (getLayerAt(this.doc, targetPath) === null) {
      this.emitToast('Linked layer no longer exists');
      return false;
    }

    const nextBack = [...this.navBack, this.path.slice()];
    this.navBack = nextBack.length > MAX_NAV_BACK ? nextBack.slice(nextBack.length - MAX_NAV_BACK) : nextBack;

    const nav = this.navigateTo(targetPath);
    if (!nav.moved) {
      return false;
    }

    const names = getLayerNames(this.doc, targetPath);
    const targetName = names?.[names.length - 1] ?? 'linked layer';
    this.emitToast(`Followed link to "${targetName}"`);
    return true;
  }

  /** Pops the navigation back-stack to return to the previously linked layer. */
  navigateBack(): boolean {
    let poppedAny = false;
    while (this.navBack.length > 0) {
      const target = this.navBack[this.navBack.length - 1];
      this.navBack = this.navBack.slice(0, -1);
      poppedAny = true;
      if (target !== undefined && getLayerAt(this.doc, target) !== null) {
        return this.navigateTo(target).moved;
      }
    }
    if (poppedAny) {
      this.notify(['navigation']);
    }
    return false;
  }

  /** Toggles collapsed state for a layer key in the outline tree. */
  toggleCollapsedLayer(key: string): void {
    this.collapsedLayers = {
      ...this.collapsedLayers,
      [key]: !this.collapsedLayers[key],
    };
    this.notify(['outline']);
  }

  /** Shows or locks the info tooltip for a node in the current layer. */
  showTooltip(nodeId: string, locked: boolean): void {
    this.getCurrentLayer();
    this.tooltip = {
      nodeId,
      layerKey: pathKey(this.path),
      locked,
      offsetX: null,
      offsetY: null,
    };
    this.notify(['tooltip']);
  }

  /** Hides the active tooltip if visible. */
  hideTooltip(): void {
    if (this.tooltip === null) {
      return;
    }
    this.tooltip = null;
    this.notify(['tooltip']);
  }

  /** Updates the dragged offset of the active tooltip. */
  setTooltipOffset(dx: number, dy: number): void {
    if (this.tooltip === null) {
      return;
    }
    this.tooltip = {
      ...this.tooltip,
      offsetX: dx,
      offsetY: dy,
    };
    this.notify(['tooltip']);
  }

  /** Emits a toast notification to toast listeners and 'toast' store subscribers. */
  emitToast(message: string, durationMs = DEFAULT_TOAST_DURATION_MS): void {
    const event: ToastEvent = { message, durationMs };
    for (const listener of this.toastListeners) {
      listener(event);
    }
    this.notify(['toast']);
  }

  /** Subscribes to store change topic batches, returning an unsubscribe callback. */
  subscribe(listener: (topics: ReadonlySet<StoreChangeTopic>) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  /** Subscribes to toast notification events, returning an unsubscribe callback. */
  onToast(listener: (event: ToastEvent) => void): () => void {
    this.toastListeners.add(listener);
    return () => {
      this.toastListeners.delete(listener);
    };
  }

  /** Finds a grid-snapped point near centerWorld that does not overlap existing nodes within 40px. */
  findNonOverlappingSpot(centerWorld: Point): Point {
    const { layer } = this.getCurrentLayer();
    const baseX = snapToGrid(centerWorld.x);
    const baseY = snapToGrid(centerWorld.y);

    const overlaps = (x: number, y: number): boolean =>
      layer.nodes.some(
        (node) =>
          Math.abs(node.x - x) < OVERLAP_GUARD_PX && Math.abs(node.y - y) < OVERLAP_GUARD_PX,
      );

    if (!overlaps(baseX, baseY)) {
      return { x: baseX, y: baseY };
    }

    let curX = baseX;
    let curY = baseY;
    let dirIndex = 0;
    let legLength = 1;
    let stepsInLeg = 0;
    let legsCompleted = 0;

    for (let step = 0; step < MAX_SPIRAL_STEPS; step += 1) {
      const dir = SPIRAL_DIRS[dirIndex];
      if (dir !== undefined) {
        curX += dir[0] * OVERLAP_GUARD_PX;
        curY += dir[1] * OVERLAP_GUARD_PX;
      }
      if (!overlaps(curX, curY)) {
        return { x: curX, y: curY };
      }
      stepsInLeg += 1;
      if (stepsInLeg >= legLength) {
        stepsInLeg = 0;
        dirIndex = (dirIndex + 1) % SPIRAL_DIRS.length;
        legsCompleted += 1;
        if (legsCompleted % 2 === 0) {
          legLength += 1;
        }
      }
    }

    return { x: curX, y: curY };
  }

  private applyPostCommandConsistency(
    command: DocumentCommand,
    result: CommandResult,
    topics: Set<StoreChangeTopic>,
  ): void {
    switch (command.type) {
      case 'ADD_NODE':
      case 'ADD_CONNECTED_NODE':
        if (result.createdNodeId) {
          this.selection = { kind: 'node', id: result.createdNodeId };
          topics.add('selection');
        }
        break;
      case 'ADD_EDGE':
        if (result.createdEdgeId) {
          this.selection = { kind: 'edge', id: result.createdEdgeId };
          topics.add('selection');
        }
        break;
      case 'DELETE_SELECTION':
        if (this.selection !== null) {
          this.selection = null;
          topics.add('selection');
        }
        if (
          this.tooltip !== null &&
          command.selection.kind === 'node' &&
          this.tooltip.nodeId === command.selection.id
        ) {
          this.tooltip = null;
          topics.add('tooltip');
        }
        break;
      case 'DROP_NODE_INTO':
        if (this.tooltip !== null) {
          this.tooltip = null;
          topics.add('tooltip');
        }
        this.selection = { kind: 'node', id: command.targetNodeId };
        topics.add('selection');
        break;
      case 'WRAP_IN_PARENT_LAYER':
      case 'REPLACE_DOCUMENT':
        this.path = [];
        this.selection = null;
        this.views = {};
        this.collapsedLayers = {};
        this.navBack = [];
        if (this.tooltip !== null) {
          this.tooltip = null;
          topics.add('tooltip');
        }
        topics.add('navigation');
        topics.add('selection');
        topics.add('view');
        break;
      default:
        break;
    }

    if (getLayerAt(this.doc, this.path) === null) {
      this.path = [];
      topics.add('navigation');
    }
  }

  private applyHistoryTransition(
    nextHistory: HistoryState,
    nextDoc: FlowDocument,
    prevSignature: string,
  ): void {
    this.history = nextHistory;
    this.doc = nextDoc;

    const topics = new Set<StoreChangeTopic>(['doc', 'outline']);
    if (layerSignature(this.doc) !== prevSignature) {
      this.views = {};
      topics.add('view');
    }

    if (getLayerAt(this.doc, this.path) === null) {
      this.path = [];
      topics.add('navigation');
    }

    const currentLayer = this.getCurrentLayer().layer;
    if (this.selection !== null) {
      const valid =
        this.selection.kind === 'node'
          ? findNode(currentLayer, this.selection.id) !== undefined
          : findEdge(currentLayer, this.selection.id) !== undefined;
      if (!valid) {
        this.selection = null;
        topics.add('selection');
      }
    }

    if (this.tooltip !== null) {
      const stillVisible =
        this.tooltip.layerKey === pathKey(this.path) &&
        findNode(currentLayer, this.tooltip.nodeId) !== undefined;
      if (!stillVisible) {
        this.tooltip = null;
        topics.add('tooltip');
      }
    }

    this.saveNow();
    this.notify(topics);
  }

  private persistWithMode(saveMode: 'immediate' | 'debounced' | 'none'): void {
    if (saveMode === 'immediate') {
      this.saveNow();
    } else if (saveMode === 'debounced') {
      this.saveDebounced();
    }
  }

  private clearPendingSaveTimer(): void {
    if (this.saveTimerId !== null) {
      this.clock.clearTimeout(this.saveTimerId);
      this.saveTimerId = null;
    }
  }

  private saveDebounced(): void {
    this.clearPendingSaveTimer();
    this.saveTimerId = this.clock.setTimeout(() => {
      this.saveTimerId = null;
      this.saveNow();
    }, SAVE_DEBOUNCE_MS);
  }

  private saveNow(): void {
    this.clearPendingSaveTimer();
    try {
      const outcome = this.storage.save(this.doc);
      if (isPromiseLike(outcome)) {
        void outcome.then(
          (res) => this.handleSaveResult(res),
          (err: unknown) => this.handleSaveFailure(err),
        );
      } else {
        this.handleSaveResult(outcome);
      }
    } catch (err: unknown) {
      this.handleSaveFailure(err);
    }
  }

  private handleSaveResult(result: StorageSaveResult): void {
    if (!result.ok) {
      this.maybeEmitSaveErrorToast(result.error ?? 'Unable to save changes');
    }
  }

  private handleSaveFailure(error: unknown): void {
    const message = error instanceof Error ? error.message : 'Unable to save changes';
    this.maybeEmitSaveErrorToast(message);
  }

  private maybeEmitSaveErrorToast(message: string): void {
    const now = this.clock.now();
    if (
      this.lastSaveErrorToastAt === null ||
      now - this.lastSaveErrorToastAt >= SAVE_ERROR_THROTTLE_MS
    ) {
      this.lastSaveErrorToastAt = now;
      this.emitToast(message);
    }
  }

  private notify(topics: Iterable<StoreChangeTopic>): void {
    const topicSet = new Set(topics);
    if (topicSet.size === 0) {
      return;
    }
    for (const listener of this.subscribers) {
      listener(topicSet);
    }
  }
}
