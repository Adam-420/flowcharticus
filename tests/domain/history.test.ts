import { describe, expect, it } from 'vitest';
import {
  canRedo,
  canUndo,
  createHistory,
  pushSnapshot,
  redoHistory,
  undoHistory,
} from '../../src/domain/history.js';
import type { FlowDocument } from '../../src/domain/types.js';

function makeDoc(title: string, label = 'Step'): FlowDocument {
  return {
    title,
    root: {
      nodes: [
        {
          id: 'n1',
          type: 'step',
          label,
          x: 100,
          y: 100,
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

describe('history', () => {
  it('initializes empty history with default and custom maxEntries', () => {
    const def = createHistory();
    expect(def).toEqual({
      undoStack: [],
      redoStack: [],
      maxEntries: 60,
    });
    expect(canUndo(def)).toBe(false);
    expect(canRedo(def)).toBe(false);

    const custom = createHistory(15);
    expect(custom.maxEntries).toBe(15);
  });

  it('pushes snapshots immutably, trims to maxEntries, and clears redoStack', () => {
    const doc1 = makeDoc('One');
    const doc2 = makeDoc('Two');
    const doc3 = makeDoc('Three');

    const h0 = createHistory(2);
    const h1 = pushSnapshot(h0, doc1);
    const h2 = pushSnapshot(h1, doc2);
    const h3 = pushSnapshot(h2, doc3);

    expect(h0.undoStack).toHaveLength(0);
    expect(h1.undoStack).toEqual([JSON.stringify(doc1)]);
    expect(h2.undoStack).toEqual([JSON.stringify(doc1), JSON.stringify(doc2)]);
    expect(h3.undoStack).toEqual([JSON.stringify(doc2), JSON.stringify(doc3)]);
    expect(canUndo(h3)).toBe(true);

    // Undo once to populate redoStack, then pushSnapshot should clear redoStack
    const undone = undoHistory(h3, makeDoc('Four'));
    expect(undone).not.toBeNull();
    expect(canRedo(undone!.history)).toBe(true);

    const h4 = pushSnapshot(undone!.history, makeDoc('Branch'));
    expect(canRedo(h4)).toBe(false);
    expect(h4.redoStack).toEqual([]);
  });

  it('undoes and redoes across multiple steps and returns null when stacks are empty', () => {
    const doc1 = makeDoc('One');
    const doc2 = makeDoc('Two');
    const doc3 = makeDoc('Three');

    const h0 = createHistory();
    expect(undoHistory(h0, doc1)).toBeNull();
    expect(redoHistory(h0, doc1)).toBeNull();

    const h1 = pushSnapshot(h0, doc1);
    const h2 = pushSnapshot(h1, doc2);
    const current = doc3;

    const u1 = undoHistory(h2, current);
    expect(u1).not.toBeNull();
    expect(u1!.doc).toEqual(doc2);
    expect(canUndo(u1!.history)).toBe(true);
    expect(canRedo(u1!.history)).toBe(true);

    const u2 = undoHistory(u1!.history, u1!.doc);
    expect(u2).not.toBeNull();
    expect(u2!.doc).toEqual(doc1);
    expect(canUndo(u2!.history)).toBe(false);
    expect(canRedo(u2!.history)).toBe(true);

    expect(undoHistory(u2!.history, u2!.doc)).toBeNull();

    const r1 = redoHistory(u2!.history, u2!.doc);
    expect(r1).not.toBeNull();
    expect(r1!.doc).toEqual(doc2);

    const r2 = redoHistory(r1!.history, r1!.doc);
    expect(r2).not.toBeNull();
    expect(r2!.doc).toEqual(doc3);
    expect(canRedo(r2!.history)).toBe(false);
    expect(redoHistory(r2!.history, r2!.doc)).toBeNull();
  });
});
