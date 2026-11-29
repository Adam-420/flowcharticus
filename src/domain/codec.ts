import { defaultNodeRegistry, type NodeTypeRegistry } from './node-registry.js';
import type {
  FlowDocument,
  FlowEdge,
  FlowNode,
  IdGenerator,
  Layer,
  LayerPath,
  NodeTypeId,
} from './types.js';

type SeedNodeTuple = readonly [
  id: string,
  type: NodeTypeId,
  label: string,
  x: number,
  y: number,
  who?: string,
  note?: string,
  child?: Layer | null,
];

type SeedEdgeTuple = readonly [from: string, to: string, label?: string];

interface V3MajorEntry {
  readonly origId: unknown;
  readonly node: FlowNode;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringOrEmpty(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'boolean' || value === null || value === undefined) {
    return fallback;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return parsed === 0 ? 0 : parsed;
}

function normalizeNodeType(rawType: unknown, registry: NodeTypeRegistry): NodeTypeId {
  return typeof rawType === 'string' && registry.has(rawType) ? rawType : 'step';
}

function normalizeLink(rawLink: unknown): LayerPath | null {
  if (!Array.isArray(rawLink)) {
    return null;
  }
  const valid = rawLink.every((segment): segment is string => typeof segment === 'string');
  return valid ? rawLink.slice() : null;
}

function normalizeNode(
  rawNode: unknown,
  ids: IdGenerator,
  registry: NodeTypeRegistry,
): FlowNode | null {
  if (!isRecord(rawNode) || typeof rawNode.id !== 'string') {
    return null;
  }
  return {
    id: rawNode.id,
    type: normalizeNodeType(rawNode.type, registry),
    label: toStringOrEmpty(rawNode.label),
    x: toFiniteNumber(rawNode.x, 0),
    y: toFiniteNumber(rawNode.y, 0),
    who: toStringOrEmpty(rawNode.who),
    note: toStringOrEmpty(rawNode.note),
    child: rawNode.child ? normalizeLayer(rawNode.child, ids, registry) : null,
    link: normalizeLink(rawNode.link),
  };
}

function normalizeEdgeId(rawId: unknown, ids: IdGenerator): string {
  if (typeof rawId === 'string' && rawId.length > 0) {
    return rawId;
  }
  if (rawId !== null && rawId !== undefined && String(rawId).length > 0) {
    return String(rawId);
  }
  return ids.nextId('e');
}

/** Normalizes and validates a raw layer object, filtering invalid nodes and dangling edges. */
export function normalizeLayer(
  raw: unknown,
  ids: IdGenerator,
  registry: NodeTypeRegistry = defaultNodeRegistry,
): Layer | null {
  if (!isRecord(raw) || !Array.isArray(raw.nodes)) {
    return null;
  }

  const nodes: FlowNode[] = [];
  const nodeIds = new Set<string>();
  for (const rawNode of raw.nodes) {
    const node = normalizeNode(rawNode, ids, registry);
    if (node) {
      nodes.push(node);
      nodeIds.add(node.id);
    }
  }

  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  const edges: FlowEdge[] = [];
  for (const rawEdge of rawEdges) {
    if (!isRecord(rawEdge)) {
      continue;
    }
    if (typeof rawEdge.from !== 'string' || typeof rawEdge.to !== 'string') {
      continue;
    }
    if (!nodeIds.has(rawEdge.from) || !nodeIds.has(rawEdge.to)) {
      continue;
    }
    edges.push({
      id: normalizeEdgeId(rawEdge.id, ids),
      from: rawEdge.from,
      to: rawEdge.to,
      label: toStringOrEmpty(rawEdge.label),
    });
  }

  return { nodes, edges };
}

/** Normalizes and validates a raw FlowDocument object, returning null if root is invalid. */
export function normalizeDocument(
  raw: unknown,
  ids: IdGenerator,
  registry: NodeTypeRegistry = defaultNodeRegistry,
): FlowDocument | null {
  if (!isRecord(raw)) {
    return null;
  }
  const root = normalizeLayer(raw.root, ids, registry);
  if (!root) {
    return null;
  }
  const rawTitle = toStringOrEmpty(raw.title);
  return {
    title: rawTitle || 'Untitled chart',
    root,
  };
}

/** Migrates a legacy v3 business-function workspace into a nested FlowDocument. */
export function migrateV3Workspace(
  raw: unknown,
  ids: IdGenerator,
  registry: NodeTypeRegistry = defaultNodeRegistry,
): FlowDocument | null {
  if (!isRecord(raw) || raw.version !== 3 || !Array.isArray(raw.businessFunctions)) {
    return null;
  }

  const usedIds = new Set<string>();

  function allocateUniqueId(rawId: unknown): string {
    let candidate =
      rawId !== null && rawId !== undefined && String(rawId).length > 0
        ? String(rawId)
        : ids.nextId();
    while (usedIds.has(candidate)) {
      candidate = ids.nextId();
    }
    usedIds.add(candidate);
    return candidate;
  }

  function asMajorEntry(
    obj: Record<string, unknown>,
    child: Layer | null,
    index: number,
  ): V3MajorEntry {
    const fallbackX = 160 + (index % 4) * 260;
    const fallbackY = 180 + Math.floor(index / 4) * 180;
    return {
      origId: obj.id,
      node: {
        id: allocateUniqueId(obj.id),
        type: 'step',
        label: toStringOrEmpty(obj.name) || 'Untitled',
        x: toFiniteNumber(obj.x, fallbackX),
        y: toFiniteNumber(obj.y, fallbackY),
        who: toStringOrEmpty(obj.owner),
        note: toStringOrEmpty(obj.description),
        child,
        link: null,
      },
    };
  }

  function convertExtras(
    owner: Record<string, unknown>,
    majorEntries: readonly V3MajorEntry[],
  ): Layer {
    const nodes: FlowNode[] = majorEntries.map((entry) => entry.node);
    const idMap = new Map<string, string>();

    for (const entry of majorEntries) {
      if (entry.origId !== undefined && entry.origId !== null) {
        const key = String(entry.origId);
        if (!idMap.has(key)) {
          idMap.set(key, entry.node.id);
        }
      }
    }

    const rawOrgNodes = Array.isArray(owner.orgNodes) ? owner.orgNodes : [];
    for (const rawNode of rawOrgNodes) {
      if (!isRecord(rawNode) || typeof rawNode.id !== 'string') {
        continue;
      }
      const nextId = allocateUniqueId(rawNode.id);
      if (!idMap.has(rawNode.id)) {
        idMap.set(rawNode.id, nextId);
      }
      nodes.push({
        id: nextId,
        type: normalizeNodeType(rawNode.type, registry),
        label: toStringOrEmpty(rawNode.label),
        x: toFiniteNumber(rawNode.x, 0),
        y: toFiniteNumber(rawNode.y, 0),
        who: toStringOrEmpty(rawNode.who),
        note: toStringOrEmpty(rawNode.note),
        child: null,
        link: null,
      });
    }

    const rawOrgEdges = Array.isArray(owner.orgEdges) ? owner.orgEdges : [];
    const edges: FlowEdge[] = [];
    for (const rawEdge of rawOrgEdges) {
      if (!isRecord(rawEdge)) {
        continue;
      }
      if (typeof rawEdge.from !== 'string' || typeof rawEdge.to !== 'string') {
        continue;
      }
      const mappedFrom = idMap.get(rawEdge.from);
      const mappedTo = idMap.get(rawEdge.to);
      if (mappedFrom === undefined || mappedTo === undefined || mappedFrom === mappedTo) {
        continue;
      }
      edges.push({
        id: ids.nextId('e'),
        from: mappedFrom,
        to: mappedTo,
        label: toStringOrEmpty(rawEdge.label),
      });
    }

    return { nodes, edges };
  }

  const funcEntries: V3MajorEntry[] = [];
  for (let fnIndex = 0; fnIndex < raw.businessFunctions.length; fnIndex += 1) {
    const rawFn = raw.businessFunctions[fnIndex];
    if (!isRecord(rawFn)) {
      return null;
    }

    const rawAreas = Array.isArray(rawFn.areas) ? rawFn.areas : [];
    const areaEntries: V3MajorEntry[] = [];
    for (let areaIndex = 0; areaIndex < rawAreas.length; areaIndex += 1) {
      const rawArea = rawAreas[areaIndex];
      if (!isRecord(rawArea)) {
        return null;
      }

      const rawWorkstreams = Array.isArray(rawArea.workstreams) ? rawArea.workstreams : [];
      const workEntries: V3MajorEntry[] = [];
      for (let wsIndex = 0; wsIndex < rawWorkstreams.length; wsIndex += 1) {
        const rawWs = rawWorkstreams[wsIndex];
        if (!isRecord(rawWs)) {
          return null;
        }
        const chart = normalizeDocument(rawWs.chart, ids, registry);
        if (!chart) {
          return null;
        }
        workEntries.push(asMajorEntry(rawWs, chart.root, wsIndex));
      }

      areaEntries.push(asMajorEntry(rawArea, convertExtras(rawArea, workEntries), areaIndex));
    }

    funcEntries.push(asMajorEntry(rawFn, convertExtras(rawFn, areaEntries), fnIndex));
  }

  return {
    title: 'Flow~Charticus',
    root: convertExtras(raw, funcEntries),
  };
}

/** Imports a raw v4 document or falls back to migrating a v3 workspace. */
export function importDocument(
  raw: unknown,
  ids: IdGenerator,
  registry: NodeTypeRegistry = defaultNodeRegistry,
): FlowDocument | null {
  return normalizeDocument(raw, ids, registry) ?? migrateV3Workspace(raw, ids, registry);
}

function buildLayer(
  nodeTuples: readonly SeedNodeTuple[],
  edgeTuples: readonly SeedEdgeTuple[],
  ids: IdGenerator,
): Layer {
  return {
    nodes: nodeTuples.map(([id, type, label, x, y, who, note, child]) => ({
      id,
      type,
      label,
      x,
      y,
      who: who ?? '',
      note: note ?? '',
      child: child ?? null,
      link: null,
    })),
    edges: edgeTuples.map(([from, to, label]) => ({
      id: ids.nextId('e'),
      from,
      to,
      label: label ?? '',
    })),
  };
}

/** Creates the built-in multi-layer lab sample lifecycle example document. */
export function createSeedDocument(ids: IdGenerator): FlowDocument {
  const pack = buildLayer(
    [
      ['b1', 'term', 'Open outer packaging', 120, 160],
      [
        'b2',
        'step',
        'Check temperature indicator',
        380,
        160,
        'Reception technician',
        'Read the logger or colour indicator against the shipping specification.',
      ],
      ['b3', 'dec', 'Within range?', 640, 160],
      ['b4', 'step', 'Compare label to request form', 900, 160, 'Reception technician'],
      [
        'b5',
        'step',
        'Record deviation',
        640,
        340,
        'Reception technician',
        'Photograph the package and note the reading.',
      ],
      ['b6', 'term', 'Packaging accepted', 900, 340],
    ],
    [
      ['b1', 'b2'],
      ['b2', 'b3'],
      ['b3', 'b4', 'Yes'],
      ['b3', 'b5', 'No'],
      ['b5', 'b6', 'Accept with note'],
      ['b4', 'b6'],
    ],
    ids,
  );

  const recv = buildLayer(
    [
      ['a1', 'term', 'Courier delivers sample', 120, 200],
      [
        'a2',
        'step',
        'Check packaging and labels',
        380,
        200,
        'Reception technician',
        'Open the outer packaging and verify condition before anything is logged.',
        pack,
      ],
      ['a3', 'dec', 'Labels match request?', 660, 200],
      ['a4', 'data', 'Enter sample in LIMS', 940, 200, 'LIMS'],
      ['a5', 'step', 'Assign storage location', 940, 380, 'Reception technician'],
      ['a6', 'term', 'Ready for preparation', 660, 380],
      [
        'a7',
        'step',
        'Quarantine and contact submitter',
        660,
        40,
        'Lab manager',
        'Hold the sample until the submitter confirms identity.',
      ],
    ],
    [
      ['a1', 'a2'],
      ['a2', 'a3'],
      ['a3', 'a4', 'Yes'],
      ['a3', 'a7', 'No'],
      ['a4', 'a5'],
      ['a5', 'a6'],
    ],
    ids,
  );

  const prep = buildLayer(
    [
      ['p1', 'term', 'Retrieve from storage', 120, 160],
      ['p2', 'step', 'Equilibrate to room temperature', 380, 160],
      [
        'p3',
        'step',
        'Aliquot and weigh',
        640,
        160,
        'Analyst',
        'Record the balance ID and weights in the worksheet.',
      ],
      ['p4', 'step', 'Add reagents and internal standard', 900, 160, 'Analyst'],
      ['p5', 'step', 'Extract or dilute', 900, 340, 'Analyst'],
      ['p6', 'dec', 'Visual check OK?', 640, 340],
      ['p7', 'term', 'Load onto autosampler', 380, 340],
    ],
    [
      ['p1', 'p2'],
      ['p2', 'p3'],
      ['p3', 'p4'],
      ['p4', 'p5'],
      ['p5', 'p6'],
      ['p6', 'p7', 'Yes'],
      ['p6', 'p5', 'No: redo'],
    ],
    ids,
  );

  const run = buildLayer(
    [
      ['c1', 'term', 'Start of run', 120, 180],
      ['c2', 'step', 'System suitability check', 380, 180, 'Analyst'],
      ['c3', 'dec', 'Suitability passed?', 660, 180],
      ['c4', 'step', 'Run calibration standards', 940, 180, 'Instrument'],
      ['c5', 'step', 'Run QC samples', 940, 360, 'Instrument'],
      ['c6', 'step', 'Run unknown samples', 660, 360, 'Instrument'],
      ['c7', 'step', 'Process data', 380, 360, 'Analyst'],
      ['c8', 'term', 'Results to QC', 120, 360],
      ['c9', 'step', 'Troubleshoot instrument', 660, 20, 'Instrument specialist'],
    ],
    [
      ['c1', 'c2'],
      ['c2', 'c3'],
      ['c3', 'c4', 'Yes'],
      ['c3', 'c9', 'No'],
      ['c9', 'c2', 'Retest'],
      ['c4', 'c5'],
      ['c5', 'c6'],
      ['c6', 'c7'],
      ['c7', 'c8'],
    ],
    ids,
  );

  const root = buildLayer(
    [
      ['n1', 'term', 'Sample arrives', 120, 160],
      [
        'n2',
        'step',
        'Reception and logging',
        380,
        160,
        'Reception team',
        'Sample is checked, logged and stored.',
        recv,
      ],
      [
        'n3',
        'step',
        'Sample preparation',
        640,
        160,
        'Analysts',
        'Weigh, aliquot and extract.',
        prep,
      ],
      [
        'n4',
        'step',
        'Instrument analysis',
        900,
        160,
        'Analysts and instruments',
        'Calibrate, run QC samples, then run unknowns.',
        run,
      ],
      ['n5', 'dec', 'Results pass QC?', 900, 360],
      ['n6', 'step', 'Review and approval', 640, 360, 'Senior analyst'],
      ['n7', 'step', 'Report issued', 380, 360, 'Lab manager'],
      ['n8', 'term', 'Archive sample and data', 120, 360],
    ],
    [
      ['n1', 'n2'],
      ['n2', 'n3'],
      ['n3', 'n4'],
      ['n4', 'n5'],
      ['n5', 'n6', 'Yes'],
      ['n5', 'n4', 'No: repeat'],
      ['n6', 'n7'],
      ['n7', 'n8'],
    ],
    ids,
  );

  return {
    title: 'Example: sample lifecycle',
    root,
  };
}

/** Creates a minimal blank FlowDocument with Start and End terminal nodes. */
export function createBlankDocument(ids: IdGenerator): FlowDocument {
  return {
    title: 'My lab process',
    root: buildLayer(
      [
        [ids.nextId('s'), 'term', 'Start', 120, 160],
        [ids.nextId('e'), 'term', 'End', 480, 160],
      ],
      [],
      ids,
    ),
  };
}

/** Serializes a FlowDocument to JSON, optionally pretty-printed with indent spaces. */
export function serializeDocument(doc: FlowDocument, indent?: number): string {
  return indent === undefined ? JSON.stringify(doc) : JSON.stringify(doc, null, indent);
}
