import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../src/domain/commands.js';
import { createDefaultNodeRegistry, defaultNodeRegistry } from '../../src/domain/node-registry.js';
import { getLayerAt } from '../../src/domain/tree.js';
import type {
  FlowDocument,
  FlowEdge,
  FlowNode,
  IdGenerator,
  Layer,
  LayerPath,
} from '../../src/domain/types.js';

function createTestIds(start = 1): IdGenerator {
  let counter = start;
  return {
    nextId(prefix = ''): string {
      const id = `${prefix}${counter}`;
      counter += 1;
      return id;
    },
  };
}

function createSequenceIds(sequence: readonly string[]): IdGenerator {
  let index = 0;
  return {
    nextId(prefix = ''): string {
      const val = sequence[index];
      index += 1;
      return val ?? `${prefix}fallback-${index}`;
    },
  };
}

function makeNode(id: string, overrides: Partial<FlowNode> = {}): FlowNode {
  return {
    id,
    type: 'step',
    label: id,
    x: 100,
    y: 100,
    who: '',
    note: '',
    child: null,
    link: null,
    ...overrides,
  };
}

function makeEdge(id: string, from: string, to: string, label = ''): FlowEdge {
  return { id, from, to, label };
}

function makeDoc(): FlowDocument {
  const childLayer: Layer = {
    nodes: [
      makeNode('c1', { label: 'Child 1', x: 120, y: 160, link: ['n1'] }),
      makeNode('c2', { label: 'Child 2', x: 360, y: 160 }),
    ],
    edges: [makeEdge('ce1', 'c1', 'c2')],
  };
  return {
    title: 'Main Chart',
    root: {
      nodes: [
        makeNode('n1', { label: 'First', x: 100, y: 100, child: childLayer }),
        makeNode('n2', { label: 'Second', x: 300, y: 100, type: 'dec' }),
        makeNode('n3', { label: 'Third', x: 500, y: 100, link: ['n1'] }),
      ],
      edges: [makeEdge('e1', 'n1', 'n2'), makeEdge('e2', 'n2', 'n3', 'Yes')],
    },
  };
}

