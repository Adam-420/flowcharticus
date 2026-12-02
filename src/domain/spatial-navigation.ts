import { findNode } from './tree.js';
import type { FlowNode, Layer, LayerPath, Point, Selection } from './types.js';

export type Direction = 'up' | 'down' | 'left' | 'right';

const UNIT: Readonly<Record<Direction, Point>> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** How much being off to one side counts against a step, compared with being further away. */
const SIDEWAYS_PENALTY = 2;

const byReadingOrder = (a: FlowNode, b: FlowNode): number => a.y - b.y || a.x - b.x;

/** The step to start on: where the flow begins, or failing that the top-left one. */
export function startNode(layer: Layer): FlowNode | undefined {
  const targets = new Set(layer.edges.map((edge) => edge.to));
  const sources = layer.nodes.filter((node) => !targets.has(node.id));
  return [...(sources.length > 0 ? sources : layer.nodes)].sort(byReadingOrder)[0];
}

/**
 * The closest step lying in the given direction on screen, whether or not it is connected.
 * Steps within 45 degrees of that direction win; others are used only if there are none.
 */
export function nodeInDirection(
  layer: Layer,
  fromId: string,
  direction: Direction,
): FlowNode | undefined {
  const from = layer.nodes.find((node) => node.id === fromId);
  if (!from) return undefined;

  const unit = UNIT[direction];
  let best: FlowNode | undefined;
  let bestScore = Infinity;
  let bestInCone = false;
  for (const node of layer.nodes) {
    const dx = node.x - from.x;
    const dy = node.y - from.y;
    const ahead = dx * unit.x + dy * unit.y;
    if (node.id === fromId || ahead <= 0) continue;
    const sideways = Math.abs(dx * unit.y - dy * unit.x);
    const score = ahead + sideways * SIDEWAYS_PENALTY;
    const inCone = sideways <= ahead;
    if ((inCone && !bestInCone) || (inCone === bestInCone && score < bestScore)) {
      best = node;
      bestScore = score;
      bestInCone = inCone;
    }
  }
  return best;
}

/**
 * Present mode always has an active step for the keyboard to start from. Returns the step to
 * make active, or undefined to leave the selection alone. After going up, that is the step
 * whose sub-flow was just left.
 */
export function nextActiveStep(
  layer: Layer,
  previousPath: LayerPath,
  path: LayerPath,
  selection: Selection,
): FlowNode | undefined {
  const wentUp = previousPath.length > path.length && path.every((id, i) => previousPath[i] === id);
  const cameFrom = wentUp ? findNode(layer, previousPath[path.length]!) : undefined;
  const selected = selection?.kind === 'node' ? findNode(layer, selection.id) : undefined;
  return cameFrom ?? (selected ? undefined : startNode(layer));
}
