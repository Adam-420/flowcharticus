import { findDropSpot } from './geometry.js';
import type { NodeTypeRegistry } from './node-registry.js';
import { noteStyleOf, PROCESS_FIELDS, processNotesOf, withNotes } from './notes.js';
import {
  DEFAULT_LAYOUT,
  symmetricLayout,
  type LayoutOptions,
  type LayoutStyle,
} from './symmetric-layout.js';
import {
  findEdge,
  findNode,
  getLayerAt,
  isSamePath,
  mapNodesRecursive,
  prefixLinks,
  remapLinks,
  startsWithPath,
  updateLayerAt,
} from './tree.js';
import type {
  FlowDocument,
  FlowEdge,
  FlowNode,
  IdGenerator,
  EdgeCurve,
  Layer,
  LayerPath,
  NodeSide,
  NodeTypeId,
  NoteStyle,
  ProcessNotes,
  Selection,
} from './types.js';

export type NodePatch = Partial<Pick<FlowNode, 'label' | 'type' | 'who' | 'note'>> & {
  readonly noteStyle?: NoteStyle;
  /** Only the headings being changed. */
  readonly process?: Partial<ProcessNotes>;
};

/**
 * Where a pasted step came from: copied or cut from this chart, or taken from another chart,
 * whose layer paths mean nothing here.
 */
export type PasteOrigin = 'copy' | 'cut' | 'other-chart';

export type DocumentCommand =
  | { readonly type: 'SET_TITLE'; readonly title: string }
  | {
      readonly type: 'ADD_NODE';
      readonly path: LayerPath;
      readonly nodeType: NodeTypeId;
      readonly x: number;
      readonly y: number;
      readonly label?: string;
    }
  | {
      readonly type: 'ADD_CONNECTED_NODE';
      readonly path: LayerPath;
      readonly fromNodeId: string;
      readonly nodeType: NodeTypeId;
      readonly x: number;
      readonly y: number;
      readonly fromSide?: NodeSide;
    }
  | {
      readonly type: 'MOVE_NODE';
      readonly path: LayerPath;
      readonly nodeId: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: 'ARRANGE_LAYER';
      readonly path: LayerPath;
      readonly style: LayoutStyle;
      readonly options?: LayoutOptions;
    }
  | {
      readonly type: 'UPDATE_NODE';
      readonly path: LayerPath;
      readonly nodeId: string;
      readonly patch: NodePatch;
    }
  | {
      readonly type: 'DROP_NODE_INTO';
      readonly path: LayerPath;
      readonly nodeId: string;
      readonly targetNodeId: string;
    }
  | {
      readonly type: 'PASTE_NODE';
      readonly path: LayerPath;
      readonly node: FlowNode;
      /** The layer the step was copied or cut from. */
      readonly sourcePath: LayerPath;
      readonly origin: PasteOrigin;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: 'ADD_EDGE';
      readonly path: LayerPath;
      readonly from: string;
      readonly to: string;
      readonly label?: string;
      readonly fromSide?: NodeSide;
    }
  | {
      readonly type: 'SHAPE_EDGE';
      readonly path: LayerPath;
      readonly edgeId: string;
      /** null goes back to automatic; absent leaves it alone. Changing a side drops the curve. */
      readonly fromSide?: NodeSide | null;
      readonly toSide?: NodeSide | null;
      readonly curve?: EdgeCurve | null;
    }
  | {
      readonly type: 'UPDATE_EDGE';
      readonly path: LayerPath;
      readonly edgeId: string;
      readonly label: string;
    }
  | { readonly type: 'FLIP_EDGE'; readonly path: LayerPath; readonly edgeId: string }
  | {
      readonly type: 'DELETE_SELECTION';
      readonly path: LayerPath;
      readonly selection: NonNullable<Selection>;
    }
  | { readonly type: 'ENSURE_SUBFLOW'; readonly path: LayerPath; readonly nodeId: string }
  | { readonly type: 'REMOVE_SUBFLOW'; readonly path: LayerPath; readonly nodeId: string }
  | {
      readonly type: 'SET_LINK';
      readonly path: LayerPath;
      readonly nodeId: string;
      readonly targetPath: LayerPath;
    }
  | { readonly type: 'REMOVE_LINK'; readonly path: LayerPath; readonly nodeId: string }
  | { readonly type: 'RENAME_LAYER'; readonly path: LayerPath; readonly name: string }
  | { readonly type: 'WRAP_IN_PARENT_LAYER'; readonly title: string }
  | { readonly type: 'REPLACE_DOCUMENT'; readonly doc: FlowDocument };

