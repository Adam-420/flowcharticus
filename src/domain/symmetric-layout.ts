import { snapToGrid } from './geometry.js';
import { defaultNodeRegistry, type NodeTypeRegistry } from './node-registry.js';
import { startNode } from './spatial-navigation.js';
import {
  LAYOUT_STYLES,
  type FlowNode,
  type Layer,
  type LayoutOptions,
  type LayoutSettings,
  type LayoutStyle,
  type Point,
} from './types.js';

export { LAYOUT_STYLES, type LayoutOptions, type LayoutSettings, type LayoutStyle };

export const DEFAULT_LAYOUT: LayoutSettings = {
  style: 'top-down',
  across: 0,
  along: 0,
  ring: 0,
  turn: 0,
  flip: false,
};

/** Reads settings from stored data, returning null if they name no known style. */
export function parseLayoutSettings(raw: unknown): LayoutSettings | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const style = LAYOUT_STYLES.find((name) => name === record.style);
  if (!style) return null;
  const amount = (value: unknown): number => (Number.isFinite(value) ? (value as number) : 0);
  return {
    style,
    across: amount(record.across),
    along: amount(record.along),
    ring: amount(record.ring),
    turn: amount(record.turn),
    flip: record.flip === true,
  };
}

type Positions = Map<string, Point>;

interface Spacing {
  /** Distance between neighbours in the same tier. The same for all, so branches mirror. */
  readonly slot: number;
  /** Distance from one tier to the next. */
  readonly tier: number;
}

/** A place in a tier: a step, or a point that a connection skipping tiers passes through. */
interface Slot {
  cross: number;
  readonly above: Slot[];
  readonly below: Slot[];
}

const SIBLING_GAP = 40;
const TIER_GAP_DOWN = 60;
const TIER_GAP_ACROSS = 80;
const COMPONENT_GAP = 80;
const SWEEPS = 12;
const RING_MIN = 220;
const RING_STEP = 20;
const RING_ATTEMPTS = 200;

const roundUp = (value: number, unit: number): number => Math.ceil(value / unit) * unit;

/** Rounds to the grid the same way on both sides of zero, so mirrored steps stay mirrored. */
const snapMirrored = (value: number): number => {
  // Trigonometry leaves tiny errors that would otherwise round two mirrored halves apart
  const size = Math.round(Math.abs(value) * 1e6) / 1e6;
  return Math.sign(value) * snapToGrid(size) || 0;
};

/** The steps joined directly to a step, those it leads to first. */
function neighbours(layer: Layer, id: string): string[] {
  const joined = [
    ...layer.edges.filter((edge) => edge.from === id).map((edge) => edge.to),
    ...layer.edges.filter((edge) => edge.to === id).map((edge) => edge.from),
  ];
  return [...new Set(joined)].filter((other) => other !== id);
}

/**
 * How many balanced positions a ring of this many branches can be turned through: each step is
 * 180 degrees divided by the branches, except that a lone branch points four ways.
 */
const positionsFor = (branches: number): number =>
  branches === 0 ? 1 : branches === 1 ? 4 : branches * 2;

/** The step the layout is built around: a Start / end with nothing leading in, if there is one. */
function rootOf(layer: Layer): FlowNode {
  const targets = new Set(layer.edges.map((edge) => edge.to));
  const terms = layer.nodes.filter((node) => node.type === 'term');
  const sources = terms.filter((node) => !targets.has(node.id));
  return (sources.length > 0 ? startNode({ nodes: sources, edges: [] }) : startNode(layer))!;
}

/** The number of balanced positions the radial layout of this layer can be turned through. */
export function turnPositions(layer: Layer): number {
  if (layer.nodes.length === 0) return 1;
  return positionsFor(neighbours(layer, rootOf(layer).id).length);
}

/** Splits a layer into groups of steps joined by connections, the root's group first. */
function components(layer: Layer, rootId: string): Layer[] {
  const seen = new Set<string>();
  const groups: Layer[] = [];
  const ids = [rootId, ...layer.nodes.map((node) => node.id)];

  for (const first of ids) {
    if (seen.has(first)) continue;
    const members = new Set([first]);
    for (const id of members) {
      seen.add(id);
      for (const edge of layer.edges) {
        if (edge.from === id) members.add(edge.to);
        if (edge.to === id) members.add(edge.from);
      }
    }
    groups.push({
      nodes: layer.nodes.filter((node) => members.has(node.id)),
      edges: layer.edges.filter((edge) => members.has(edge.from)),
    });
  }
  return groups;
}

/**
 * Orders the steps so that every connection but those closing a loop points forwards, and
 * returns those forward connections.
 */
