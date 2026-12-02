import type { FlowNode, NodeTypeId, Point, Size } from './types.js';

/** Encapsulates all shape-specific geometry, rendering, and edge labeling for a node type. */
export interface NodeTypeSpec {
  readonly id: NodeTypeId;
  readonly label: string;
  readonly defaultLabel: string;
  readonly toolbarLabel: string;
  readonly size: Size;
  readonly maxCharsPerLine: number;
  readonly toolbarIconSvg: string;
  renderShapeSvg(size: Size): string;
  boundaryPoint(node: FlowNode, targetX: number, targetY: number): Point;
  hitTest(node: FlowNode, x: number, y: number): boolean;
  infoBadgePos(size: Size): Point;
  linkBadgePos(size: Size): Point;
  subflowBadgePos(size: Size): Point;
  defaultOutgoingEdgeLabel(existingOutgoingCount: number): string;
}

type NormMetric = (normX: number, normY: number) => number;

const TERM_SIZE: Size = { width: 172, height: 54 };
const STEP_SIZE: Size = { width: 172, height: 66 };
const DEC_SIZE: Size = { width: 208, height: 108 };
const DATA_SIZE: Size = { width: 176, height: 66 };
const DATA_SLANT_PX = 16;

const lInfinityNorm: NormMetric = (normX, normY) => Math.max(normX, normY);
const l1Norm: NormMetric = (normX, normY) => normX + normY;

function boundaryByNorm(
  node: FlowNode,
  size: Size,
  targetX: number,
  targetY: number,
  norm: NormMetric,
): Point {
  const dx = targetX - node.x;
  const dy = targetY - node.y;
  if (dx === 0 && dy === 0) {
    return { x: node.x, y: node.y };
  }
  const scale = 1 / norm(Math.abs(dx) / (size.width / 2), Math.abs(dy) / (size.height / 2));
  return { x: node.x + dx * scale, y: node.y + dy * scale };
}

function hitTestByNorm(
  node: FlowNode,
  size: Size,
  x: number,
  y: number,
  norm: NormMetric,
): boolean {
  return (
    norm(Math.abs(x - node.x) / (size.width / 2), Math.abs(y - node.y) / (size.height / 2)) <= 1
  );
}

function defaultSubflowBadgePos(size: Size): Point {
  return { x: size.width / 2 - 26, y: -size.height / 2 };
}

function emptyEdgeLabel(): string {
  return '';
}

const TERM_SPEC: NodeTypeSpec = {
  id: 'term',
  label: 'Start / end',
  defaultLabel: 'Start',
  toolbarLabel: 'Start / end',
  size: TERM_SIZE,
  maxCharsPerLine: 21,
  toolbarIconSvg: '<rect x="1" y="2" width="24" height="12" rx="6"/>',
  renderShapeSvg: (size: Size): string => {
    const x = -size.width / 2;
    const y = -size.height / 2;
    return `<rect x="${x}" y="${y}" width="${size.width}" height="${size.height}" rx="${size.height / 2}"/>`;
  },
  boundaryPoint: (node, targetX, targetY) =>
    boundaryByNorm(node, TERM_SIZE, targetX, targetY, lInfinityNorm),
  hitTest: (node, x, y) => hitTestByNorm(node, TERM_SIZE, x, y, lInfinityNorm),
  infoBadgePos: (size) => ({ x: -size.width / 2 + 24, y: -size.height / 2 }),
  linkBadgePos: (size) => ({ x: -size.width / 2 + 24, y: size.height / 2 }),
  subflowBadgePos: defaultSubflowBadgePos,
  defaultOutgoingEdgeLabel: emptyEdgeLabel,
};

const STEP_SPEC: NodeTypeSpec = {
  id: 'step',
  label: 'Step',
  defaultLabel: 'New step',
  toolbarLabel: 'Step',
  size: STEP_SIZE,
  maxCharsPerLine: 21,
  toolbarIconSvg: '<rect x="1" y="2" width="24" height="12" rx="2.5"/>',
  renderShapeSvg: (size: Size): string => {
    const x = -size.width / 2;
    const y = -size.height / 2;
    return `<rect x="${x}" y="${y}" width="${size.width}" height="${size.height}" rx="8"/>`;
  },
  boundaryPoint: (node, targetX, targetY) =>
    boundaryByNorm(node, STEP_SIZE, targetX, targetY, lInfinityNorm),
  hitTest: (node, x, y) => hitTestByNorm(node, STEP_SIZE, x, y, lInfinityNorm),
  infoBadgePos: (size) => ({ x: -size.width / 2 + 4, y: -size.height / 2 + 4 }),
  linkBadgePos: (size) => ({ x: -size.width / 2 + 4, y: size.height / 2 - 4 }),
  subflowBadgePos: defaultSubflowBadgePos,
  defaultOutgoingEdgeLabel: emptyEdgeLabel,
};

