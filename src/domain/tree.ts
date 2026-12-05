import type {
  DeepCount,
  FlowDocument,
  FlowEdge,
  FlowNode,
  Layer,
  LayerContext,
  LayerEntry,
  LayerPath,
} from './types.js';

/** Returns true when two layer paths have identical segments. */
export function isSamePath(first: LayerPath, second: LayerPath): boolean {
  return (
    first.length === second.length && first.every((segment, index) => segment === second[index])
  );
}

/** Returns true when path starts with all segments of prefix. */
export function startsWithPath(path: LayerPath, prefix: LayerPath): boolean {
  return path.length >= prefix.length && prefix.every((segment, index) => path[index] === segment);
}

/** Formats a LayerPath as a slash-delimited string key. */
export function pathKey(path: LayerPath): string {
  return path.join('/');
}

/** Resolves a LayerPath within doc, returning the target layer and its ancestor nodes, or null if invalid. */
export function getLayerAt(doc: FlowDocument, path: LayerPath): LayerContext | null {
  let currentLayer = doc.root;
  const parents: FlowNode[] = [];

  for (const nodeId of path) {
    const node = findNode(currentLayer, nodeId);
    if (!node || node.child === null) {
      return null;
    }
    parents.push(node);
    currentLayer = node.child;
  }

  return { layer: currentLayer, parents };
}

/** Finds a node by ID within a single layer. */
export function findNode(layer: Layer, id: string): FlowNode | undefined {
  return layer.nodes.find((node) => node.id === id);
}

/** Finds an edge by ID within a single layer. */
export function findEdge(layer: Layer, id: string): FlowEdge | undefined {
  return layer.edges.find((edge) => edge.id === id);
}

/** Recursively counts total steps and layers rooted at the given layer. */
export function countDeep(layer: Layer): DeepCount {
  let steps = layer.nodes.length;
  let layers = 1;

  for (const node of layer.nodes) {
    if (node.child !== null) {
      const childCounts = countDeep(node.child);
      steps += childCounts.steps;
      layers += childCounts.layers;
    }
  }

  return { steps, layers };
}

/** Resolves the breadcrumb display names along a LayerPath, or null if the path does not exist. */
export function getLayerNames(doc: FlowDocument, path: LayerPath): string[] | null {
  let currentLayer = doc.root;
  const names: string[] = [doc.title];

  for (const nodeId of path) {
    const node = findNode(currentLayer, nodeId);
    if (!node || node.child === null) {
      return null;
    }
    names.push(node.label || 'Untitled');
    currentLayer = node.child;
  }

  return names;
}

/** Collects all layers in depth-first preorder for outline and layer-picker views. */
export function collectLayers(doc: FlowDocument): LayerEntry[] {
  const entries: LayerEntry[] = [];

  function walk(layer: Layer, path: LayerPath, title: string, depth: number): void {
    const hasChildren = layer.nodes.some((node) => node.child !== null);
    entries.push({
      path,
      title,
      depth,
      nodeCount: layer.nodes.length,
      hasChildren,
    });
    for (const node of layer.nodes) {
      if (node.child !== null) {
        walk(node.child, [...path, node.id], node.label, depth + 1);
      }
    }
  }

  walk(doc.root, [], doc.title, 0);
  return entries;
}

/** Produces a canonical structural signature string of all layer paths in depth-first order. */
export function layerSignature(doc: FlowDocument): string {
  const keys: string[] = [];

  function walk(layer: Layer, path: LayerPath): void {
    keys.push(pathKey(path));
    for (const node of layer.nodes) {
      if (node.child !== null) {
        walk(node.child, [...path, node.id]);
      }
    }
  }

  walk(doc.root, []);
  return keys.join('|');
}

/** Immutably transforms every node in a layer and all nested child layers (bottom-up). */
export function mapNodesRecursive(layer: Layer, fn: (node: FlowNode) => FlowNode): Layer {
  return {
    ...layer,
    nodes: layer.nodes.map((node) => {
      const mappedChild = node.child !== null ? mapNodesRecursive(node.child, fn) : null;
      return fn({ ...node, child: mappedChild });
    }),
  };
}

/** Immutably rewrites all node links starting with oldPrefix to start with newPrefix instead. */
export function remapLinks(layer: Layer, oldPrefix: LayerPath, newPrefix: LayerPath): Layer {
  return mapNodesRecursive(layer, (node) => {
    if (node.link !== null && startsWithPath(node.link, oldPrefix)) {
      return {
        ...node,
        link: [...newPrefix, ...node.link.slice(oldPrefix.length)],
      };
    }
    return node;
  });
}

/** Immutably prepends prefix to every non-null node link in the layer subtree. */
export function prefixLinks(layer: Layer, prefix: LayerPath): Layer {
  return mapNodesRecursive(layer, (node) => {
    if (node.link !== null) {
      return {
        ...node,
        link: [...prefix, ...node.link],
      };
    }
    return node;
  });
}

function updateNestedLayer(
  layer: Layer,
  path: LayerPath,
  depth: number,
  updater: (target: Layer) => Layer,
): Layer | null {
  const targetId = path[depth];
  if (targetId === undefined) {
    return updater(layer);
  }

  const targetIndex = layer.nodes.findIndex((node) => node.id === targetId);
  if (targetIndex === -1) {
    return null;
  }

  const targetNode = layer.nodes[targetIndex];
  if (!targetNode || targetNode.child === null) {
    return null;
  }

  const updatedChild = updateNestedLayer(targetNode.child, path, depth + 1, updater);
  if (updatedChild === null) {
    return null;
  }

  const nextNodes = layer.nodes.slice();
  nextNodes[targetIndex] = { ...targetNode, child: updatedChild };
  return { ...layer, nodes: nextNodes };
}

/** Immutably updates the layer at path via updater, returning null if path does not exist. */
export function updateLayerAt(
  doc: FlowDocument,
  path: LayerPath,
  updater: (layer: Layer) => Layer,
): FlowDocument | null {
  const nextRoot = updateNestedLayer(doc.root, path, 0, updater);
  if (nextRoot === null) {
    return null;
  }
  return {
    ...doc,
    root: nextRoot,
  };
}

/** How many layers of sub-flow lie under a step, following the deepest branch. */
export function subflowDepth(node: FlowNode): number {
  if (node.child === null) return 0;
  return 1 + Math.max(0, ...node.child.nodes.map(subflowDepth));
}
