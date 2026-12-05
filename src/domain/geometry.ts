import type { NodeTypeRegistry } from './node-registry.js';
import type {
  EdgeGeometry,
  EdgeShape,
  FlowNode,
  Layer,
  NodeSide,
  NodeTypeId,
  Point,
  Rect,
  Size,
  Viewport,
} from './types.js';
import { subflowDepth } from './tree.js';

/** Deeper sub-flows than this draw no further outlines. */
const STACK_MAX = 7;
/** The usual gap between outlines. */
const STACK_GAP_PX = 5;
/** The farthest a stack sticks out. Stacks too deep for the usual gap share this evenly. */
const STACK_DEPTH_PX = 20;
const CLEAR_GAP_PX = 20;
const CLEAR_STEP_PX = 40;
const CLEAR_RINGS = 15;
const PAIR_CURVE_OFFSET = 34;
const SIDE_REACH_MIN = 40;
const SIDE_REACH_MAX = 160;
const SIDE_NORMALS: Readonly<Record<NodeSide, Point>> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};
const FIT_MIN_SCALE = 0.3;
const FIT_MAX_SCALE = 1.25;
const ZOOM_MIN_SCALE = 0.25;
const ZOOM_MAX_SCALE = 2.5;

/** Snaps a coordinate value to the nearest grid increment (avoiding negative zero). */
export function snapToGrid(value: number, gridSize = 20): number {
  const snapped = Math.round(value / gridSize) * gridSize;
  return snapped === 0 ? 0 : snapped;
}

/**
 * How far each outline behind a step is shifted right and down, farthest first. There is one for
 * each layer of sub-flow under the step, always evenly spaced.
 */
export function stackOffsets(node: FlowNode): number[] {
  const count = Math.min(STACK_MAX, subflowDepth(node));
  const gap = Math.min(STACK_GAP_PX, STACK_DEPTH_PX / count);
  return Array.from({ length: count }, (_, index) => gap * (count - index));
}

/** Returns the half-width and half-height of a node using the provided registry. */
export function halfSize(node: FlowNode, registry: NodeTypeRegistry): Point {
  const { width, height } = registry.get(node.type).size;
  return { x: width / 2, y: height / 2 };
}

/** Computes the intersection point on a node's boundary facing (targetX, targetY). */
export function boundaryPoint(
  node: FlowNode,
  targetX: number,
  targetY: number,
  registry: NodeTypeRegistry,
): Point {
  return registry.get(node.type).boundaryPoint(node, targetX, targetY);
}

/** Where a connection meets what is drawn for a step, including any outlines stacked behind it. */
function outlinePoint(node: FlowNode, target: Point, registry: NodeTypeRegistry): Point {
  const edge = boundaryPoint(node, target.x, target.y, registry);
  if (node.child === null) return edge;

  const spec = registry.get(node.type);
  const along = (t: number): Point => ({
    x: edge.x + (target.x - edge.x) * t,
    y: edge.y + (target.y - edge.y) * t,
  });
  const offsets = stackOffsets(node);
  const covered = (point: Point): boolean =>
    offsets.some((offset) =>
      spec.hitTest({ ...node, x: node.x + offset, y: node.y + offset }, point.x, point.y),
    );
  // Halves the stretch between the step's own edge and the target until the way out is found
  let inside = 0;
  let outside = 1;
  for (let i = 0; i < 20; i += 1) {
    const middle = (inside + outside) / 2;
    if (covered(along(middle))) inside = middle;
    else outside = middle;
  }
  return along(inside);
}

/** The middle of one side of what is drawn for a step. */
export function sidePoint(node: FlowNode, side: NodeSide, registry: NodeTypeRegistry): Point {
  const normal = SIDE_NORMALS[side];
  const far = { x: node.x + normal.x * 1000, y: node.y + normal.y * 1000 };
  return outlinePoint(node, far, registry);
}

/** The point a fraction t of the way along a connection. */
export function edgePoint(geometry: EdgeGeometry, t: number): Point {
  const { start, control1, control2, end } = geometry;
  const u = 1 - t;
  const [a, b, c, d] = [u ** 3, 3 * u ** 2 * t, 3 * u * t ** 2, t ** 3];
  return {
    x: a * start.x + b * control1.x + c * control2.x + d * end.x,
    y: a * start.y + b * control1.y + c * control2.y + d * end.y,
  };
}

/** The SVG path of a connection. */
export function edgePath({ start, control1, control2, end }: EdgeGeometry): string {
  return `M${start.x} ${start.y}C${control1.x} ${control1.y} ${control2.x} ${control2.y} ${end.x} ${end.y}`;
}

/**
 * Computes the cubic Bezier endpoints, control points and midpoint label position for an edge.
 * A hand-shaped curve wins; otherwise a chosen side makes the line set off square to it.
 */