export interface CommandResult {
  readonly doc: FlowDocument;
  readonly changed: boolean;
  readonly createdNodeId?: string;
  readonly createdEdgeId?: string;
  readonly removedEdgeCount?: number;
  readonly createdSubflow?: boolean;
  readonly removedLinkCount?: number;
  readonly error?: string;
}

function noChange(doc: FlowDocument): CommandResult {
  return { doc, changed: false };
}

function fail(doc: FlowDocument, error: string): CommandResult {
  return { doc, changed: false, error };
}

function generateUniqueId(
  existingIds: ReadonlySet<string>,
  ids: IdGenerator,
  prefix?: string,
): string {
  let candidate = ids.nextId(prefix);
  while (existingIds.has(candidate)) {
    candidate = ids.nextId(prefix);
  }
  return candidate;
}

function existingNodeIdSet(layer: Layer): Set<string> {
  return new Set(layer.nodes.map((node) => node.id));
}

function existingEdgeIdSet(layer: Layer): Set<string> {
  return new Set(layer.edges.map((edge) => edge.id));
}

function replaceNodeInLayer(layer: Layer, nextNode: FlowNode): Layer {
  return {
    ...layer,
    nodes: layer.nodes.map((node) => (node.id === nextNode.id ? nextNode : node)),
  };
}

function resolveNodeType(nodeType: NodeTypeId, registry: NodeTypeRegistry): NodeTypeId {
  return registry.has(nodeType) ? nodeType : 'step';
}

function buildNewNode(
  id: string,
  nodeType: NodeTypeId,
  x: number,
  y: number,
  registry: NodeTypeRegistry,
  label?: string,
): FlowNode {
  const resolvedType = resolveNodeType(nodeType, registry);
  const spec = registry.get(resolvedType);
  return {
    id,
    type: resolvedType,
    label: label ?? spec.defaultLabel,
    x,
    y,
    who: '',
    note: '',
    child: null,
    link: null,
  };
}

function buildEdge(
  layer: Layer,
  fromNode: FlowNode,
  toId: string,
  ids: IdGenerator,
  registry: NodeTypeRegistry,
  explicitLabel?: string,
  fromSide?: NodeSide,
): FlowEdge {
  const existingOuts = layer.edges.filter((edge) => edge.from === fromNode.id).length;
  const label = explicitLabel ?? registry.get(fromNode.type).defaultOutgoingEdgeLabel(existingOuts);
  const edgeId = generateUniqueId(existingEdgeIdSet(layer), ids, 'e');
  const edge = { id: edgeId, from: fromNode.id, to: toId, label };
  return fromSide ? { ...edge, fromSide } : edge;
}

function executeAddNode(
  doc: FlowDocument,
  path: LayerPath,
  nodeType: NodeTypeId,
  x: number,
  y: number,
  ids: IdGenerator,
  registry: NodeTypeRegistry,
  label?: string,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const nodeId = generateUniqueId(existingNodeIdSet(ctx.layer), ids);
  const nextNode = buildNewNode(nodeId, nodeType, x, y, registry, label);
  const nextDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    nodes: [...layer.nodes, nextNode],
  }));
  return nextDoc
    ? { doc: nextDoc, changed: true, createdNodeId: nodeId }
    : fail(doc, 'Target layer not found');
}

