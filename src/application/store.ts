import { createBlankDocument, normalizeDocument, serializeDocument } from '../domain/codec.js';
import { executeCommand, type CommandResult, type DocumentCommand } from '../domain/commands.js';
import { sanitizeFileName } from '../domain/file-name.js';
import { findClearSpot, fitViewport, panToShow, snapToGrid } from '../domain/geometry.js';
import {
  canRedo,
  canUndo,
  createHistory,
  pushSnapshot,
  redoHistory,
  undoHistory,
  type HistoryState,
} from '../domain/history.js';
import { DEFAULT_NODE_TYPE, type NodeTypeRegistry } from '../domain/node-registry.js';
import { hasNotes } from '../domain/notes.js';
import {
  nextActiveStep,
  nodeInDirection,
  startNode,
  type Direction,
} from '../domain/spatial-navigation.js';
import { turnPositions } from '../domain/symmetric-layout.js';
import {
  collectLayers,
  countDeep,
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
  DeepCount,
  FlowDocument,
  FlowEdge,
  FlowNode,
  IdGenerator,
  Layer,
  LayerContext,
  LayerEntry,
  LayerPath,
  NodeSide,
  NodeTypeId,
  Point,
  Rect,
  Selection,
  Viewport,
} from '../domain/types.js';
import type {
  AppPorts,
  AppState,
  EditSession,
  FileResult,
  FileState,
  NoteCard,
  StoreChangeTopic,
  ToastEvent,
} from './inbound-ports.js';
import {
  FilePermissionError,
  type ChartFile,
  type ChartFilePort,
  type ConfirmPort,
} from './ports.js';

const DEFAULT_TOAST_DURATION_MS = 3200;
const SAVE_ERROR_DURATION_MS = 9000;
const DROP_TOAST_DURATION_MS = 4200;
const MAX_NAV_BACK = 50;
const OVERLAP_GUARD_PX = 40;
const MAX_SPIRAL_STEPS = 40;

const SPIRAL_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/** A step, with everything under it, waiting to be pasted. */
interface ClipboardEntry {
  readonly node: FlowNode;
  readonly sourcePath: LayerPath;
  readonly cut: boolean;
  /** The chart it was taken from. */
  readonly generation: number;
}

/** Dependencies and optional initial document for constructing an AppStore. */
export interface AppStoreOptions {
  readonly files: ChartFilePort;
  readonly ids: IdGenerator;
  readonly registry: NodeTypeRegistry;
  readonly initialDoc?: FlowDocument;
}