export function edgeGeometry(
  from: FlowNode,
  to: FlowNode,
  hasReversePair: boolean,
  registry: NodeTypeRegistry,
  shape: EdgeShape = {},
): EdgeGeometry {
  const { fromSide, toSide, curve } = shape;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const offset = hasReversePair ? PAIR_CURVE_OFFSET : 0;
  const middle: Point = {
    x: (from.x + to.x) / 2 - (dy / length) * offset,
    y: (from.y + to.y) / 2 + (dx / length) * offset,
  };
  const reach = Math.min(SIDE_REACH_MAX, Math.max(SIDE_REACH_MIN, length / 2));
  const outFrom = (point: Point, side: NodeSide): Point => ({
    x: point.x + SIDE_NORMALS[side].x * reach,
    y: point.y + SIDE_NORMALS[side].y * reach,
  });
  const anchor = (node: FlowNode, side: NodeSide | undefined, aim: Point): Point =>
    side ? sidePoint(node, side, registry) : outlinePoint(node, aim, registry);

  const held1 = curve && { x: from.x + curve.from.x, y: from.y + curve.from.y };
  const held2 = curve && { x: to.x + curve.to.x, y: to.y + curve.to.y };
  const start = anchor(from, fromSide, held1 ?? middle);
  const end = anchor(to, toSide, held2 ?? middle);

  // An end with no side chosen leans towards the middle, as an automatic connection does
  const lean = (point: Point): Point => ({
    x: point.x + ((middle.x - point.x) * 2) / 3,
    y: point.y + ((middle.y - point.y) * 2) / 3,
  });
  const control1 = held1 ?? (fromSide ? outFrom(start, fromSide) : lean(start));
  const control2 = held2 ?? (toSide ? outFrom(end, toSide) : lean(end));

  const geometry = { start, end, control1, control2, labelPos: start };
  return { ...geometry, labelPos: edgePoint(geometry, 0.5) };
}

/** Word-wraps text to maxChars per line and truncates overflow lines with an ellipsis. */
export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  if (maxLines <= 0) {
    return [];
  }
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let currentLine = '';

  for (const rawWord of words) {
    const word = rawWord.length > maxChars ? `${rawWord.slice(0, maxChars - 1)}…` : rawWord;
    const candidate = currentLine ? `${currentLine} ${word}` : word;
    if (candidate.length <= maxChars) {
      currentLine = candidate;
    } else {
      if (currentLine) {
        lines.push(currentLine);
      }
      currentLine = word;
    }
  }
  if (currentLine) {
    lines.push(currentLine);
  }

  if (lines.length > maxLines) {
    lines.length = maxLines;
    const lastLine = lines[maxLines - 1];
    if (lastLine !== undefined) {
      const trimmed = lastLine
        .slice(0, Math.max(1, lastLine.length - 1))
        .replace(/[\s.,;:…]+$/, '');
      lines[maxLines - 1] = `${trimmed}…`;
    }
  }
  return lines;
}

/** Finds the topmost node in draw order hit at (x, y), optionally skipping one node ID. */
export function hitTestLayer(
  layer: Layer,
  x: number,
  y: number,
  skipNodeId: string | undefined,
  registry: NodeTypeRegistry,
): FlowNode | null {
  for (let index = layer.nodes.length - 1; index >= 0; index -= 1) {
    const node = layer.nodes[index];
    if (!node || node.id === skipNodeId) {
      continue;
    }
    if (registry.get(node.type).hitTest(node, x, y)) {
      return node;
    }
  }
  return null;
}