function forwardFlow(group: Layer, rootId: string) {
  const order: string[] = [];
  const edges: { from: string; to: string }[] = [];
  const open = new Set<string>();
  const done = new Set<string>();

  const visit = (id: string): void => {
    open.add(id);
    const outgoing = group.edges.filter((edge) => edge.from === id);
    // Reversed here and again below, so the first branch ends up first
    for (const edge of outgoing.reverse()) {
      if (open.has(edge.to)) continue;
      edges.push(edge);
      if (!done.has(edge.to)) visit(edge.to);
    }
    open.delete(id);
    done.add(id);
    order.push(id);
  };

  const targets = new Set(group.edges.map((edge) => edge.to));
  const others = group.nodes.filter((node) => !targets.has(node.id));
  for (const id of [rootId, ...others.map((n) => n.id), ...group.nodes.map((n) => n.id)]) {
    if (!done.has(id) && group.nodes.some((node) => node.id === id)) visit(id);
  }
  return { order: order.reverse(), edges: edges.reverse() };
}

/**
 * Places a tier's slots as close to where they want to be as their order and spacing allow.
 * Crowded neighbours are centred together, so neither side is favoured.
 */
function spread(tier: readonly Slot[], wanted: readonly number[], gap: number): void {
  const blocks: { sum: number; count: number }[] = [];
  wanted.forEach((value, index) => {
    let block = { sum: value - index * gap, count: 1 };
    let previous = blocks[blocks.length - 1];
    while (previous && previous.sum / previous.count >= block.sum / block.count) {
      block = { sum: previous.sum + block.sum, count: previous.count + block.count };
      blocks.pop();
      previous = blocks[blocks.length - 1];
    }
    blocks.push(block);
  });

  let index = 0;
  for (const block of blocks) {
    for (let i = 0; i < block.count; i += 1) {
      tier[index]!.cross = block.sum / block.count + index * gap;
      index += 1;
    }
  }
}

const mean = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0) / values.length;

/** Arranges one group in tiers. Positions are (across, along) with the first tier at along 0. */
function tiered(group: Layer, rootId: string, spacing: Spacing): Positions {
  const { order, edges } = forwardFlow(group, rootId);
  const rank = new Map<string, number>(order.map((id) => [id, 0]));
  for (const id of order) {
    for (const edge of edges.filter((item) => item.from === id)) {
      rank.set(edge.to, Math.max(rank.get(edge.to)!, rank.get(id)! + 1));
    }
  }

  const tiers: Slot[][] = [];
  const slots = new Map<string, Slot>();
  const addSlot = (level: number): Slot => {
    const slot: Slot = { cross: 0, above: [], below: [] };
    (tiers[level] ??= []).push(slot);
    return slot;
  };
  const join = (upper: Slot, lower: Slot): void => {
    upper.below.push(lower);
    lower.above.push(upper);
  };

  // Added by following the flow, which keeps each branch together
  const place = (id: string): Slot => {
    const existing = slots.get(id);
    if (existing) return existing;
    const slot = addSlot(rank.get(id)!);
    slots.set(id, slot);
    for (const edge of edges.filter((item) => item.from === id)) {
      let last = slot;
      for (let level = rank.get(id)! + 1; level < rank.get(edge.to)!; level += 1) {
        const passing = addSlot(level);
        join(last, passing);
        last = passing;
      }
      join(last, place(edge.to));
    }
    return slot;
  };
  order.forEach(place);

  for (const tier of tiers) {
    tier.forEach((slot, index) => {
      slot.cross = (index - (tier.length - 1) / 2) * spacing.slot;
    });
  }

  const align = (tier: Slot[], side: 'above' | 'below'): void => {
    const wanted = new Map(
      tier.map((slot) => [
        slot,
        slot[side].length > 0 ? mean(slot[side].map((other) => other.cross)) : slot.cross,
      ]),
    );
    tier.sort((a, b) => wanted.get(a)! - wanted.get(b)!);
    spread(
      tier,
      tier.map((slot) => wanted.get(slot)!),
      spacing.slot,
    );
  };
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    tiers.slice(1).forEach((tier) => align(tier, 'above'));
    tiers
      .slice(0, -1)
      .reverse()
      .forEach((tier) => align(tier, 'below'));
  }

  return new Map(
    [...slots].map(([id, slot]) => [id, { x: slot.cross, y: rank.get(id)! * spacing.tier }]),
  );
}

