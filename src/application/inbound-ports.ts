import type { CommandResult, DocumentCommand } from '../domain/commands.js';
import type { Direction } from '../domain/spatial-navigation.js';
import type {
  AppMode,
  DeepCount,
  FlowDocument,
  FlowEdge,
  FlowNode,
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
import type { ConfirmPort } from './ports.js';

// The ports through which the core is driven. AppStore implements them all.

/** A note card the user has pinned open. Offsets are set once it has been dragged. */
export interface NoteCard {
  readonly path: LayerPath;
  readonly nodeId: string;
  readonly offsetX: number | null;
  readonly offsetY: number | null;
}

/** Granular change topics emitted to subscribers. */
export type StoreChangeTopic =
  | 'doc'
  | 'selection'
  | 'navigation'
  | 'view'
  | 'mode'
  | 'tooltip'
  | 'outline'
  | 'toast'
  | 'file'
  | 'clipboard';

/** Toast notification payload. */
export interface ToastEvent {
  readonly message: string;
  readonly durationMs: number;
}

/** Readonly snapshot of the application state. */
export interface AppState {
  readonly doc: FlowDocument;
  readonly path: LayerPath;
  readonly selection: Selection;
  readonly mode: AppMode;
  readonly views: Readonly<Record<string, Viewport>>;
  readonly navBack: readonly LayerPath[];
  readonly collapsedLayers: Readonly<Record<string, boolean>>;
  /** Pinned note cards on every layer, in the order they were opened. */
  readonly notes: readonly NoteCard[];
  /** The step on the current layer whose note is being previewed on hover. */
  readonly preview: string | null;
}

/**
 * A run of related changes that Undo reverses together. If the chart is altered some other way
 * in the middle, the next change starts a new undo step.
 */
export interface EditSession {
  apply(command: DocumentCommand): CommandResult;
  /** Closes the session. Anything applied afterwards is an undo step of its own. */
  end(): void;
}

/** Outcome of an action that involves choosing, reading or writing a chart file. */
export type FileResult =
  { readonly status: 'ok' | 'cancelled' } | { readonly status: 'failed'; readonly error: string };

/** The connected chart file, and whether the chart differs from what is in it. */
export interface FileState {
  readonly name: string | null;
  readonly unsaved: boolean;
}

/** Questions about the chart and where the user is in it. */
export interface ChartQueries {
  getState(): AppState;
  getCurrentLayer(): LayerContext;
  /** A step on the current layer. */
  findStep(nodeId: string): FlowNode | undefined;
  /** A connection on the current layer. */
  findConnection(edgeId: string): FlowEdge | undefined;
  /** The names leading to a layer, or null if there is no such layer. */
  getLayerNames(path: LayerPath): string[] | null;
  /** The chart's title, or the label of the step at the end of the path. */
  getLayerName(path: LayerPath): string | null;
  /** Every layer, parents before their sub-flows. */
  getLayers(): readonly LayerEntry[];
  /** The steps and layers in a layer and everything below it. */
  countBelow(layer: Layer): DeepCount;
  /** How many balanced positions the current layer's radial layout can be turned through. */
  getTurnPositions(): number;
}

/** Changing the chart. */
export interface EditingPort {
  dispatch(command: DocumentCommand): CommandResult;
  beginEditSession(): EditSession;
  addNodeNear(nodeType: NodeTypeId, centre: Point): CommandResult;
  addNodeAt(point: Point): CommandResult;
  addConnectedNode(fromNodeId: string, point: Point, fromSide?: NodeSide): CommandResult;
  dropNodeInto(nodeId: string, targetNodeId: string, session?: EditSession): CommandResult;
  canPaste(): boolean;
  copySelection(): boolean;
  cutSelection(): boolean;
  paste(centre: Point): CommandResult | null;
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): boolean;
  redo(): boolean;
}

/** Moving about the chart, selecting, and switching between editing and presenting. */
export interface NavigationPort {
  setMode(mode: AppMode): void;
  select(selection: Selection): void;
  /** Selects the next step in a direction, or the first one. Returns its id. */
  moveHighlight(direction: Direction): string | null;
  navigateTo(path: LayerPath): {
    readonly moved: boolean;
    readonly direction: 'in' | 'out' | 'same';
  };
  navigateUp(): boolean;
  navigateBack(): boolean;
  enterNode(nodeId: string): { readonly entered: boolean; readonly createdSubflow: boolean };
  followLink(nodeId: string): boolean;
  toggleCollapsedLayer(key: string): void;
}

/** The pan and zoom of each layer. */
export interface ViewportPort {
  getOrFitView(viewportRect: Rect): Viewport;
  /** The view that would fit the current layer into a rectangle, without applying it. */
  fitWithin(viewportRect: Rect): Viewport;
  setView(view: Viewport): void;
  resetCurrentView(viewportRect: Rect): Viewport;
  clearAllViews(): void;
  /** Pans just far enough to show a step. 'skipped' means there was nothing to judge by. */
  panToNode(nodeId: string, viewportRect: Rect): 'panned' | 'in-view' | 'skipped';
}

/** Note cards on the current layer. */
export interface NotesPort {
  isNotePinned(nodeId: string): boolean;
  /** The pinned cards on the current layer. */
  getOpenNotes(): readonly NoteCard[];
  toggleNote(nodeId: string): void;
  closeNote(nodeId: string): void;
  requestNote(nodeId: string): void;
  previewNote(nodeId: string | null): void;
  setNoteOffset(nodeId: string, offsetX: number, offsetY: number): void;
}

/** Opening and saving chart files. */
export interface FilesPort {
  canUseFiles(): boolean;
  hasChart(): boolean;
  getFileState(): FileState;
  confirmDiscard(dialog: ConfirmPort): Promise<boolean>;
  openFile(): Promise<FileResult>;
  createFile(): Promise<FileResult>;
  save(): Promise<FileResult>;
  saveAs(): Promise<FileResult>;
}

/** Messages for the user. */
export interface NotificationPort {
  emitToast(message: string, durationMs?: number): void;
}

/** Being told of changes and messages. Both return a function that unsubscribes. */
export interface SubscriptionPort {
  subscribe(listener: (topics: ReadonlySet<StoreChangeTopic>) => void): () => void;
  onToast(listener: (event: ToastEvent) => void): () => void;
}

/** Every inbound port, for the shell that hands them out. */
export interface AppPorts
  extends
    ChartQueries,
    EditingPort,
    NavigationPort,
    ViewportPort,
    NotesPort,
    FilesPort,
    NotificationPort,
    SubscriptionPort {}