/** Computes the default placement coordinates for a node nested into a layer. */
export function findDropSpot(layer: Layer): Point {
  if (layer.nodes.length === 0) {
    return { x: 240, y: 200 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of layer.nodes) {
    minX = Math.min(minX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  return {
    x: snapToGrid(minX),
    y: snapToGrid(maxY + 140),
  };
}

/** The grid point nearest to centre where a step of this type would not cover another step. */
export function findClearSpot(
  layer: Layer,
  centre: Point,
  nodeType: NodeTypeId,
  registry: NodeTypeRegistry,
): Point {
  const { size } = registry.get(nodeType);
  const base = { x: snapToGrid(centre.x), y: snapToGrid(centre.y) };
  const isClear = (point: Point): boolean =>
    layer.nodes.every((node) => {
      const other = registry.get(node.type).size;
      return (
        Math.abs(node.x - point.x) >= (size.width + other.width) / 2 + CLEAR_GAP_PX ||
        Math.abs(node.y - point.y) >= (size.height + other.height) / 2 + CLEAR_GAP_PX
      );
    });

  // Searches outwards in square rings. Beyond the last one, overlapping is accepted.
  for (let ring = 0; ring <= CLEAR_RINGS; ring += 1) {
    const candidates: Point[] = [];
    for (let i = -ring; i <= ring; i += 1) {
      for (let j = -ring; j <= ring; j += 1) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        candidates.push({ x: base.x + i * CLEAR_STEP_PX, y: base.y + j * CLEAR_STEP_PX });
      }
    }
    const distance = (point: Point): number => Math.hypot(point.x - base.x, point.y - base.y);
    const spot = candidates.sort((a, b) => distance(a) - distance(b)).find(isClear);
    if (spot) return spot;
  }
  return base;
}

/** Computes a centered viewport transform fitting all nodes in a layer within viewportRect. */
export function fitViewport(
  layer: Layer,
  viewportRect: Rect,
  registry: NodeTypeRegistry,
): Viewport {
  if (layer.nodes.length === 0 || viewportRect.width < 10) {
    return {
      x: (viewportRect.width || 600) / 2,
      y: (viewportRect.height || 400) / 2,
      k: 1,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const node of layer.nodes) {
    const half = halfSize(node, registry);
    minX = Math.min(minX, node.x - half.x - 14);
    maxX = Math.max(maxX, node.x + half.x + 14);
    minY = Math.min(minY, node.y - half.y - 14);
    maxY = Math.max(maxY, node.y + half.y + 34);
  }

  const boundsWidth = maxX - minX;
  const boundsHeight = maxY - minY;
  const rawScale = Math.min(
    (viewportRect.width - 60) / boundsWidth,
    (viewportRect.height - 130) / boundsHeight,
  );
  const scale = Math.min(FIT_MAX_SCALE, Math.max(FIT_MIN_SCALE, rawScale));

  return {
    x: (viewportRect.width - boundsWidth * scale) / 2 - minX * scale,
    y: (viewportRect.height - 130 - boundsHeight * scale) / 2 - minY * scale + 16,
    k: scale,
  };
}

/** Converts client pointer coordinates to world coordinates given the SVG rect origin and viewport. */
export function screenToWorld(
  clientX: number,
  clientY: number,
  rectLeft: number,
  rectTop: number,
  view: Viewport,
): Point {
  return {
    x: (clientX - rectLeft - view.x) / view.k,
    y: (clientY - rectTop - view.y) / view.k,
  };
}

/** Converts world coordinates to viewport-local screen coordinates. */
export function worldToScreen(worldX: number, worldY: number, view: Viewport): Point {
  return {
    x: view.x + worldX * view.k,
    y: view.y + worldY * view.k,
  };
}

/** Returns a new viewport zoomed by factor around (pointerX, pointerY), preserving world point under cursor. */
export function zoomViewportAt(
  view: Viewport,
  pointerX: number,
  pointerY: number,
  factor: number,
): Viewport {
  const nextScale = Math.min(ZOOM_MAX_SCALE, Math.max(ZOOM_MIN_SCALE, view.k * factor));
  const ratio = nextScale / view.k;
  return {
    x: pointerX - (pointerX - view.x) * ratio,
    y: pointerY - (pointerY - view.y) * ratio,
    k: nextScale,
  };
}

/**
 * Where to write a step's owner, relative to its centre. It goes below, unless a connection runs
 * through that space and the space above is free of them.
 */
export function ownerOffset(
  node: FlowNode,
  layer: Layer,
  textWidth: number,
  registry: NodeTypeRegistry,
): number {
  const half = halfSize(node, registry).y;
  const outlines = stackOffsets(node)[0];
  const below = half + (outlines === undefined ? 15 : 14 + outlines);
  const above = -half - 18;

  const points: Point[] = [];
  for (const edge of layer.edges) {
    if (edge.from !== node.id && edge.to !== node.id) continue;
    const from = layer.nodes.find((other) => other.id === edge.from);
    const to = layer.nodes.find((other) => other.id === edge.to);
    if (!from || !to) continue;
    const paired = layer.edges.some((other) => other.from === edge.to && other.to === edge.from);
    const geometry = edgeGeometry(from, to, paired, registry, edge);
    for (let i = 0; i <= 100; i += 1) {
      points.push(edgePoint(geometry, i / 100));
    }
  }
  const crossed = (offset: number): boolean =>
    points.some(
      (point) =>
        Math.abs(point.x - node.x) <= textWidth / 2 + 4 && Math.abs(point.y - node.y - offset) <= 8,
    );
  return crossed(below) && !crossed(above) ? above : below;
}

/**
 * Pans just far enough for a node cut off by the edge of the canvas to show, keeping a small
 * margin. Returns the same view if nothing needs to move.
 */
export function panToShow(view: Viewport, centre: Point, size: Size, canvas: Rect): Viewport {
  const shift = (middle: number, half: number, length: number): number => {
    const overFar = middle + half + 16 - length;
    const overNear = 16 - (middle - half);
    if (overNear > 0) return overNear;
    return overFar > 0 ? -overFar : 0;
  };
  const dx = shift(view.x + centre.x * view.k, (size.width / 2) * view.k, canvas.width);
  const dy = shift(view.y + centre.y * view.k, (size.height / 2) * view.k, canvas.height);
  return dx === 0 && dy === 0 ? view : { ...view, x: view.x + dx, y: view.y + dy };
}
