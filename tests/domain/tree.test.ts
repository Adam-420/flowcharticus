import { describe, expect, it } from 'vitest';
import {
  collectLayers,
  countDeep,
  findEdge,
  findNode,
  getLayerAt,
  getLayerNames,
  isSamePath,
  layerSignature,
  mapNodesRecursive,
  pathKey,
  prefixLinks,
  remapLinks,
  startsWithPath,
  updateLayerAt,
} from '../../src/domain/tree.js';
import type {
  FlowDocument,
  FlowEdge,
  FlowNode,
  Layer,
  LayerPath,
} from '../../src/domain/types.js';

function makeNode(
  id: string,
  label: string,
  child: Layer | null = null,
  link: LayerPath | null = null,
): FlowNode {
  return {
    id,
    type: 'step',
    label,
    x: 0,
    y: 0,
    who: '',
    note: '',
    child,
    link,
  };
}

function makeEdge(id: string, from: string, to: string, label = ''): FlowEdge {
  return { id, from, to, label };
}

function makeSampleDoc(): FlowDocument {
  const grandchildLayer: Layer = {
    nodes: [makeNode('c1', 'Deep step', null, ['a'])],
    edges: [],
  };
  const childLayer: Layer = {
    nodes: [
      makeNode('b1', 'Open box', grandchildLayer, ['a', 'b1']),
      makeNode('b2', 'Close box', null, ['other']),
    ],
    edges: [makeEdge('e2', 'b1', 'b2', 'Next')],
  };
  const root: Layer = {
    nodes: [
      makeNode('a', 'Receive', childLayer),
      makeNode('other', '', null, []),
    ],
    edges: [makeEdge('e1', 'a', 'other')],
  };
  return { title: 'Sample Flow', root };
}