function executeAddConnectedNode(
  doc: FlowDocument,
  path: LayerPath,
  fromNodeId: string,
  nodeType: NodeTypeId,
  x: number,
  y: number,
  ids: IdGenerator,
  registry: NodeTypeRegistry,
  fromSide?: NodeSide,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const fromNode = findNode(ctx.layer, fromNodeId);
  if (!fromNode) {
    return fail(doc, 'Source node not found');
  }
  const createdNodeId = generateUniqueId(existingNodeIdSet(ctx.layer), ids);
  const nextNode = buildNewNode(createdNodeId, nodeType, x, y, registry);
  const nextEdge = buildEdge(
    ctx.layer,
    fromNode,
    createdNodeId,
    ids,
    registry,
    undefined,
    fromSide,
  );
  const nextDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    nodes: [...layer.nodes, nextNode],
    edges: [...layer.edges, nextEdge],
  }));
  return nextDoc
    ? { doc: nextDoc, changed: true, createdNodeId, createdEdgeId: nextEdge.id }
    : fail(doc, 'Target layer not found');
}

function executeMoveNode(
  doc: FlowDocument,
  path: LayerPath,
  nodeId: string,
  x: number,
  y: number,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const node = findNode(ctx.layer, nodeId);
  if (!node) {
    return fail(doc, 'Node not found');
  }
  if (node.x === x && node.y === y) {
    return noChange(doc);
  }
  const nextDoc = updateLayerAt(doc, path, (layer) => replaceNodeInLayer(layer, { ...node, x, y }));
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeArrangeLayer(
  doc: FlowDocument,
  path: LayerPath,
  style: LayoutStyle,
  registry: NodeTypeRegistry,
  options?: LayoutOptions,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const positions = symmetricLayout(ctx.layer, style, registry, options);
  const nodes = ctx.layer.nodes.map((node) => {
    const spot = positions.get(node.id)!;
    return spot.x === node.x && spot.y === node.y ? node : { ...node, ...spot };
  });
  const settings = { ...DEFAULT_LAYOUT, ...options, style };
  const saved = ctx.layer.layout;
  const sameSettings =
    saved !== undefined &&
    Object.entries(settings).every(([key, value]) => saved[key as keyof typeof saved] === value);
  if (sameSettings && nodes.every((node, index) => node === ctx.layer.nodes[index])) {
    return noChange(doc);
  }
  const nextDoc = updateLayerAt(doc, path, (layer) => ({ ...layer, nodes, layout: settings }));
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeUpdateNode(
  doc: FlowDocument,
  path: LayerPath,
  nodeId: string,
  patch: NodePatch,
  registry: NodeTypeRegistry,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const node = findNode(ctx.layer, nodeId);
  if (!node) {
    return fail(doc, 'Node not found');
  }
  const nextLabel = patch.label !== undefined ? patch.label : node.label;
  const nextType = patch.type !== undefined ? resolveNodeType(patch.type, registry) : node.type;
  const nextWho = patch.who !== undefined ? patch.who : node.who;
  const nextNote = patch.note !== undefined ? patch.note : node.note;
  const nextStyle = patch.noteStyle ?? noteStyleOf(node);
  const currentProcess = processNotesOf(node);
  const nextProcess = { ...currentProcess, ...patch.process };

  if (
    nextLabel === node.label &&
    nextType === node.type &&
    nextWho === node.who &&
    nextNote === node.note &&
    nextStyle === noteStyleOf(node) &&
    PROCESS_FIELDS.every(({ key }) => nextProcess[key] === currentProcess[key])
  ) {
    return noChange(doc);
  }

  const nextDoc = updateLayerAt(doc, path, (layer) =>
    replaceNodeInLayer(
      layer,
      withNotes(
        { ...node, label: nextLabel, type: nextType, who: nextWho, note: nextNote },
        nextStyle,
        nextProcess,
      ),
    ),
  );
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeDropNodeInto(
  doc: FlowDocument,
  path: LayerPath,
  nodeId: string,
  targetNodeId: string,
  ids: IdGenerator,
): CommandResult {
  if (nodeId === targetNodeId) {
    return fail(doc, 'Cannot drop a node into itself');
  }
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const movedNode = findNode(ctx.layer, nodeId);
  const targetNode = findNode(ctx.layer, targetNodeId);
  if (!movedNode || !targetNode) {
    return fail(doc, 'Node not found');
  }

  const nextEdges = ctx.layer.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId);
  const removedEdgeCount = ctx.layer.edges.length - nextEdges.length;
  const createdSubflow = targetNode.child === null;
  const targetChild: Layer = targetNode.child ?? { nodes: [], edges: [] };

  const childNodeIds = existingNodeIdSet(targetChild);
  const finalMovedId = childNodeIds.has(movedNode.id)
    ? generateUniqueId(childNodeIds, ids)
    : movedNode.id;
  const dropSpot = findDropSpot(targetChild);
  const relocatedNode: FlowNode = {
    ...movedNode,
    id: finalMovedId,
    x: dropSpot.x,
    y: dropSpot.y,
  };
  const nextTargetChild: Layer = {
    ...targetChild,
    nodes: [...targetChild.nodes, relocatedNode],
  };
  const nextTargetNode: FlowNode = {
    ...targetNode,
    child: nextTargetChild,
  };

  const updatedDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    nodes: layer.nodes
      .filter((node) => node.id !== nodeId)
      .map((node) => (node.id === targetNodeId ? nextTargetNode : node)),
    edges: nextEdges,
  }));
  if (!updatedDoc) {
    return fail(doc, 'Target layer not found');
  }

  const oldPrefix: LayerPath = [...path, nodeId];
  const newPrefix: LayerPath = [...path, targetNodeId, finalMovedId];
  return {
    doc: {
      ...updatedDoc,
      root: remapLinks(updatedDoc.root, oldPrefix, newPrefix),
    },
    changed: true,
    removedEdgeCount,
    createdSubflow,
  };
}

