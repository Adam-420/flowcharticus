import { describe, expect, it } from 'vitest';
import {
  boundaryPoint,
  edgeGeometry,
  findDropSpot,
  fitViewport,
  halfSize,
  hitTestLayer,
  screenToWorld,
  snapToGrid,
  worldToScreen,
  wrapText,
  zoomViewportAt,
  panToShow,
} from '../../src/domain/geometry.js';
import { createDefaultNodeRegistry, defaultNodeRegistry } from '../../src/domain/node-registry.js';
import type { FlowNode, Layer, NodeTypeId, Viewport } from '../../src/domain/types.js';

function makeNode(id: string, type: NodeTypeId = 'step', x = 0, y = 0): FlowNode {
  return {
    id,
    type,
    label: id,
    x,
    y,
    who: '',
    note: '',
    child: null,
    link: null,
  };
}

describe('geometry', () => {
  describe('snapToGrid', () => {
    it('snaps values to nearest grid increment (default 20)', () => {
      expect(snapToGrid(0)).toBe(0);
      expect(snapToGrid(-1)).toBe(0); // avoids -0
      expect(snapToGrid(9)).toBe(0);
      expect(snapToGrid(10)).toBe(20);
      expect(snapToGrid(29)).toBe(20);
      expect(snapToGrid(31)).toBe(40);
      expect(snapToGrid(-11)).toBe(-20);
      expect(snapToGrid(27, 10)).toBe(30);
    });
  });

  describe('halfSize and boundaryPoint', () => {
    it('computes halfSize from node registry', () => {
      expect(halfSize(makeNode('a', 'term'), defaultNodeRegistry)).toEqual({ x: 86, y: 27 });
      expect(halfSize(makeNode('b', 'step'), defaultNodeRegistry)).toEqual({ x: 86, y: 33 });
      expect(halfSize(makeNode('c', 'dec'), defaultNodeRegistry)).toEqual({ x: 104, y: 54 });
      expect(halfSize(makeNode('d', 'data'), defaultNodeRegistry)).toEqual({ x: 88, y: 33 });
    });

    it('delegates boundaryPoint to registry and respects custom registries', () => {
      const registry = createDefaultNodeRegistry();
      const dec = makeNode('d', 'dec', 100, 100);
      expect(boundaryPoint(dec, 300, 100, registry)).toEqual({ x: 204, y: 100 });
      expect(boundaryPoint(dec, 100, 100, registry)).toEqual({ x: 100, y: 100 });
    });
  });

  describe('edgeGeometry', () => {
    /** An automatic connection is the quadratic curve through this one point, written as a cubic. */
    const expectBend = (geom: ReturnType<typeof edgeGeometry>, point: { x: number; y: number }) => {
      for (const [anchor, control] of [
        [geom.start, geom.control1],
        [geom.end, geom.control2],
      ] as const) {
        expect(anchor.x + (control.x - anchor.x) * 1.5).toBeCloseTo(point.x);
        expect(anchor.y + (control.y - anchor.y) * 1.5).toBeCloseTo(point.y);
      }
    };

    it('computes straight quadratic curve when hasReversePair is false', () => {
      const from = makeNode('a', 'step', 0, 0); // half: 86, 33
      const to = makeNode('b', 'step', 300, 0); // half: 86, 33
      const geom = edgeGeometry(from, to, false, defaultNodeRegistry);

      expectBend(geom, { x: 150, y: 0 });
      expect(geom.start).toEqual({ x: 86, y: 0 });
      expect(geom.end).toEqual({ x: 214, y: 0 });
      expect(geom.labelPos).toEqual({ x: 150, y: 0 });
    });

    it('applies 34px perpendicular control offset and quadratic midpoint when hasReversePair is true', () => {
      const from = makeNode('a', 'step', 0, 0);
      const to = makeNode('b', 'step', 300, 0);
      const geom = edgeGeometry(from, to, true, defaultNodeRegistry);

      // dx=300, dy=0, len=300, off=34 -> cx = 150 - 0 = 150, cy = 0 + (300/300)*34 = 34
      expectBend(geom, { x: 150, y: 34 });
      expect(geom.start.x).toBeCloseTo(86, 6);
      expect(geom.start.y).toBeCloseTo(86 * (34 / 150), 6);
      expect(geom.end.x).toBeCloseTo(214, 6);
      expect(geom.end.y).toBeCloseTo(86 * (34 / 150), 6);

      const expectedLabelX =
        (geom.start.x + 3 * geom.control1.x + 3 * geom.control2.x + geom.end.x) / 8;
      const expectedLabelY =
        (geom.start.y + 3 * geom.control1.y + 3 * geom.control2.y + geom.end.y) / 8;
      expect(geom.labelPos.x).toBeCloseTo(expectedLabelX, 6);
      expect(geom.labelPos.y).toBeCloseTo(expectedLabelY, 6);
    });

    it('handles coincident nodes safely without NaN', () => {
      const from = makeNode('a', 'step', 100, 100);
      const to = makeNode('b', 'step', 100, 100);
      const geom = edgeGeometry(from, to, true, defaultNodeRegistry);
      expect(Number.isNaN(geom.control1.x)).toBe(false);
      expect(Number.isNaN(geom.control1.y)).toBe(false);
    });
  });

  describe('wrapText', () => {
    it('returns empty array for empty or whitespace-only text', () => {
      expect(wrapText('', 15, 3)).toEqual([]);
      expect(wrapText('   \t\n  ', 15, 3)).toEqual([]);
    });

    it('wraps words within maxChars across multiple lines', () => {
      expect(wrapText('Check temperature indicator', 15, 3)).toEqual([
        'Check',
        'temperature',
        'indicator',
      ]);
    });

    it('truncates single overlong words to maxChars with ellipsis', () => {
      expect(wrapText('Supercalifragilistic', 10, 3)).toEqual(['Supercali…']);
    });

    it('truncates excess lines and appends ellipsis while stripping trailing punctuation', () => {
      expect(wrapText('Alpha beta gamma, delta epsilon', 11, 2)).toEqual(['Alpha beta', 'gamma…']);
    });

    it('returns empty array if maxLines is 0 or negative', () => {
      expect(wrapText('Hello world', 10, 0)).toEqual([]);
    });
  });

  describe('hitTestLayer', () => {
    it('returns topmost matching node in reverse draw order and respects skipNodeId', () => {
      const bottom = makeNode('bottom', 'step', 100, 100);
      const top = makeNode('top', 'step', 120, 110);
      const layer: Layer = { nodes: [bottom, top], edges: [] };

      expect(hitTestLayer(layer, 110, 105, undefined, defaultNodeRegistry)?.id).toBe('top');
      expect(hitTestLayer(layer, 110, 105, 'top', defaultNodeRegistry)?.id).toBe('bottom');
      expect(hitTestLayer(layer, 500, 500, undefined, defaultNodeRegistry)).toBeNull();
    });

    it('respects diamond shape for decision nodes', () => {
      const dec = makeNode('d1', 'dec', 100, 100); // half: 104, 54
      const layer: Layer = { nodes: [dec], edges: [] };
      expect(hitTestLayer(layer, 100, 100, undefined, defaultNodeRegistry)?.id).toBe('d1');
      expect(hitTestLayer(layer, 190, 140, undefined, defaultNodeRegistry)).toBeNull();
    });
  });

  describe('findDropSpot', () => {
    it('returns (240, 200) for an empty layer', () => {
      expect(findDropSpot({ nodes: [], edges: [] })).toEqual({ x: 240, y: 200 });
    });

    it('returns snapped (minX, maxY + 140) for non-empty layer', () => {
      const layer: Layer = {
        nodes: [makeNode('a', 'step', 127, 160), makeNode('b', 'step', 380, 245)],
        edges: [],
      };
      expect(findDropSpot(layer)).toEqual({ x: 120, y: 380 });
    });
  });

  describe('fitViewport', () => {
    it('centers empty layer or narrow viewport with scale 1', () => {
      const empty: Layer = { nodes: [], edges: [] };
      expect(fitViewport(empty, { width: 800, height: 600 }, defaultNodeRegistry)).toEqual({
        x: 400,
        y: 300,
        k: 1,
      });

      const nonEmpty: Layer = { nodes: [makeNode('a', 'step', 100, 100)], edges: [] };
      expect(fitViewport(nonEmpty, { width: 5, height: 400 }, defaultNodeRegistry)).toEqual({
        x: 2.5,
        y: 200,
        k: 1,
      });
      expect(fitViewport(empty, { width: 0, height: 0 }, defaultNodeRegistry)).toEqual({
        x: 300,
        y: 200,
        k: 1,
      });
    });

    it('computes exact v4.11 fit transform with 14/34 padding and clamped scale [0.3, 1.25]', () => {
      const layer: Layer = {
        nodes: [makeNode('a', 'step', 120, 160), makeNode('b', 'step', 480, 160)],
        edges: [],
      };
      // x0 = 120 - 86 - 14 = 20, x1 = 480 + 86 + 14 = 580 -> w = 560
      // y0 = 160 - 33 - 14 = 113, y1 = 160 + 33 + 34 = 227 -> h = 114
      const view = fitViewport(layer, { width: 1000, height: 700 }, defaultNodeRegistry);
      // (1000 - 60)/560 = 1.678..., (700 - 130)/114 = 5 -> clamped to 1.25
      expect(view.k).toBe(1.25);
      expect(view.x).toBeCloseTo((1000 - 560 * 1.25) / 2 - 20 * 1.25, 6);
      expect(view.y).toBeCloseTo((700 - 130 - 114 * 1.25) / 2 - 113 * 1.25 + 16, 6);

      const wideLayer: Layer = {
        nodes: [makeNode('a', 'step', 0, 0), makeNode('b', 'step', 10000, 0)],
        edges: [],
      };
      expect(fitViewport(wideLayer, { width: 800, height: 600 }, defaultNodeRegistry).k).toBe(0.3);
    });
  });

  describe('screenToWorld, worldToScreen, zoomViewportAt', () => {
    it('converts between screen and world coordinates inversely', () => {
      const view: Viewport = { x: 120, y: 80, k: 1.5 };
      const world = screenToWorld(430, 250, 10, 20, view);
      // px = 420, py = 230 -> world = ((420 - 120)/1.5, (230 - 80)/1.5) = (200, 100)
      expect(world).toEqual({ x: 200, y: 100 });

      const screen = worldToScreen(world.x, world.y, view);
      expect(screen).toEqual({ x: 420, y: 230 });
    });

    it('zooms around pointer while preserving the world point under the cursor and clamping k to [0.25, 2.5]', () => {
      const view: Viewport = { x: 100, y: 50, k: 1 };
      const pointerX = 300;
      const pointerY = 250;
      const worldBefore = screenToWorld(pointerX, pointerY, 0, 0, view);

      const zoomedIn = zoomViewportAt(view, pointerX, pointerY, 1.5);
      expect(zoomedIn.k).toBe(1.5);
      const worldAfter = screenToWorld(pointerX, pointerY, 0, 0, zoomedIn);
      expect(worldAfter.x).toBeCloseTo(worldBefore.x, 6);
      expect(worldAfter.y).toBeCloseTo(worldBefore.y, 6);

      expect(zoomViewportAt(view, pointerX, pointerY, 10).k).toBe(2.5);
      expect(zoomViewportAt(view, pointerX, pointerY, 0.1).k).toBe(0.25);
    });
  });
});