describe('tree', () => {
  describe('path helpers', () => {
    it('compares paths with isSamePath', () => {
      expect(isSamePath([], [])).toBe(true);
      expect(isSamePath(['a', 'b'], ['a', 'b'])).toBe(true);
      expect(isSamePath(['a'], ['a', 'b'])).toBe(false);
      expect(isSamePath(['a', 'c'], ['a', 'b'])).toBe(false);
    });

    it('checks prefix relationship with startsWithPath', () => {
      expect(startsWithPath([], [])).toBe(true);
      expect(startsWithPath(['a', 'b', 'c'], [])).toBe(true);
      expect(startsWithPath(['a', 'b', 'c'], ['a', 'b'])).toBe(true);
      expect(startsWithPath(['a', 'b'], ['a', 'b', 'c'])).toBe(false);
      expect(startsWithPath(['a', 'x'], ['a', 'b'])).toBe(false);
    });

    it('formats pathKey with slashes', () => {
      expect(pathKey([])).toBe('');
      expect(pathKey(['a'])).toBe('a');
      expect(pathKey(['a', 'b1', 'c1'])).toBe('a/b1/c1');
    });
  });

  describe('queries', () => {
    it('retrieves layer and parents with getLayerAt', () => {
      const doc = makeSampleDoc();

      const rootCtx = getLayerAt(doc, []);
      expect(rootCtx?.layer).toBe(doc.root);
      expect(rootCtx?.parents).toEqual([]);

      const deepCtx = getLayerAt(doc, ['a', 'b1']);
      expect(deepCtx?.parents.map((n) => n.id)).toEqual(['a', 'b1']);
      expect(deepCtx?.layer.nodes.map((n) => n.id)).toEqual(['c1']);

      // Missing node or node without child returns null
      expect(getLayerAt(doc, ['missing'])).toBeNull();
      expect(getLayerAt(doc, ['other'])).toBeNull();
      expect(getLayerAt(doc, ['a', 'b2', 'c1'])).toBeNull();
    });

    it('finds nodes and edges in a layer', () => {
      const doc = makeSampleDoc();
      expect(findNode(doc.root, 'a')?.label).toBe('Receive');
      expect(findNode(doc.root, 'nope')).toBeUndefined();
      expect(findEdge(doc.root, 'e1')?.to).toBe('other');
      expect(findEdge(doc.root, 'nope')).toBeUndefined();
    });

    it('counts total steps and layers recursively with countDeep', () => {
      const doc = makeSampleDoc();
      expect(countDeep(doc.root)).toEqual({ steps: 5, layers: 3 });
      expect(countDeep({ nodes: [], edges: [] })).toEqual({ steps: 0, layers: 1 });
    });

    it('resolves layer breadcrumb names with getLayerNames', () => {
      const doc = makeSampleDoc();
      expect(getLayerNames(doc, [])).toEqual(['Sample Flow']);
      expect(getLayerNames(doc, ['a', 'b1'])).toEqual(['Sample Flow', 'Receive', 'Open box']);
      expect(getLayerNames(doc, ['other'])).toBeNull();
      expect(getLayerNames(doc, ['missing'])).toBeNull();

      // Empty label falls back to 'Untitled'
      const untitledDoc: FlowDocument = {
        title: 'Root',
        root: {
          nodes: [makeNode('u1', '', { nodes: [], edges: [] })],
          edges: [],
        },
      };
      expect(getLayerNames(untitledDoc, ['u1'])).toEqual(['Root', 'Untitled']);
    });

    it('collects layers in depth-first preorder with collectLayers', () => {
      const doc = makeSampleDoc();
      expect(collectLayers(doc)).toEqual([
        { path: [], title: 'Sample Flow', depth: 0, nodeCount: 2, hasChildren: true },
        { path: ['a'], title: 'Receive', depth: 1, nodeCount: 2, hasChildren: true },
        { path: ['a', 'b1'], title: 'Open box', depth: 2, nodeCount: 1, hasChildren: false },
      ]);
    });

    it('computes structural layerSignature matching v4.11', () => {
      const doc = makeSampleDoc();
      expect(layerSignature(doc)).toBe('|a|a/b1');

      const flatDoc: FlowDocument = {
        title: 'Flat',
        root: { nodes: [makeNode('x', 'X')], edges: [] },
      };
      expect(layerSignature(flatDoc)).toBe('');
    });
  });

  describe('immutable transforms', () => {
    it('maps all nodes recursively without mutating original layer', () => {
      const doc = makeSampleDoc();
      const beforeSnapshot = JSON.stringify(doc.root);

      const upper = mapNodesRecursive(doc.root, (node) => ({
        ...node,
        label: node.label.toUpperCase(),
      }));

      expect(JSON.stringify(doc.root)).toBe(beforeSnapshot);
      expect(upper.nodes[0]?.label).toBe('RECEIVE');
      expect(upper.nodes[0]?.child?.nodes[0]?.label).toBe('OPEN BOX');
      expect(upper.nodes[0]?.child?.nodes[0]?.child?.nodes[0]?.label).toBe('DEEP STEP');
    });

    it('remaps matching links immutably with remapLinks', () => {
      const doc = makeSampleDoc();
      const beforeSnapshot = JSON.stringify(doc.root);

      const remapped = remapLinks(doc.root, ['a'], ['moved', 'a']);

      expect(JSON.stringify(doc.root)).toBe(beforeSnapshot);
      const childNodes = remapped.nodes[0]?.child?.nodes;
      expect(childNodes?.[0]?.link).toEqual(['moved', 'a', 'b1']);
      expect(childNodes?.[1]?.link).toEqual(['other']); // untouched
      expect(childNodes?.[0]?.child?.nodes[0]?.link).toEqual(['moved', 'a']);
      expect(remapped.nodes[1]?.link).toEqual([]); // untouched
    });

    it('prefixes all non-null links immutably with prefixLinks', () => {
      const doc = makeSampleDoc();
      const beforeSnapshot = JSON.stringify(doc.root);

      const prefixed = prefixLinks(doc.root, ['wrap']);

      expect(JSON.stringify(doc.root)).toBe(beforeSnapshot);
      expect(prefixed.nodes[1]?.link).toEqual(['wrap']);
      expect(prefixed.nodes[0]?.link).toBeNull();
      expect(prefixed.nodes[0]?.child?.nodes[0]?.link).toEqual(['wrap', 'a', 'b1']);
      expect(prefixed.nodes[0]?.child?.nodes[0]?.child?.nodes[0]?.link).toEqual(['wrap', 'a']);
    });

    it('updates a target layer immutably with updateLayerAt and returns null for invalid paths', () => {
      const doc = makeSampleDoc();
      const beforeSnapshot = JSON.stringify(doc);

      const updatedRoot = updateLayerAt(doc, [], (layer) => ({
        ...layer,
        nodes: [...layer.nodes, makeNode('extra', 'Extra')],
      }));
      expect(updatedRoot?.root.nodes.map((n) => n.id)).toEqual(['a', 'other', 'extra']);
      expect(JSON.stringify(doc)).toBe(beforeSnapshot);

      const updatedDeep = updateLayerAt(doc, ['a', 'b1'], (layer) => ({
        ...layer,
        nodes: [...layer.nodes, makeNode('c2', 'Second deep')],
      }));
      expect(getLayerAt(updatedDeep!, ['a', 'b1'])?.layer.nodes.map((n) => n.id)).toEqual([
        'c1',
        'c2',
      ]);
      // Unmodified sibling node preserves reference via structural sharing
      expect(updatedDeep?.root.nodes[1]).toBe(doc.root.nodes[1]);
      expect(JSON.stringify(doc)).toBe(beforeSnapshot);

      expect(updateLayerAt(doc, ['missing'], (l) => l)).toBeNull();
      expect(updateLayerAt(doc, ['other'], (l) => l)).toBeNull();
    });
  });
});