function executePasteNode(
  doc: FlowDocument,
  command: Extract<DocumentCommand, { type: 'PASTE_NODE' }>,
  ids: IdGenerator,
): CommandResult {
  const { path, node, sourcePath, origin, x, y } = command;
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }

  const takenIds = existingNodeIdSet(ctx.layer);
  // A cut step keeps its id where it can. A copy always gets its own.
  const nodeId =
    origin === 'cut' && !takenIds.has(node.id) ? node.id : generateUniqueId(takenIds, ids);
  const oldPrefix: LayerPath = [...sourcePath, node.id];
  const newPrefix: LayerPath = [...path, nodeId];
  const placed: Layer = { nodes: [{ ...node, id: nodeId, x, y }], edges: [] };

  const inserted = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    nodes: [...layer.nodes, ...placed.nodes],
  }));
  if (!inserted) {
    return fail(doc, 'Target layer not found');
  }

  // Links within the pasted steps follow the copy. Others stay if they still lead somewhere.
  let removedLinkCount = 0;
  const relinked = mapNodesRecursive(placed, (item) => {
    if (item.link === null) return item;
    if (startsWithPath(item.link, oldPrefix)) {
      return { ...item, link: [...newPrefix, ...item.link.slice(oldPrefix.length)] };
    }
    const linksToOwnLayer = item.id === nodeId && isSamePath(item.link, path);
    if (origin !== 'other-chart' && !linksToOwnLayer && getLayerAt(inserted, item.link)) {
      return item;
    }
    removedLinkCount += 1;
    return { ...item, link: null };
  });
  const pasted = relinked.nodes[0]!;

  // Links that pointed into a step before it was cut follow it to its new place
  const source = getLayerAt(doc, sourcePath);
  const wasMoved = origin === 'cut' && !(source && findNode(source.layer, node.id));
  const root = wasMoved ? remapLinks(inserted.root, oldPrefix, newPrefix) : inserted.root;
  const nextDoc = updateLayerAt({ ...inserted, root }, path, (layer) =>
    replaceNodeInLayer(layer, pasted),
  );

  return nextDoc
    ? { doc: nextDoc, changed: true, createdNodeId: nodeId, removedLinkCount }
    : fail(doc, 'Target layer not found');
}

