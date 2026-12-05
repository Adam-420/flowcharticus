export type BuiltInNodeType = 'term' | 'step' | 'dec' | 'data';

/** Open string type so custom node types can be registered without modifying core types. */
export type NodeTypeId = BuiltInNodeType | (string & {});

/** Path of node IDs from the root layer to a nested layer. Empty array = root layer. */
export type LayerPath = readonly string[];

export type NoteStyle = 'info' | 'process';

export interface ProcessNotes {
  readonly inputs: string;
  readonly outputs: string;
  readonly resources: string;
  readonly controls: string;
}

export interface FlowNode {
  readonly id: string;
  readonly type: NodeTypeId;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly who: string;
  readonly note: string;
  /** Absent means information only, which keeps older charts unchanged. */
  readonly noteStyle?: 'process';
  readonly process?: ProcessNotes;
  readonly child: Layer | null;
  readonly link: LayerPath | null;
}

export const NODE_SIDES = ['top', 'right', 'bottom', 'left'] as const;

export type NodeSide = (typeof NODE_SIDES)[number];

/** A hand-shaped curve: where each of its two control points sits, relative to a step's centre. */
export interface EdgeCurve {
  readonly from: Point;
  readonly to: Point;
}

/** How a connection is drawn. Anything absent is worked out automatically. */
export interface EdgeShape {
  readonly fromSide?: NodeSide;
  readonly toSide?: NodeSide;
  readonly curve?: EdgeCurve;
}

export interface FlowEdge extends EdgeShape {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
}

export const LAYOUT_STYLES = ['top-down', 'left-right', 'radial'] as const;

export type LayoutStyle = (typeof LAYOUT_STYLES)[number];

/** The user's adjustments to a layout. Spacing is in pixels added to the standard amount. */
export interface LayoutOptions {
  /** Between neighbours in a tier. Kept to multiples of 40 so mirrored steps stay on the grid. */
  readonly across: number;
  /** Between one tier and the next. */
  readonly along: number;
  /** Between one ring and the next, in the radial style. */
  readonly ring: number;
  /** How many balanced positions the radial style is turned clockwise. */
  readonly turn: number;
  /** Mirrors the order of the branches. */
  readonly flip: boolean;
}

export interface LayoutSettings extends LayoutOptions {
  readonly style: LayoutStyle;
}

export interface Layer {
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  /** The Sym settings last used on this layer. Absent if Sym has not been used on it. */
  readonly layout?: LayoutSettings;
}

export interface FlowDocument {
  readonly title: string;
  readonly root: Layer;
}

export type Selection =
  | { readonly kind: 'node'; readonly id: string }
  | { readonly kind: 'edge'; readonly id: string }
  | null;

export type AppMode = 'edit' | 'present';

export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Rect {
  readonly width: number;
  readonly height: number;
}

export interface EdgeGeometry {
  readonly start: Point;
  readonly end: Point;
  readonly control1: Point;
  readonly control2: Point;
  readonly labelPos: Point;
}

export interface DeepCount {
  readonly steps: number;
  readonly layers: number;
}

export interface LayerContext {
  readonly layer: Layer;
  readonly parents: readonly FlowNode[];
}

export interface LayerEntry {
  readonly path: LayerPath;
  readonly title: string;
  readonly depth: number;
  readonly nodeCount: number;
  readonly hasChildren: boolean;
}

export interface IdGenerator {
  nextId(prefix?: string): string;
}