describe('panToShow', () => {
  const view = { x: 0, y: 0, k: 1 };
  const size = { width: 100, height: 40 };
  const canvas = { width: 800, height: 600 };

  it('keeps the view when the node already shows', () => {
    expect(panToShow(view, { x: 400, y: 300 }, size, canvas)).toBe(view);
  });

  it('pans just far enough from either edge', () => {
    expect(panToShow(view, { x: 0, y: 600 }, size, canvas)).toEqual({ x: 66, y: -36, k: 1 });
  });
});

describe('edge shaping', () => {
  const from = makeNode('a', 'step', 0, 0);
  const to = makeNode('b', 'step', 400, 0);

  it('leaves and arrives on the chosen sides, setting off square to them', () => {
    const geom = edgeGeometry(from, to, false, defaultNodeRegistry, {
      fromSide: 'bottom',
      toSide: 'top',
    });
    expect(geom.start.x).toBeCloseTo(0);
    expect(geom.start.y).toBeCloseTo(33);
    expect(geom.end.y).toBeCloseTo(-33);
    expect(geom.control1.x).toBeCloseTo(0);
    expect(geom.control1.y).toBeGreaterThan(geom.start.y);
    expect(geom.control2.y).toBeLessThan(geom.end.y);
  });

  it('keeps a hand-shaped curve with its steps', () => {
    const curve = { from: { x: 0, y: 150 }, to: { x: 0, y: -150 } };
    const geom = edgeGeometry(from, to, false, defaultNodeRegistry, { curve });
    expect(geom.control1).toEqual({ x: 0, y: 150 });
    expect(geom.control2).toEqual({ x: 400, y: -150 });
    expect(geom.start.y).toBeCloseTo(33);
  });
});