function executeAddEdge(
  doc: FlowDocument,
  path: LayerPath,
  from: string,
  to: string,
  ids: IdGenerator,
  registry: NodeTypeRegistry,
  label?: string,
  fromSide?: NodeSide,
): CommandResult {
  if (from === to) {
    return noChange(doc);
  }
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const fromNode = findNode(ctx.layer, from);
  const toNode = findNode(ctx.layer, to);
  if (!fromNode || !toNode) {
    return fail(doc, 'Endpoint node not found');
  }
  if (ctx.layer.edges.some((edge) => edge.from === from && edge.to === to)) {
    return noChange(doc);
  }

  const nextEdge = buildEdge(ctx.layer, fromNode, to, ids, registry, label, fromSide);
  const nextDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    edges: [...layer.edges, nextEdge],
  }));
  return nextDoc
    ? { doc: nextDoc, changed: true, createdEdgeId: nextEdge.id }
    : fail(doc, 'Target layer not found');
}

function executeUpdateEdge(
  doc: FlowDocument,
  path: LayerPath,
  edgeId: string,
  label: string,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const edge = findEdge(ctx.layer, edgeId);
  if (!edge) {
    return fail(doc, 'Edge not found');
  }
  if (edge.label === label) {
    return noChange(doc);
  }
  const nextDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    edges: layer.edges.map((item) => (item.id === edgeId ? { ...item, label } : item)),
  }));
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeShapeEdge(
  doc: FlowDocument,
  command: Extract<DocumentCommand, { type: 'SHAPE_EDGE' }>,
): CommandResult {
  const { path, edgeId } = command;
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const edge = findEdge(ctx.layer, edgeId);
  if (!edge) {
    return fail(doc, 'Edge not found');
  }
  const fromSide = command.fromSide === undefined ? edge.fromSide : (command.fromSide ?? undefined);
  const toSide = command.toSide === undefined ? edge.toSide : (command.toSide ?? undefined);
  const sideChanged = fromSide !== edge.fromSide || toSide !== edge.toSide;
  const kept = sideChanged ? undefined : edge.curve;
  const curve = command.curve === undefined ? kept : (command.curve ?? undefined);
  if (!sideChanged && curve === edge.curve) {
    return noChange(doc);
  }
  const { id, from, to, label } = edge;
  const shaped: FlowEdge = {
    id,
    from,
    to,
    label,
    ...(fromSide && { fromSide }),
    ...(toSide && { toSide }),
    ...(curve && { curve }),
  };
  const nextDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    edges: layer.edges.map((item) => (item.id === edgeId ? shaped : item)),
  }));
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

/** The same connection running the other way, drawn along the same line. */
function reverseEdge({ id, from, to, label, fromSide, toSide, curve }: FlowEdge): FlowEdge {
  return {
    id,
    from: to,
    to: from,
    label,
    ...(toSide && { fromSide: toSide }),
    ...(fromSide && { toSide: fromSide }),
    ...(curve && { curve: { from: curve.to, to: curve.from } }),
  };
}