describe('commands', () => {
  it('SET_TITLE updates title immutably and skips unchanged title', () => {
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createTestIds();

    const noOp = executeCommand(
      doc,
      { type: 'SET_TITLE', title: 'Main Chart' },
      ids,
      defaultNodeRegistry,
    );
    expect(noOp.changed).toBe(false);
    expect(noOp.doc).toBe(doc);

    const updated = executeCommand(
      doc,
      { type: 'SET_TITLE', title: 'Updated' },
      ids,
      defaultNodeRegistry,
    );
    expect(updated.changed).toBe(true);
    expect(updated.doc.title).toBe('Updated');
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('ADD_NODE adds node with registry default or explicit label and retries colliding IDs', () => {
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createSequenceIds(['n1', 'n2', 'n4']);

    const added = executeCommand(
      doc,
      { type: 'ADD_NODE', path: [], nodeType: 'dec', x: 220, y: 340 },
      ids,
      defaultNodeRegistry,
    );
    expect(added.changed).toBe(true);
    expect(added.createdNodeId).toBe('n4');
    expect(added.doc.root.nodes[3]).toEqual({
      id: 'n4',
      type: 'dec',
      label: 'Decision?',
      x: 220,
      y: 340,
      who: '',
      note: '',
      child: null,
      link: null,
    });
    expect(JSON.stringify(doc)).toBe(before);

    // Nested layer + custom registry + explicit label
    const customRegistry = createDefaultNodeRegistry();
    customRegistry.register({
      ...customRegistry.get('step'),
      id: 'timer',
      defaultLabel: 'Wait',
    });
    const nested = executeCommand(
      doc,
      { type: 'ADD_NODE', path: ['n1'], nodeType: 'timer', x: 40, y: 80, label: 'Incubate' },
      createTestIds(),
      customRegistry,
    );
    expect(nested.changed).toBe(true);
    expect(getLayerAt(nested.doc, ['n1'])?.layer.nodes[2]).toMatchObject({
      type: 'timer',
      label: 'Incubate',
      x: 40,
      y: 80,
    });

    // Invalid path
    const invalid = executeCommand(
      doc,
      { type: 'ADD_NODE', path: ['missing'], nodeType: 'step', x: 0, y: 0 },
      createTestIds(),
      defaultNodeRegistry,
    );
    expect(invalid.changed).toBe(false);
    expect(invalid.error).toBeDefined();
  });

  it('ADD_CONNECTED_NODE atomically creates node and outgoing edge', () => {
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createTestIds(10);

    const res = executeCommand(
      doc,
      { type: 'ADD_CONNECTED_NODE', path: [], fromNodeId: 'n2', nodeType: 'step', x: 300, y: 260 },
      ids,
      defaultNodeRegistry,
    );
    expect(res.changed).toBe(true);
    expect(res.createdNodeId).toBe('10');
    expect(res.createdEdgeId).toBe('e11');
    expect(res.doc.root.nodes).toHaveLength(4);
    expect(res.doc.root.edges[2]).toEqual({
      id: 'e11',
      from: 'n2',
      to: '10',
      label: 'No',
    });
    expect(JSON.stringify(doc)).toBe(before);

    const missingSource = executeCommand(
      doc,
      { type: 'ADD_CONNECTED_NODE', path: [], fromNodeId: 'nope', nodeType: 'step', x: 0, y: 0 },
      createTestIds(),
      defaultNodeRegistry,
    );
    expect(missingSource.changed).toBe(false);
  });

  it('MOVE_NODE and UPDATE_NODE update immutably and detect no-ops', () => {
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createTestIds();

    expect(
      executeCommand(
        doc,
        { type: 'MOVE_NODE', path: [], nodeId: 'n1', x: 100, y: 100 },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);

    const moved = executeCommand(
      doc,
      { type: 'MOVE_NODE', path: [], nodeId: 'n1', x: 240, y: 180 },
      ids,
      defaultNodeRegistry,
    );
    expect(moved.changed).toBe(true);
    expect(moved.doc.root.nodes[0]).toMatchObject({ x: 240, y: 180 });
    expect(JSON.stringify(doc)).toBe(before);

    const updated = executeCommand(
      doc,
      {
        type: 'UPDATE_NODE',
        path: [],
        nodeId: 'n1',
        patch: { label: 'Renamed', who: 'Analyst', note: 'Details', type: 'data' },
      },
      ids,
      defaultNodeRegistry,
    );
    expect(updated.changed).toBe(true);
    expect(updated.doc.root.nodes[0]).toMatchObject({
      label: 'Renamed',
      who: 'Analyst',
      note: 'Details',
      type: 'data',
    });

    const noChangePatch = executeCommand(
      doc,
      { type: 'UPDATE_NODE', path: [], nodeId: 'n1', patch: { label: 'First' } },
      ids,
      defaultNodeRegistry,
    );
    expect(noChangePatch.changed).toBe(false);
  });

  it('DROP_NODE_INTO removes incident edges, creates/appends subflow, deduplicates ID, and remaps links', () => {
    // Drop n1 (which has child c1 with link ['n1']) into n3 (which has no child, and has link ['n1'])
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createTestIds();

    const res = executeCommand(
      doc,
      { type: 'DROP_NODE_INTO', path: [], nodeId: 'n1', targetNodeId: 'n3' },
      ids,
      defaultNodeRegistry,
    );
    expect(res.changed).toBe(true);
    expect(res.createdSubflow).toBe(true);
    expect(res.removedEdgeCount).toBe(1); // edge e1 (n1 -> n2)
    expect(res.doc.root.nodes.map((n) => n.id)).toEqual(['n2', 'n3']);
    expect(res.doc.root.edges.map((e) => e.id)).toEqual(['e2']);

    const n3 = res.doc.root.nodes[1]!;
    expect(n3.link).toEqual(['n3', 'n1']);
    expect(n3.child?.nodes).toHaveLength(1);
    const movedN1 = n3.child!.nodes[0]!;
    expect(movedN1).toMatchObject({ id: 'n1', x: 240, y: 200 });
    expect(movedN1.child?.nodes[0]?.link).toEqual(['n3', 'n1']);
    expect(JSON.stringify(doc)).toBe(before);

    // Dropping a node whose ID collides in target's existing child layer deduplicates ID
    const collisionDoc: FlowDocument = {
      title: 'Collision',
      root: {
        nodes: [
          makeNode('dup', {
            label: 'Moved Dup',
            child: { nodes: [makeNode('inner', { link: ['dup'] })], edges: [] },
          }),
          makeNode('target', {
            child: {
              nodes: [makeNode('dup', { x: 100, y: 120 }), makeNode('other', { x: 200, y: 300 })],
              edges: [],
            },
          }),
        ],
        edges: [],
      },
    };
    const colRes = executeCommand(
      collisionDoc,
      { type: 'DROP_NODE_INTO', path: [], nodeId: 'dup', targetNodeId: 'target' },
      createSequenceIds(['dup', 'unique-dup']),
      defaultNodeRegistry,
    );
    expect(colRes.changed).toBe(true);
    expect(colRes.createdSubflow).toBe(false);
    expect(colRes.removedEdgeCount).toBe(0);
    const targetChild = getLayerAt(colRes.doc, ['target'])?.layer;
    expect(targetChild?.nodes).toHaveLength(3);
    expect(targetChild?.nodes[2]).toMatchObject({
      id: 'unique-dup',
      x: 100,
      y: 440,
    });
    expect(targetChild?.nodes[2]?.child?.nodes[0]?.link).toEqual(['target', 'unique-dup']);

    // Cannot drop node into itself
    const selfDrop = executeCommand(
      doc,
      { type: 'DROP_NODE_INTO', path: [], nodeId: 'n1', targetNodeId: 'n1' },
      ids,
      defaultNodeRegistry,
    );
    expect(selfDrop.changed).toBe(false);
  });

  it('ADD_EDGE, UPDATE_EDGE, and FLIP_EDGE enforce invariants and auto-labeling', () => {
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createTestIds();

    // Self-loop ignored
    expect(
      executeCommand(
        doc,
        { type: 'ADD_EDGE', path: [], from: 'n1', to: 'n1' },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);

    // Duplicate ignored
    expect(
      executeCommand(
        doc,
        { type: 'ADD_EDGE', path: [], from: 'n1', to: 'n2' },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);

    // Auto-labels 2nd outgoing edge from dec n2 as 'No' and retries colliding edge IDs (e1, e2 exist -> e3)
    const secondOut = executeCommand(
      doc,
      { type: 'ADD_EDGE', path: [], from: 'n2', to: 'n1' },
      ids,
      defaultNodeRegistry,
    );
    expect(secondOut.changed).toBe(true);
    expect(secondOut.createdEdgeId).toBe('e3');
    expect(secondOut.doc.root.edges[2]).toEqual({ id: 'e3', from: 'n2', to: 'n1', label: 'No' });

    const thirdOut = executeCommand(
      secondOut.doc,
      { type: 'ADD_EDGE', path: [], from: 'n2', to: 'n2' },
      ids,
      defaultNodeRegistry,
    );
    expect(thirdOut.changed).toBe(false);

    // Explicit label overrides auto-label
    const explicit = executeCommand(
      doc,
      { type: 'ADD_EDGE', path: [], from: 'n3', to: 'n1', label: 'Retry' },
      createTestIds(),
      defaultNodeRegistry,
    );
    expect(explicit.doc.root.edges[2]).toMatchObject({ from: 'n3', to: 'n1', label: 'Retry' });

    // UPDATE_EDGE
    const updatedEdge = executeCommand(
      doc,
      { type: 'UPDATE_EDGE', path: [], edgeId: 'e1', label: 'Proceed' },
      ids,
      defaultNodeRegistry,
    );
    expect(updatedEdge.changed).toBe(true);
    expect(updatedEdge.doc.root.edges[0]?.label).toBe('Proceed');
    expect(
      executeCommand(
        doc,
        { type: 'UPDATE_EDGE', path: [], edgeId: 'e1', label: '' },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);

    // FLIP_EDGE succeeds when no reverse exists, fails when reverse exists
    const flipped = executeCommand(
      doc,
      { type: 'FLIP_EDGE', path: [], edgeId: 'e1' },
      ids,
      defaultNodeRegistry,
    );
    expect(flipped.changed).toBe(true);
    expect(flipped.doc.root.edges[0]).toEqual({ id: 'e1', from: 'n2', to: 'n1', label: '' });

    const blockedFlip = executeCommand(
      secondOut.doc,
      { type: 'FLIP_EDGE', path: [], edgeId: 'e1' },
      ids,
      defaultNodeRegistry,
    );
    expect(blockedFlip.changed).toBe(false);
    expect(blockedFlip.error).toBeDefined();
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('DELETE_SELECTION removes node + incident edges or removes single edge', () => {
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createTestIds();

    const delNode = executeCommand(
      doc,
      { type: 'DELETE_SELECTION', path: [], selection: { kind: 'node', id: 'n2' } },
      ids,
      defaultNodeRegistry,
    );
    expect(delNode.changed).toBe(true);
    expect(delNode.removedEdgeCount).toBe(2);
    expect(delNode.doc.root.nodes.map((n) => n.id)).toEqual(['n1', 'n3']);
    expect(delNode.doc.root.edges).toEqual([]);

    const delEdge = executeCommand(
      doc,
      { type: 'DELETE_SELECTION', path: [], selection: { kind: 'edge', id: 'e2' } },
      ids,
      defaultNodeRegistry,
    );
    expect(delEdge.changed).toBe(true);
    expect(delEdge.doc.root.edges.map((e) => e.id)).toEqual(['e1']);

    expect(
      executeCommand(
        doc,
        { type: 'DELETE_SELECTION', path: [], selection: { kind: 'node', id: 'nope' } },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('ENSURE_SUBFLOW and REMOVE_SUBFLOW manage Start/End child layers', () => {
    const doc = makeDoc();
    const ids = createTestIds();

    // n1 already has a child -> no-op
    const existing = executeCommand(
      doc,
      { type: 'ENSURE_SUBFLOW', path: [], nodeId: 'n1' },
      ids,
      defaultNodeRegistry,
    );
    expect(existing.changed).toBe(false);
    expect(existing.createdSubflow).toBe(false);

    // n2 has no child -> creates Start and End terminals
    const created = executeCommand(
      doc,
      { type: 'ENSURE_SUBFLOW', path: [], nodeId: 'n2' },
      ids,
      defaultNodeRegistry,
    );
    expect(created.changed).toBe(true);
    expect(created.createdSubflow).toBe(true);
    expect(created.doc.root.nodes[1]?.child).toEqual({
      nodes: [
        makeNode('s1', { type: 'term', label: 'Start', x: 120, y: 160 }),
        makeNode('e2', { type: 'term', label: 'End', x: 480, y: 160 }),
      ],
      edges: [],
    });

    // REMOVE_SUBFLOW
    const removed = executeCommand(
      created.doc,
      { type: 'REMOVE_SUBFLOW', path: [], nodeId: 'n2' },
      ids,
      defaultNodeRegistry,
    );
    expect(removed.changed).toBe(true);
    expect(removed.doc.root.nodes[1]?.child).toBeNull();
    expect(
      executeCommand(
        removed.doc,
        { type: 'REMOVE_SUBFLOW', path: [], nodeId: 'n2' },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);
  });

  it('SET_LINK and REMOVE_LINK validate target paths and update node links', () => {
    const doc = makeDoc();
    const ids = createTestIds();
    const targetPath: LayerPath = ['n1'];

    const linked = executeCommand(
      doc,
      { type: 'SET_LINK', path: [], nodeId: 'n2', targetPath },
      ids,
      defaultNodeRegistry,
    );
    expect(linked.changed).toBe(true);
    expect(linked.doc.root.nodes[1]?.link).toEqual(['n1']);

    // No-op if same link already set
    expect(
      executeCommand(
        linked.doc,
        { type: 'SET_LINK', path: [], nodeId: 'n2', targetPath },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);

    // Invalid target path or self-layer link rejected
    expect(
      executeCommand(
        doc,
        { type: 'SET_LINK', path: [], nodeId: 'n2', targetPath: ['missing'] },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);
    expect(
      executeCommand(
        doc,
        { type: 'SET_LINK', path: [], nodeId: 'n2', targetPath: [] },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);

    const unlinked = executeCommand(
      linked.doc,
      { type: 'REMOVE_LINK', path: [], nodeId: 'n2' },
      ids,
      defaultNodeRegistry,
    );
    expect(unlinked.changed).toBe(true);
    expect(unlinked.doc.root.nodes[1]?.link).toBeNull();
    expect(
      executeCommand(
        unlinked.doc,
        { type: 'REMOVE_LINK', path: [], nodeId: 'n2' },
        ids,
        defaultNodeRegistry,
      ).changed,
    ).toBe(false);
  });

  it('RENAME_LAYER, WRAP_IN_PARENT_LAYER, and REPLACE_DOCUMENT work immutably', () => {
    const doc = makeDoc();
    const before = JSON.stringify(doc);
    const ids = createTestIds();

    // Empty name rejected
    expect(
      executeCommand(doc, { type: 'RENAME_LAYER', path: [], name: '   ' }, ids, defaultNodeRegistry)
        .changed,
    ).toBe(false);

    // Root rename
    const renamedRoot = executeCommand(
      doc,
      { type: 'RENAME_LAYER', path: [], name: '  New Root  ' },
      ids,
      defaultNodeRegistry,
    );
    expect(renamedRoot.changed).toBe(true);
    expect(renamedRoot.doc.title).toBe('New Root');

    // Nested layer rename
    const renamedChild = executeCommand(
      doc,
      { type: 'RENAME_LAYER', path: ['n1'], name: 'Renamed Layer' },
      ids,
      defaultNodeRegistry,
    );
    expect(renamedChild.changed).toBe(true);
    expect(renamedChild.doc.root.nodes[0]?.label).toBe('Renamed Layer');

    // WRAP_IN_PARENT_LAYER wraps root and prefixes all links across subtree
    const wrapped = executeCommand(
      doc,
      { type: 'WRAP_IN_PARENT_LAYER', title: 'Enterprise Process' },
      createTestIds(),
      defaultNodeRegistry,
    );
    expect(wrapped.changed).toBe(true);
    expect(wrapped.createdNodeId).toBe('parent1');
    expect(wrapped.doc.title).toBe('Enterprise Process');
    expect(wrapped.doc.root.nodes).toHaveLength(1);
    const wrapper = wrapped.doc.root.nodes[0]!;
    expect(wrapper).toMatchObject({
      id: 'parent1',
      type: 'step',
      label: 'Main Chart',
      x: 240,
      y: 180,
      link: null,
    });
    expect(wrapper.child?.nodes[2]?.link).toEqual(['parent1', 'n1']);
    expect(wrapper.child?.nodes[0]?.child?.nodes[0]?.link).toEqual(['parent1', 'n1']);

    // Empty wrap title rejected
    expect(
      executeCommand(doc, { type: 'WRAP_IN_PARENT_LAYER', title: '  ' }, ids, defaultNodeRegistry)
        .changed,
    ).toBe(false);

    // REPLACE_DOCUMENT
    const replacement: FlowDocument = { title: 'Fresh', root: { nodes: [], edges: [] } };
    const replaced = executeCommand(
      doc,
      { type: 'REPLACE_DOCUMENT', doc: replacement },
      ids,
      defaultNodeRegistry,
    );
    expect(replaced.changed).toBe(true);
    expect(replaced.doc).toBe(replacement);
    expect(JSON.stringify(doc)).toBe(before);
  });

  describe('PASTE_NODE', () => {
    const paste = (
      doc: FlowDocument,
      origin: 'copy' | 'cut' | 'other-chart',
      path: LayerPath,
      node: FlowNode = doc.root.nodes[0]!,
    ) =>
      executeCommand(
        doc,
        { type: 'PASTE_NODE', path, node, sourcePath: [], origin, x: 40, y: 60 },
        createTestIds(),
        defaultNodeRegistry,
      );

    it('copies a step and its sub-flow under a new id, relinking within the copy', () => {
      const doc = makeDoc();
      const result = paste(doc, 'copy', []);
      const id = result.createdNodeId!;

      expect(id).not.toBe('n1');
      const pasted = result.doc.root.nodes.find((n) => n.id === id)!;
      expect(pasted).toMatchObject({ label: 'First', x: 40, y: 60 });
      expect(pasted.child!.edges).toEqual(doc.root.nodes[0]!.child!.edges);
      expect(pasted.child!.nodes[0]!.link).toEqual([id]);
      // The original and links to it are untouched
      expect(result.doc.root.nodes[0]).toEqual(doc.root.nodes[0]);
      expect(result.doc.root.nodes[2]!.link).toEqual(['n1']);
      expect(result.doc.root.edges).toEqual(doc.root.edges);
    });

    it('makes links follow a step that was cut and pasted elsewhere', () => {
      const doc = makeDoc();
      const cut = executeCommand(
        doc,
        { type: 'DELETE_SELECTION', path: [], selection: { kind: 'node', id: 'n1' } },
        createTestIds(),
        defaultNodeRegistry,
      ).doc;
      const host = executeCommand(
        cut,
        { type: 'ENSURE_SUBFLOW', path: [], nodeId: 'n2' },
        createTestIds(50),
        defaultNodeRegistry,
      ).doc;
      const result = paste(host, 'cut', ['n2'], doc.root.nodes[0]);

      expect(result.createdNodeId).toBe('n1');
      expect(getLayerAt(result.doc, ['n2', 'n1'])!.layer.nodes[0]!.link).toEqual(['n2', 'n1']);
      expect(result.doc.root.nodes.find((n) => n.id === 'n3')!.link).toEqual(['n2', 'n1']);
    });

    it('leaves links alone if the cut was undone before pasting', () => {
      const result = paste(makeDoc(), 'cut', []);
      expect(result.createdNodeId).not.toBe('n1');
      expect(result.doc.root.nodes[2]!.link).toEqual(['n1']);
    });

    it('drops outward links that cannot be kept', () => {
      const doc = makeDoc();
      const outward = makeNode('x', { link: ['n1'] });

      expect(paste(doc, 'copy', [], outward).removedLinkCount).toBe(0);
      expect(paste(doc, 'other-chart', [], outward).removedLinkCount).toBe(1);
      // A step cannot link to the layer it is on
      expect(paste(doc, 'copy', ['n1'], outward).removedLinkCount).toBe(1);
      const missing = makeNode('x', { link: ['gone'] });
      expect(paste(doc, 'copy', [], missing).removedLinkCount).toBe(1);
    });

    it('fails for a layer that does not exist', () => {
      expect(paste(makeDoc(), 'copy', ['gone']).changed).toBe(false);
    });
  });
});

describe('SHAPE_EDGE', () => {
  const registry = createDefaultNodeRegistry();
  const ids = { nextId: (prefix = 'n') => `${prefix}-new` };
  const doc: FlowDocument = {
    title: 't',
    root: { nodes: [], edges: [{ id: 'e1', from: 'a', to: 'b', label: '' }] },
  };
  const curve = { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } };
  const run = (start: FlowDocument, patch: object) =>
    executeCommand(start, { type: 'SHAPE_EDGE', path: [], edgeId: 'e1', ...patch }, ids, registry);

  it('sets a curve, drops it when a side changes, and swaps both ends on flip', () => {
    const curved = run(doc, { curve }).doc;
    expect(curved.root.edges[0]).toMatchObject({ curve });
    expect(run(curved, { fromSide: 'top' }).doc.root.edges[0]).not.toHaveProperty('curve');

    const shaped = run(run(doc, { fromSide: 'top' }).doc, { curve }).doc;
    const flipped = executeCommand(
      shaped,
      { type: 'FLIP_EDGE', path: [], edgeId: 'e1' },
      ids,
      registry,
    ).doc;
    expect(flipped.root.edges[0]).toEqual({
      id: 'e1',
      from: 'b',
      to: 'a',
      label: '',
      toSide: 'top',
      curve: { from: curve.to, to: curve.from },
    });
  });

  it('goes back to automatic with null and reports no change otherwise', () => {
    expect(run(doc, { curve: null }).changed).toBe(false);
    const sided = run(doc, { toSide: 'left' }).doc;
    expect(run(sided, { toSide: null }).doc.root.edges[0]).toEqual(doc.root.edges[0]);
  });
});