/** Arranges one group in rings around its root, the root's own branches evenly spaced. */
function radial(
  group: Layer,
  rootId: string,
  options: LayoutOptions,
  registry: NodeTypeRegistry,
): Positions {
  const children = new Map<string, string[]>();
  const depth = new Map([[rootId, 0]]);
  const queue = [rootId];
  for (const id of queue) {
    for (const other of neighbours(group, id)) {
      if (depth.has(other)) continue;
      depth.set(other, depth.get(id)! + 1);
      children.set(id, [...(children.get(id) ?? []), other]);
      queue.push(other);
    }
  }

  const weight = (id: string): number =>
    (children.get(id) ?? []).reduce((total, child) => total + weight(child), 0) || 1;

  const angles = new Map<string, number>();
  // A branch fans out over no more than a half circle, so it keeps heading outwards
  const aim = (id: string, angle: number, share: number): void => {
    angles.set(id, angle);
    const fan = Math.min(share, Math.PI);
    let start = angle - fan / 2;
    for (const child of children.get(id) ?? []) {
      const slice = (fan * weight(child)) / weight(id);
      aim(child, start + slice / 2, slice);
      start += slice;
    }
  };
  const first = children.get(rootId) ?? [];
  const turned = (options.turn * 2 * Math.PI) / positionsFor(first.length);
  // A single branch heads downwards. Otherwise the first one heads left.
  const heading = (first.length === 1 ? Math.PI / 2 : Math.PI) + turned;
  const share = (2 * Math.PI) / first.length;
  first.forEach((child, index) => aim(child, heading + index * share, share));

  const at = (ring: number): Positions =>
    new Map(
      group.nodes.map((node) => {
        const angle = angles.get(node.id) ?? 0;
        const radius = depth.get(node.id)! * ring;
        return [node.id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius }];
      }),
    );

  const overlaps = (positions: Positions): boolean =>
    group.nodes.some((a, index) =>
      group.nodes.slice(index + 1).some((b) => {
        const first = registry.get(a.type).size;
        const second = registry.get(b.type).size;
        const p = positions.get(a.id)!;
        const q = positions.get(b.id)!;
        return (
          Math.abs(p.x - q.x) < (first.width + second.width) / 2 + RING_STEP &&
          Math.abs(p.y - q.y) < (first.height + second.height) / 2 + RING_STEP
        );
      }),
    );

  let ring = RING_MIN;
  for (let i = 0; i < RING_ATTEMPTS && overlaps(at(ring)); i += 1) {
    ring += RING_STEP;
  }
  return at(ring + options.ring);
}

/**
 * New positions arranging a layer symmetrically around its start step, which stays where it is.
 * The same chart always gives the same result, wherever its other steps have been dragged.
 */
export function symmetricLayout(
  layer: Layer,
  style: LayoutStyle,
  registry: NodeTypeRegistry = defaultNodeRegistry,
  options: LayoutOptions = DEFAULT_LAYOUT,
): Positions {
  const result: Positions = new Map();
  if (layer.nodes.length === 0) return result;

  const root = rootOf(layer);
  const sizes = layer.nodes.map((node) => registry.get(node.type).size);
  const width = Math.max(...sizes.map((size) => size.width));
  const height = Math.max(...sizes.map((size) => size.height));
  const sideways = style === 'left-right';
  const gaps = sideways
    ? { slot: height + SIBLING_GAP, tier: width + TIER_GAP_ACROSS }
    : { slot: width + SIBLING_GAP, tier: height + TIER_GAP_DOWN };
  const spacing: Spacing = {
    slot: roundUp(gaps.slot, 40) + options.across,
    tier: roundUp(gaps.tier, 20) + options.along,
  };

  let rootAt: Point | undefined;
  let edgeOfLast: number | undefined;

  for (const group of components(layer, root.id)) {
    const groupRoot = group.nodes.some((node) => node.id === root.id) ? root : rootOf(group);
    const local =
      style === 'radial'
        ? radial(group, groupRoot.id, options, registry)
        : tiered(group, groupRoot.id, spacing);
    const origin = local.get(groupRoot.id)!;

    // Measured from the group's root, in screen directions
    const placed = group.nodes.map((node) => {
      const point = local.get(node.id)!;
      const across = snapMirrored(point.x - origin.x) * (options.flip ? -1 : 1) || 0;
      const along = snapMirrored(point.y - origin.y);
      return { node, x: sideways ? along : across, y: sideways ? across : along };
    });

    // Unconnected groups sit beside one another, across the direction of flow
    const axis = sideways ? 'y' : 'x';
    const half = (node: FlowNode): number => {
      const size = registry.get(node.type).size;
      return (sideways ? size.height : size.width) / 2;
    };
    const low = Math.min(...placed.map((item) => item[axis] - half(item.node)));
    const high = Math.max(...placed.map((item) => item[axis] + half(item.node)));

    rootAt ??= { x: snapToGrid(root.x), y: snapToGrid(root.y) };
    const shift = edgeOfLast === undefined ? 0 : roundUp(edgeOfLast + COMPONENT_GAP - low, 20);
    edgeOfLast = high + shift;

    for (const item of placed) {
      result.set(item.node.id, {
        x: rootAt.x + item.x + (sideways ? 0 : shift),
        y: rootAt.y + item.y + (sideways ? shift : 0),
      });
    }
  }
  return result;
}