function executeFlipEdge(doc: FlowDocument, path: LayerPath, edgeId: string): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const edge = findEdge(ctx.layer, edgeId);
  if (!edge) {
    return fail(doc, 'Edge not found');
  }
  const reverseExists = ctx.layer.edges.some(
    (other) => other.from === edge.to && other.to === edge.from,
  );
  if (reverseExists) {
    return fail(doc, 'A connection already runs the other way');
  }
  const nextDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    edges: layer.edges.map((item) => (item.id === edgeId ? reverseEdge(item) : item)),
  }));
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeDeleteSelection(
  doc: FlowDocument,
  path: LayerPath,
  selection: NonNullable<Selection>,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  if (selection.kind === 'node') {
    if (!findNode(ctx.layer, selection.id)) {
      return noChange(doc);
    }
    const nextEdges = ctx.layer.edges.filter(
      (edge) => edge.from !== selection.id && edge.to !== selection.id,
    );
    const removedEdgeCount = ctx.layer.edges.length - nextEdges.length;
    const nextDoc = updateLayerAt(doc, path, (layer) => ({
      ...layer,
      nodes: layer.nodes.filter((node) => node.id !== selection.id),
      edges: nextEdges,
    }));
    return nextDoc
      ? { doc: nextDoc, changed: true, removedEdgeCount }
      : fail(doc, 'Target layer not found');
  }

  if (!findEdge(ctx.layer, selection.id)) {
    return noChange(doc);
  }
  const nextDoc = updateLayerAt(doc, path, (layer) => ({
    ...layer,
    edges: layer.edges.filter((edge) => edge.id !== selection.id),
  }));
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeEnsureSubflow(
  doc: FlowDocument,
  path: LayerPath,
  nodeId: string,
  ids: IdGenerator,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const node = findNode(ctx.layer, nodeId);
  if (!node) {
    return fail(doc, 'Node not found');
  }
  if (node.child !== null) {
    return { doc, changed: false, createdSubflow: false };
  }

  const startId = ids.nextId('s');
  const endId = generateUniqueId(new Set([startId]), ids, 'e');
  const subflow: Layer = {
    nodes: [
      {
        id: startId,
        type: 'term',
        label: 'Start',
        x: 120,
        y: 160,
        who: '',
        note: '',
        child: null,
        link: null,
      },
      {
        id: endId,
        type: 'term',
        label: 'End',
        x: 480,
        y: 160,
        who: '',
        note: '',
        child: null,
        link: null,
      },
    ],
    edges: [],
  };

  const nextDoc = updateLayerAt(doc, path, (layer) =>
    replaceNodeInLayer(layer, { ...node, child: subflow }),
  );
  return nextDoc
    ? { doc: nextDoc, changed: true, createdSubflow: true }
    : fail(doc, 'Target layer not found');
}

function executeRemoveSubflow(doc: FlowDocument, path: LayerPath, nodeId: string): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const node = findNode(ctx.layer, nodeId);
  if (!node) {
    return fail(doc, 'Node not found');
  }
  if (node.child === null) {
    return noChange(doc);
  }
  const nextDoc = updateLayerAt(doc, path, (layer) =>
    replaceNodeInLayer(layer, { ...node, child: null }),
  );
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeSetLink(
  doc: FlowDocument,
  path: LayerPath,
  nodeId: string,
  targetPath: LayerPath,
): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const node = findNode(ctx.layer, nodeId);
  if (!node) {
    return fail(doc, 'Node not found');
  }
  if (isSamePath(path, targetPath)) {
    return fail(doc, 'Cannot link a layer to itself');
  }
  if (getLayerAt(doc, targetPath) === null) {
    return fail(doc, 'Linked layer does not exist');
  }
  if (node.link !== null && isSamePath(node.link, targetPath)) {
    return noChange(doc);
  }

  const nextDoc = updateLayerAt(doc, path, (layer) =>
    replaceNodeInLayer(layer, { ...node, link: targetPath.slice() }),
  );
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeRemoveLink(doc: FlowDocument, path: LayerPath, nodeId: string): CommandResult {
  const ctx = getLayerAt(doc, path);
  if (!ctx) {
    return fail(doc, 'Target layer not found');
  }
  const node = findNode(ctx.layer, nodeId);
  if (!node) {
    return fail(doc, 'Node not found');
  }
  if (node.link === null) {
    return noChange(doc);
  }
  const nextDoc = updateLayerAt(doc, path, (layer) =>
    replaceNodeInLayer(layer, { ...node, link: null }),
  );
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeRenameLayer(doc: FlowDocument, path: LayerPath, name: string): CommandResult {
  const trimmed = name.trim();
  if (!trimmed) {
    return fail(doc, 'Name cannot be empty');
  }
  if (path.length === 0) {
    if (doc.title === trimmed) {
      return noChange(doc);
    }
    return { doc: { ...doc, title: trimmed }, changed: true };
  }

  const parentPath = path.slice(0, -1);
  const targetNodeId = path[path.length - 1];
  if (targetNodeId === undefined) {
    return fail(doc, 'Target layer not found');
  }
  const parentCtx = getLayerAt(doc, parentPath);
  if (!parentCtx) {
    return fail(doc, 'Target layer not found');
  }
  const targetNode = findNode(parentCtx.layer, targetNodeId);
  if (!targetNode) {
    return fail(doc, 'Target layer not found');
  }
  if (targetNode.label === trimmed) {
    return noChange(doc);
  }

  const nextDoc = updateLayerAt(doc, parentPath, (layer) =>
    replaceNodeInLayer(layer, { ...targetNode, label: trimmed }),
  );
  return nextDoc ? { doc: nextDoc, changed: true } : fail(doc, 'Target layer not found');
}

function executeWrapInParentLayer(
  doc: FlowDocument,
  title: string,
  ids: IdGenerator,
): CommandResult {
  const trimmed = title.trim();
  if (!trimmed) {
    return fail(doc, 'Title cannot be empty');
  }
  const parentId = ids.nextId('parent');
  const wrappedChild = prefixLinks(doc.root, [parentId]);
  const parentNode: FlowNode = {
    id: parentId,
    type: 'step',
    label: doc.title,
    x: 240,
    y: 180,
    who: '',
    note: '',
    child: wrappedChild,
    link: null,
  };
  return {
    doc: {
      title: trimmed,
      root: {
        nodes: [parentNode],
        edges: [],
      },
    },
    changed: true,
    createdNodeId: parentId,
  };
}

/** Executes an immutable domain command against doc, returning the next doc and metadata. */
export function executeCommand(
  doc: FlowDocument,
  command: DocumentCommand,
  ids: IdGenerator,
  registry: NodeTypeRegistry,
): CommandResult {
  switch (command.type) {
    case 'SET_TITLE':
      return doc.title === command.title
        ? noChange(doc)
        : { doc: { ...doc, title: command.title }, changed: true };
    case 'ADD_NODE':
      return executeAddNode(
        doc,
        command.path,
        command.nodeType,
        command.x,
        command.y,
        ids,
        registry,
        command.label,
      );
    case 'ADD_CONNECTED_NODE':
      return executeAddConnectedNode(
        doc,
        command.path,
        command.fromNodeId,
        command.nodeType,
        command.x,
        command.y,
        ids,
        registry,
        command.fromSide,
      );
    case 'MOVE_NODE':
      return executeMoveNode(doc, command.path, command.nodeId, command.x, command.y);
    case 'ARRANGE_LAYER':
      return executeArrangeLayer(doc, command.path, command.style, registry, command.options);
    case 'UPDATE_NODE':
      return executeUpdateNode(doc, command.path, command.nodeId, command.patch, registry);
    case 'DROP_NODE_INTO':
      return executeDropNodeInto(doc, command.path, command.nodeId, command.targetNodeId, ids);
    case 'PASTE_NODE':
      return executePasteNode(doc, command, ids);
    case 'ADD_EDGE':
      return executeAddEdge(
        doc,
        command.path,
        command.from,
        command.to,
        ids,
        registry,
        command.label,
        command.fromSide,
      );
    case 'SHAPE_EDGE':
      return executeShapeEdge(doc, command);
    case 'UPDATE_EDGE':
      return executeUpdateEdge(doc, command.path, command.edgeId, command.label);
    case 'FLIP_EDGE':
      return executeFlipEdge(doc, command.path, command.edgeId);
    case 'DELETE_SELECTION':
      return executeDeleteSelection(doc, command.path, command.selection);
    case 'ENSURE_SUBFLOW':
      return executeEnsureSubflow(doc, command.path, command.nodeId, ids);
    case 'REMOVE_SUBFLOW':
      return executeRemoveSubflow(doc, command.path, command.nodeId);
    case 'SET_LINK':
      return executeSetLink(doc, command.path, command.nodeId, command.targetPath);
    case 'REMOVE_LINK':
      return executeRemoveLink(doc, command.path, command.nodeId);
    case 'RENAME_LAYER':
      return executeRenameLayer(doc, command.path, command.name);
    case 'WRAP_IN_PARENT_LAYER':
      return executeWrapInParentLayer(doc, command.title, ids);
    case 'REPLACE_DOCUMENT':
      return { doc: command.doc, changed: true };
  }
}