function failed(prefix: string, error: unknown): FileResult {
  if (error instanceof FilePermissionError) {
    return { status: 'failed', error: `${prefix}: permission to use the file was not granted.` };
  }
  const detail = error instanceof Error ? error.message : 'unknown error';
  return { status: 'failed', error: `${prefix}: ${detail}` };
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
export class AppStore implements AppPorts {
  private readonly files: ChartFilePort;
  private readonly ids: IdGenerator;
  private readonly registry: NodeTypeRegistry;

  private doc: FlowDocument;
  private path: LayerPath = [];
  private selection: Selection = null;
  private mode: AppMode = 'edit';
  private views: Record<string, Viewport> = {};
  private navBack: LayerPath[] = [];
  private collapsedLayers: Record<string, boolean> = {};
  private notes: readonly NoteCard[] = [];
  private preview: string | null = null;
  /** Kept when another chart is opened, so steps can be carried between charts. */
  private clipboard: ClipboardEntry | null = null;
  private history: HistoryState = createHistory();
  /** The path when the active step was last considered. */
  private activeStepPath: LayerPath = [];

  private file: ChartFile | null = null;
  /** Serialized chart as last read from or written to the file. */
  private savedContent: string | null = null;
  private chartLoaded: boolean;
  /** Changes whenever the chart is swapped, so a slow save cannot reconnect an old file. */
  private chartGeneration = 0;
  private saveQueue: Promise<unknown> = Promise.resolve();
  private picking = false;

  private readonly subscribers = new Set<(topics: ReadonlySet<StoreChangeTopic>) => void>();
  private readonly toastListeners = new Set<(event: ToastEvent) => void>();

  constructor(options: AppStoreOptions) {
    this.files = options.files;
    this.ids = options.ids;
    this.registry = options.registry;
    this.doc = options.initialDoc ?? createEmptyPlaceholderDocument();
    this.chartLoaded = options.initialDoc !== undefined;
  }

  /** Whether this browser can read and write chart files. */
  canUseFiles(): boolean {
    return this.files.isSupported();
  }

  /** Whether a chart has been opened or created yet. */
  hasChart(): boolean {
    return this.chartLoaded;
  }

  /** The connected file name, and whether there is anything that has not been saved to it. */
  getFileState(): FileState {
    const unsaved =
      this.chartLoaded && (this.file === null || serializeDocument(this.doc) !== this.savedContent);
    return { name: this.file?.name ?? null, unsaved };
  }

  /** Resolves true when there is nothing unsaved to lose, or the user agrees to lose it. */
  async confirmDiscard(dialog: ConfirmPort): Promise<boolean> {
    if (!this.getFileState().unsaved) {
      return true;
    }
    return dialog.confirm({
      title: 'Discard unsaved changes?',
      message: 'Your latest changes have not been saved and will be lost.',
      confirmLabel: 'Discard',
      danger: true,
    });
  }

  /**
   * Lets the user pick a chart file and connects to it. The current chart is kept on failure.
   * The first chart opens ready to present; later ones keep the mode in use.
   */
  async openFile(): Promise<FileResult> {
    return this.whilePicking(async () => {
      const file = await this.files.pickOpen();
      if (!file) return { status: 'cancelled' };

      const text = await file.read();
      let doc: FlowDocument | null;
      try {
        doc = normalizeDocument(JSON.parse(text), this.ids, this.registry);
      } catch {
        doc = null;
      }
      if (!doc) {
        const error = `${file.name} is not a Flow~Charticus chart. It was left unchanged.`;
        return { status: 'failed', error };
      }

      const first = !this.chartLoaded;
      this.connect(file, doc);
      if (first) this.setMode('present');
      return { status: 'ok' };
    }, 'Could not open the file');
  }

  /**
   * Lets the user choose where to create a blank chart, writes it and connects to it. A blank
   * chart is for editing.
   */
  async createFile(): Promise<FileResult> {
    return this.whilePicking(async () => {
      const doc = createBlankDocument(this.ids);
      const file = await this.files.pickNew(sanitizeFileName(doc.title));
      if (!file) return { status: 'cancelled' };

      await file.write(serializeDocument(doc, 2));
      this.connect(file, doc);
      this.setMode('edit');
      return { status: 'ok' };
    }, 'Could not create the file');
  }

  /** Writes the chart to the connected file, asking where to save it if none is connected. */
  async save(): Promise<FileResult> {
    if (!this.chartLoaded) {
      return { status: 'cancelled' };
    }
    return this.report(
      this.file === null
        ? await this.saveAsNewFile()
        : await this.writeChart(this.file, this.chartGeneration),
    );
  }

  /** Tells the user how a save went. */
  private report(result: FileResult): FileResult {
    if (result.status === 'failed') {
      this.emitToast(result.error, SAVE_ERROR_DURATION_MS);
    } else if (result.status === 'ok') {
      this.emitToast('Saved');
    }
    return result;
  }

  /** Writes the chart to a file the user picks, and carries on working in that one. */
  async saveAs(): Promise<FileResult> {
    if (!this.chartLoaded) {
      return { status: 'cancelled' };
    }
    return this.report(await this.saveAsNewFile());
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
      notes: this.notes,
      preview: this.preview,
    };
  }

  /** Resolves the LayerContext for the current path, falling back to root. Does not change state. */
  getCurrentLayer(): LayerContext {
    return getLayerAt(this.doc, this.path) ?? { layer: this.doc.root, parents: [] };
  }

  findStep(nodeId: string): FlowNode | undefined {
    return findNode(this.getCurrentLayer().layer, nodeId);
  }

  findConnection(edgeId: string): FlowEdge | undefined {
    return findEdge(this.getCurrentLayer().layer, edgeId);
  }

  getLayerNames(path: LayerPath): string[] | null {
    return getLayerNames(this.doc, path);
  }

  getLayerName(path: LayerPath): string | null {
    const nodeId = path[path.length - 1];
    if (nodeId === undefined) return this.doc.title;
    const parent = getLayerAt(this.doc, path.slice(0, -1));
    return (parent && findNode(parent.layer, nodeId)?.label) ?? null;
  }

  getLayers(): readonly LayerEntry[] {
    return collectLayers(this.doc);
  }

  countBelow(layer: Layer): DeepCount {
    return countDeep(layer);
  }

  getTurnPositions(): number {
    return turnPositions(this.getCurrentLayer().layer);
  }

  fitWithin(viewportRect: Rect): Viewport {
    return fitViewport(this.getCurrentLayer().layer, viewportRect, this.registry);
  }

  panToNode(nodeId: string, viewportRect: Rect): 'panned' | 'in-view' | 'skipped' {
    const node = this.findStep(nodeId);
    if (!node || viewportRect.width <= 0) return 'skipped';
    const view = this.getOrFitView(viewportRect);
    const next = panToShow(view, node, this.registry.get(node.type).size, viewportRect);
    if (next === view) return 'in-view';
    this.setView(next);
    return 'panned';
  }

  /** Returns the cached viewport for the current layer, or computes and caches it via fitViewport. */
  getOrFitView(viewportRect: Rect): Viewport {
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

  /**
   * Executes a DocumentCommand as an undo step of its own and updates derived state. The chart
   * cannot be changed in present mode.
   */
  dispatch(command: DocumentCommand): CommandResult {
    return this.execute(command, true);
  }

  /** Starts a run of changes that share one undo step. */
  beginEditSession(): EditSession {
    // The chart as this session last left it
    let left: FlowDocument | null = null;
    let ended = false;
    return {
      apply: (command) => {
        const before = this.doc;
        const result = this.execute(command, ended || before !== left);
        if (this.doc !== before) left = this.doc;
        return result;
      },
      end: () => {
        ended = true;
      },
    };
  }

  private execute(command: DocumentCommand, recordUndo: boolean): CommandResult {
    if (this.mode !== 'edit') {
      return { doc: this.doc, changed: false };
    }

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
    this.notify(topics);

    return result;
  }

  /** Adds a step of the chosen type as near to centre as there is a free spot. */
  addNodeNear(nodeType: NodeTypeId, centre: Point): CommandResult {
    const { x, y } = this.findNonOverlappingSpot(centre);
    return this.dispatch({ type: 'ADD_NODE', path: this.path, nodeType, x, y });
  }

  /** Adds a step of the default type at a point, snapped to the grid. */
  addNodeAt(point: Point): CommandResult {
    return this.dispatch({
      type: 'ADD_NODE',
      path: this.path,
      nodeType: DEFAULT_NODE_TYPE,
      x: snapToGrid(point.x),
      y: snapToGrid(point.y),
    });
  }

  /** Adds a step of the default type, connected from an existing one. */
  addConnectedNode(fromNodeId: string, point: Point, fromSide?: NodeSide): CommandResult {
    return this.dispatch({
      type: 'ADD_CONNECTED_NODE',
      path: this.path,
      fromNodeId,
      ...(fromSide && { fromSide }),
      nodeType: DEFAULT_NODE_TYPE,
      x: point.x,
      y: point.y,
    });
  }

  /** Moves a step into another's sub-flow and tells the user what happened. */
  dropNodeInto(
    nodeId: string,
    targetNodeId: string,
    session: EditSession = this.beginEditSession(),
  ): CommandResult {
    const { layer } = this.getCurrentLayer();
    const moved = findNode(layer, nodeId);
    const target = findNode(layer, targetNodeId);
    const result = session.apply({
      type: 'DROP_NODE_INTO',
      path: this.path,
      nodeId,
      targetNodeId,
    });
    if (result.changed && moved && target) {
      const cut = result.removedEdgeCount ?? 0;
      this.emitToast(
        `Moved \u201c${moved.label || 'Untitled'}\u201d into \u201c${target.label || 'Untitled'}\u201d` +
          (result.createdSubflow ? ' (new sub-flow)' : '') +
          (cut > 0 ? `; ${cut} connection${cut === 1 ? '' : 's'} removed` : ''),
        DROP_TOAST_DURATION_MS,
      );
    }
    return result;
  }

  /** Whether there is a copied or cut step to paste. */
  canPaste(): boolean {
    return this.clipboard !== null;
  }

  /** Copies the selected step and everything under it. Returns false if no step is selected. */
  copySelection(): boolean {
    const node = this.takeSelectedNode(false);
    if (!node) return false;
    this.emitToast(`Copied "${node.label || 'Untitled'}"`);
    return true;
  }

  /** Copies the selected step, then removes it from the chart. */
  cutSelection(): boolean {
    const node = this.takeSelectedNode(true);
    if (!node) return false;
    this.dispatch({
      type: 'DELETE_SELECTION',
      path: this.path,
      selection: { kind: 'node', id: node.id },
    });
    this.emitToast(`Cut "${node.label || 'Untitled'}"`);
    return true;
  }

  /** Pastes onto the current layer, as near to centre as there is room. */
  paste(centre: Point): CommandResult | null {
    const entry = this.clipboard;
    if (this.mode !== 'edit' || !entry) return null;

    const { layer } = this.getCurrentLayer();
    const spot = findClearSpot(layer, centre, entry.node.type, this.registry);
    const sameChart = entry.generation === this.chartGeneration;
    const result = this.dispatch({
      type: 'PASTE_NODE',
      path: this.path,
      node: entry.node,
      sourcePath: entry.sourcePath,
      origin: !sameChart ? 'other-chart' : entry.cut ? 'cut' : 'copy',
      x: spot.x,
      y: spot.y,
    });
    const removed = result.removedLinkCount ?? 0;
    if (removed > 0) {
      this.emitToast(
        `Pasted without ${removed} link${removed === 1 ? '' : 's'} that had nowhere to go`,
      );
    }
    return result;
  }

  private takeSelectedNode(cut: boolean): FlowNode | undefined {
    if (this.mode !== 'edit' || this.selection?.kind !== 'node') return undefined;
    const node = findNode(this.getCurrentLayer().layer, this.selection.id);
    if (!node) return undefined;
    this.clipboard = { node, sourcePath: this.path, cut, generation: this.chartGeneration };
    this.notify(['clipboard']);
    return node;
  }

  canUndo(): boolean {
    return canUndo(this.history);
  }

  canRedo(): boolean {
    return canRedo(this.history);
  }

  /** Reverts to the previous undo snapshot if available, returning true when applied. */
  undo(): boolean {
    if (this.mode !== 'edit') return false;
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
    if (this.mode !== 'edit') return false;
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

  moveHighlight(direction: Direction): string | null {
    const { layer } = this.getCurrentLayer();
    const current =
      this.selection?.kind === 'node' ? findNode(layer, this.selection.id) : undefined;
    const next = current ? nodeInDirection(layer, current.id, direction) : startNode(layer);
    if (!next) return null;
    this.select({ kind: 'node', id: next.id });
    return next.id;
  }

  /** Navigates to the given LayerPath, clearing selection, target cached view, and hover preview. */
  navigateTo(path: LayerPath): {
    readonly moved: boolean;
    readonly direction: 'in' | 'out' | 'same';
  } {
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

    // Pinned notes stay open and reappear when their layer is shown again
    this.preview = null;
    topics.add('tooltip');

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
    this.navBack =
      nextBack.length > MAX_NAV_BACK ? nextBack.slice(nextBack.length - MAX_NAV_BACK) : nextBack;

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

  /** Whether a step on the current layer has its note pinned open. */
  isNotePinned(nodeId: string): boolean {
    return this.notes.some((note) => this.isNoteFor(note, nodeId));
  }

  getOpenNotes(): readonly NoteCard[] {
    return this.notes.filter((note) => isSamePath(note.path, this.path));
  }

  /** Pins a step's note open, or closes it. Other open notes are left alone. */
  toggleNote(nodeId: string): void {
    if (this.isNotePinned(nodeId)) {
      this.closeNote(nodeId);
      return;
    }
    const note = { path: this.path.slice(), nodeId, offsetX: null, offsetY: null };
    this.notes = [...this.notes, note];
    this.preview = null;
    this.notify(['tooltip']);
  }

  /** Closes one pinned note on the current layer. */
  closeNote(nodeId: string): void {
    const remaining = this.notes.filter((note) => !this.isNoteFor(note, nodeId));
    if (remaining.length === this.notes.length) return;
    this.notes = remaining;
    this.preview = null;
    this.notify(['tooltip']);
  }

  /** Pins or closes a step's note, saying so if there is none to show. */
  requestNote(nodeId: string): void {
    const node = findNode(this.getCurrentLayer().layer, nodeId);
    if ((node && hasNotes(node)) || this.isNotePinned(nodeId)) {
      this.toggleNote(nodeId);
    } else {
      this.emitToast('This step has no notes');
    }
  }

  /** Shows or, with null, ends the hover preview. */
  previewNote(nodeId: string | null): void {
    if (this.preview === nodeId) return;
    this.preview = nodeId;
    this.notify(['tooltip']);
  }

  /** Records where the user has dragged a pinned card. */
  setNoteOffset(nodeId: string, offsetX: number, offsetY: number): void {
    this.notes = this.notes.map((note) =>
      this.isNoteFor(note, nodeId) ? { ...note, offsetX, offsetY } : note,
    );
    this.notify(['tooltip']);
  }

  private isNoteFor(note: NoteCard, nodeId: string): boolean {
    return note.nodeId === nodeId && isSamePath(note.path, this.path);
  }

  /** Drops notes whose step has been deleted or moved away. Returns whether any were. */
  private pruneNotes(): boolean {
    const remaining = this.notes.filter((note) => {
      const context = getLayerAt(this.doc, note.path);
      return context !== null && findNode(context.layer, note.nodeId) !== undefined;
    });
    if (remaining.length === this.notes.length) return false;
    this.notes = remaining;
    return true;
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
      case 'PASTE_NODE':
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
        break;
      case 'DROP_NODE_INTO':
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
        // Every layer path changes, so open notes can no longer be matched to their steps
        this.notes = [];
        this.preview = null;
        topics.add('tooltip');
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

    if (this.pruneNotes()) topics.add('tooltip');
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

    this.preview = null;
    if (this.pruneNotes()) topics.add('tooltip');

    this.notify(topics);
  }

  private connect(file: ChartFile, doc: FlowDocument): void {
    this.chartGeneration += 1;
    this.file = file;
    this.savedContent = serializeDocument(doc);
    this.chartLoaded = true;
    this.doc = doc;
    this.path = [];
    // A new chart is not "going up" out of wherever the last one was
    this.activeStepPath = [];
    this.selection = null;
    this.views = {};
    this.navBack = [];
    this.collapsedLayers = {};
    this.notes = [];
    this.preview = null;
    // Undo must never carry one file's chart into another
    this.history = createHistory();
    this.notify(['doc', 'selection', 'navigation', 'view', 'outline', 'tooltip', 'file']);
  }

  /** Allows one file explorer dialog at a time and turns errors into results. */
  private async whilePicking(
    action: () => Promise<FileResult>,
    errorPrefix: string,
  ): Promise<FileResult> {
    if (this.picking) {
      return { status: 'cancelled' };
    }
    this.picking = true;
    try {
      return await action();
    } catch (error) {
      return failed(errorPrefix, error);
    } finally {
      this.picking = false;
    }
  }

  private saveAsNewFile(): Promise<FileResult> {
    const generation = this.chartGeneration;
    return this.whilePicking(async () => {
      const file = await this.files.pickNew(sanitizeFileName(this.doc.title));
      if (!file || generation !== this.chartGeneration) {
        return { status: 'cancelled' };
      }
      return this.writeChart(file, generation);
    }, 'Could not save the chart');
  }

  /** Writes are queued so that an older save can never finish after a newer one. */
  private writeChart(file: ChartFile, generation: number): Promise<FileResult> {
    const doc = this.doc;
    const run = async (): Promise<FileResult> => {
      try {
        await file.write(serializeDocument(doc, 2));
      } catch (error) {
        return failed(`Could not save to ${file.name}`, error);
      }
      if (generation === this.chartGeneration) {
        this.file = file;
        this.savedContent = serializeDocument(doc);
        this.notify(['file']);
      }
      return { status: 'ok' };
    };
    const result = this.saveQueue.then(run);
    this.saveQueue = result;
    return result;
  }

  private notify(topics: Iterable<StoreChangeTopic>): void {
    const topicSet = new Set(topics);
    if (topicSet.size === 0) {
      return;
    }
    for (const listener of this.subscribers) {
      listener(topicSet);
    }
    // After the listeners, so the screen is up to date before the highlight is placed
    if (topicSet.has('mode') || topicSet.has('navigation') || topicSet.has('doc')) {
      this.ensureActiveStep();
    }
  }

  private ensureActiveStep(): void {
    const previous = this.activeStepPath;
    this.activeStepPath = this.path;
    if (this.mode !== 'present') return;
    const { layer } = this.getCurrentLayer();
    const next = nextActiveStep(layer, previous, this.path, this.selection);
    if (next) this.select({ kind: 'node', id: next.id });
  }
}
