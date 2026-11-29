import type { FlowDocument } from './types.js';

/** Immutable undo/redo snapshot stacks and pending text-edit state. */
export interface HistoryState {
  readonly undoStack: readonly string[];
  readonly redoStack: readonly string[];
  readonly pendingSnapshot: string | null;
  readonly maxEntries: number;
}

/** Result returned by undoHistory and redoHistory transitions. */
export interface HistoryTransition {
  readonly history: HistoryState;
  readonly doc: FlowDocument;
}

function appendBounded(
  stack: readonly string[],
  snapshot: string,
  maxEntries: number,
): readonly string[] {
  if (maxEntries <= 0) {
    return [];
  }
  const next = [...stack, snapshot];
  return next.length > maxEntries ? next.slice(next.length - maxEntries) : next;
}

/** Creates an empty HistoryState capped at maxEntries snapshots. */
export function createHistory(maxEntries = 60): HistoryState {
  return {
    undoStack: [],
    redoStack: [],
    pendingSnapshot: null,
    maxEntries,
  };
}

/** Pushes a document snapshot onto the undo stack and clears redo history. */
export function pushSnapshot(history: HistoryState, doc: FlowDocument): HistoryState {
  return {
    ...history,
    undoStack: appendBounded(history.undoStack, JSON.stringify(doc), history.maxEntries),
    redoStack: [],
  };
}

/** Pops the latest undo snapshot, pushing currentDoc onto the redo stack, or returns null if empty. */
export function undoHistory(
  history: HistoryState,
  currentDoc: FlowDocument,
): HistoryTransition | null {
  const prevSnapshot = history.undoStack[history.undoStack.length - 1];
  if (prevSnapshot === undefined) {
    return null;
  }
  const doc = JSON.parse(prevSnapshot) as FlowDocument;
  return {
    doc,
    history: {
      ...history,
      undoStack: history.undoStack.slice(0, -1),
      redoStack: [...history.redoStack, JSON.stringify(currentDoc)],
    },
  };
}

/** Pops the latest redo snapshot, pushing currentDoc onto the undo stack, or returns null if empty. */
export function redoHistory(
  history: HistoryState,
  currentDoc: FlowDocument,
): HistoryTransition | null {
  const nextSnapshot = history.redoStack[history.redoStack.length - 1];
  if (nextSnapshot === undefined) {
    return null;
  }
  const doc = JSON.parse(nextSnapshot) as FlowDocument;
  return {
    doc,
    history: {
      ...history,
      undoStack: appendBounded(history.undoStack, JSON.stringify(currentDoc), history.maxEntries),
      redoStack: history.redoStack.slice(0, -1),
    },
  };
}

/** Captures the pre-edit document snapshot before a continuous text/form edit session. */
export function beginPendingEdit(history: HistoryState, doc: FlowDocument): HistoryState {
  return {
    ...history,
    pendingSnapshot: JSON.stringify(doc),
  };
}

/** Commits a pending snapshot to undo history if the document changed, and always clears pendingSnapshot. */
export function commitPendingEdit(history: HistoryState, currentDoc: FlowDocument): HistoryState {
  const { pendingSnapshot } = history;
  if (pendingSnapshot === null) {
    return history;
  }
  if (pendingSnapshot === JSON.stringify(currentDoc)) {
    return {
      ...history,
      pendingSnapshot: null,
    };
  }
  return {
    ...history,
    undoStack: appendBounded(history.undoStack, pendingSnapshot, history.maxEntries),
    redoStack: [],
    pendingSnapshot: null,
  };
}

/** Returns true when at least one undo snapshot is available. */
export function canUndo(history: HistoryState): boolean {
  return history.undoStack.length > 0;
}

/** Returns true when at least one redo snapshot is available. */
export function canRedo(history: HistoryState): boolean {
  return history.redoStack.length > 0;
}