const DEC_SPEC: NodeTypeSpec = {
  id: 'dec',
  label: 'Decision',
  defaultLabel: 'Decision?',
  toolbarLabel: 'Decision',
  size: DEC_SIZE,
  maxCharsPerLine: 15,
  toolbarIconSvg: '<path d="M13 1L25 8L13 15L1 8Z"/>',
  renderShapeSvg: (size: Size): string => {
    const halfW = size.width / 2;
    const halfH = size.height / 2;
    return `<polygon points="0,${-halfH} ${halfW},0 0,${halfH} ${-halfW},0"/>`;
  },
  boundaryPoint: (node, targetX, targetY) =>
    boundaryByNorm(node, DEC_SIZE, targetX, targetY, l1Norm),
  hitTest: (node, x, y) => hitTestByNorm(node, DEC_SIZE, x, y, l1Norm),
  infoBadgePos: (size) => ({ x: -size.width * 0.25, y: -size.height * 0.25 }),
  linkBadgePos: (size) => ({ x: -size.width * 0.25, y: size.height * 0.25 }),
  subflowBadgePos: (size) => ({ x: size.width * 0.25, y: -size.height * 0.25 }),
  defaultOutgoingEdgeLabel: (existingOutgoingCount: number): string => {
    if (existingOutgoingCount === 0) return 'Yes';
    if (existingOutgoingCount === 1) return 'No';
    return '';
  },
};

const DATA_SPEC: NodeTypeSpec = {
  id: 'data',
  label: 'Record / data',
  defaultLabel: 'Record',
  toolbarLabel: 'Record',
  size: DATA_SIZE,
  maxCharsPerLine: 18,
  toolbarIconSvg: '<path d="M6 2H25L20 14H1Z"/>',
  renderShapeSvg: (size: Size): string => {
    const left = -size.width / 2;
    const right = size.width / 2;
    const top = -size.height / 2;
    const bottom = size.height / 2;
    return `<polygon points="${left + DATA_SLANT_PX},${top} ${right},${top} ${right - DATA_SLANT_PX},${bottom} ${left},${bottom}"/>`;
  },
  boundaryPoint: (node, targetX, targetY) =>
    boundaryByNorm(node, DATA_SIZE, targetX, targetY, lInfinityNorm),
  hitTest: (node, x, y) => hitTestByNorm(node, DATA_SIZE, x, y, lInfinityNorm),
  infoBadgePos: (size) => ({ x: -size.width / 2 + 20, y: -size.height / 2 + 2 }),
  linkBadgePos: (size) => ({ x: -size.width / 2 + 14, y: size.height / 2 - 2 }),
  subflowBadgePos: defaultSubflowBadgePos,
  defaultOutgoingEdgeLabel: emptyEdgeLabel,
};

/** Open registry mapping NodeTypeId values to their NodeTypeSpec strategy objects. */
export class NodeTypeRegistry {
  private readonly specs = new Map<string, NodeTypeSpec>();

  register(spec: NodeTypeSpec): void {
    this.specs.set(spec.id, spec);
  }

  get(id: NodeTypeId): NodeTypeSpec {
    const spec = this.specs.get(id) ?? this.specs.get('step');
    if (!spec) {
      throw new Error(`No NodeTypeSpec registered for "${id}" and no "step" fallback available.`);
    }
    return spec;
  }

  has(id: NodeTypeId): boolean {
    return this.specs.has(id);
  }

  list(): readonly NodeTypeSpec[] {
    return Array.from(this.specs.values());
  }
}

/** Creates a fresh registry pre-populated with the four built-in flowchart shapes. */
export function createDefaultNodeRegistry(): NodeTypeRegistry {
  const registry = new NodeTypeRegistry();
  registry.register(TERM_SPEC);
  registry.register(STEP_SPEC);
  registry.register(DEC_SPEC);
  registry.register(DATA_SPEC);
  return registry;
}

/** The kind of step created when the user has not chosen one. */
export const DEFAULT_NODE_TYPE = 'step';

/** Shared default registry containing term, step, dec, and data node specs. */
export const defaultNodeRegistry: NodeTypeRegistry = createDefaultNodeRegistry();
