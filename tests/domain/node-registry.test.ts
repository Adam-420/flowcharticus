import { describe, expect, it } from 'vitest';
import {
  NodeTypeRegistry,
  createDefaultNodeRegistry,
  defaultNodeRegistry,
  type NodeTypeSpec,
} from '../../src/domain/node-registry.js';
import type { FlowNode, NodeTypeId, Point, Size } from '../../src/domain/types.js';

function makeNode(type: NodeTypeId, x = 200, y = 100): FlowNode {
  return {
    id: `node-${type}`,
    type,
    label: 'Label',
    x,
    y,
    who: '',
    note: '',
    child: null,
    link: null,
  };
}

describe('NodeTypeRegistry', () => {
  it('contains all four built-in specs in defaultNodeRegistry', () => {
    expect(defaultNodeRegistry.has('term')).toBe(true);
    expect(defaultNodeRegistry.has('step')).toBe(true);
    expect(defaultNodeRegistry.has('dec')).toBe(true);
    expect(defaultNodeRegistry.has('data')).toBe(true);
    expect(defaultNodeRegistry.has('custom-missing')).toBe(false);

    const ids = defaultNodeRegistry.list().map((spec) => spec.id);
    expect(ids).toEqual(['term', 'step', 'dec', 'data']);
  });

  it('falls back to step spec when getting an unknown node type', () => {
    const registry = createDefaultNodeRegistry();
    const fallback = registry.get('non-existent');
    expect(fallback.id).toBe('step');
  });

  it('throws when registry has neither the requested id nor step fallback', () => {
    const emptyRegistry = new NodeTypeRegistry();
    expect(() => emptyRegistry.get('missing')).toThrow();
  });

  it('defines exact metadata and sizes for all four built-in node types', () => {
    const term = defaultNodeRegistry.get('term');
    expect(term.label).toBe('Start / end');
    expect(term.defaultLabel).toBe('Start');
    expect(term.toolbarLabel).toBe('Start / end');
    expect(term.size).toEqual({ width: 172, height: 54 });
    expect(term.maxCharsPerLine).toBe(21);
    expect(term.toolbarIconSvg).toBe('<rect x="1" y="2" width="24" height="12" rx="6"/>');

    const step = defaultNodeRegistry.get('step');
    expect(step.label).toBe('Step');
    expect(step.defaultLabel).toBe('New step');
    expect(step.toolbarLabel).toBe('Step');
    expect(step.size).toEqual({ width: 172, height: 66 });
    expect(step.maxCharsPerLine).toBe(21);
    expect(step.toolbarIconSvg).toBe('<rect x="1" y="2" width="24" height="12" rx="2.5"/>');

    const dec = defaultNodeRegistry.get('dec');
    expect(dec.label).toBe('Decision');
    expect(dec.defaultLabel).toBe('Decision?');
    expect(dec.toolbarLabel).toBe('Decision');
    expect(dec.size).toEqual({ width: 208, height: 108 });
    expect(dec.maxCharsPerLine).toBe(15);
    expect(dec.toolbarIconSvg).toBe('<path d="M13 1L25 8L13 15L1 8Z"/>');

    const data = defaultNodeRegistry.get('data');
    expect(data.label).toBe('Record / data');
    expect(data.defaultLabel).toBe('Record');
    expect(data.toolbarLabel).toBe('Record');
    expect(data.size).toEqual({ width: 176, height: 66 });
    expect(data.maxCharsPerLine).toBe(18);
    expect(data.toolbarIconSvg).toBe('<path d="M6 2H25L20 14H1Z"/>');
  });

  it('renders centered SVG shapes for all four built-in node types', () => {
    const term = defaultNodeRegistry.get('term');
    expect(term.renderShapeSvg(term.size)).toBe(
      '<rect x="-86" y="-27" width="172" height="54" rx="27"/>',
    );

    const step = defaultNodeRegistry.get('step');
    expect(step.renderShapeSvg(step.size)).toBe(
      '<rect x="-86" y="-33" width="172" height="66" rx="8"/>',
    );

    const dec = defaultNodeRegistry.get('dec');
    expect(dec.renderShapeSvg(dec.size)).toBe('<polygon points="0,-54 104,0 0,54 -104,0"/>');

    const data = defaultNodeRegistry.get('data');
    expect(data.renderShapeSvg(data.size)).toBe('<polygon points="-72,-33 88,-33 72,33 -88,33"/>');
  });

  describe('boundaryPoint', () => {
    it('returns node center when target coincides with center', () => {
      for (const type of ['term', 'step', 'dec', 'data'] as const) {
        const node = makeNode(type, 150, 220);
        const pt = defaultNodeRegistry.get(type).boundaryPoint(node, 150, 220);
        expect(pt).toEqual({ x: 150, y: 220 });
      }
    });

    it('computes L-infinity box boundary intersections for term, step, and data', () => {
      const step = makeNode('step', 100, 100); // half: 86, 33
      const spec = defaultNodeRegistry.get('step');
      expect(spec.boundaryPoint(step, 300, 100)).toEqual({ x: 186, y: 100 });
      expect(spec.boundaryPoint(step, 100, 300)).toEqual({ x: 100, y: 133 });
      // Diagonal where dx/86 === dy/33 -> hits corner
      expect(spec.boundaryPoint(step, 100 + 86 * 2, 100 + 33 * 2)).toEqual({ x: 186, y: 133 });

      const term = makeNode('term', 0, 0); // half: 86, 27
      expect(defaultNodeRegistry.get('term').boundaryPoint(term, -200, 0)).toEqual({
        x: -86,
        y: 0,
      });

      const data = makeNode('data', 0, 0); // half: 88, 33
      expect(defaultNodeRegistry.get('data').boundaryPoint(data, 0, -200)).toEqual({
        x: 0,
        y: -33,
      });
    });

    it('computes L1 diamond boundary intersections for dec', () => {
      const dec = makeNode('dec', 100, 100); // half: 104, 54
      const spec = defaultNodeRegistry.get('dec');
      expect(spec.boundaryPoint(dec, 300, 100)).toEqual({ x: 204, y: 100 });
      expect(spec.boundaryPoint(dec, 100, 300)).toEqual({ x: 100, y: 154 });
      // Target along box corner direction (104, 54): L1 gives t = 0.5 -> (52, 27) offset
      expect(spec.boundaryPoint(dec, 204, 154)).toEqual({ x: 152, y: 127 });
    });
  });

  describe('hitTest', () => {
    it('hit-tests box shapes using axis-aligned bounds', () => {
      const step = makeNode('step', 100, 100); // half: 86, 33
      const spec = defaultNodeRegistry.get('step');
      expect(spec.hitTest(step, 100, 100)).toBe(true);
      expect(spec.hitTest(step, 186, 133)).toBe(true);
      expect(spec.hitTest(step, 187, 100)).toBe(false);
      expect(spec.hitTest(step, 100, 134)).toBe(false);

      const term = makeNode('term', 0, 0); // half: 86, 27
      expect(defaultNodeRegistry.get('term').hitTest(term, -86, 27)).toBe(true);
      expect(defaultNodeRegistry.get('term').hitTest(term, 0, -28)).toBe(false);

      const data = makeNode('data', 0, 0); // half: 88, 33
      expect(defaultNodeRegistry.get('data').hitTest(data, 88, -33)).toBe(true);
      expect(defaultNodeRegistry.get('data').hitTest(data, 89, 0)).toBe(false);
    });

    it('hit-tests dec using L1 diamond norm (rejects bounding-box corners)', () => {
      const dec = makeNode('dec', 100, 100); // half: 104, 54
      const spec = defaultNodeRegistry.get('dec');
      expect(spec.hitTest(dec, 100, 100)).toBe(true);
      expect(spec.hitTest(dec, 204, 100)).toBe(true);
      expect(spec.hitTest(dec, 152, 127)).toBe(true);
      // Inside bounding box (100+90, 100+40), but 90/104 + 40/54 > 1
      expect(spec.hitTest(dec, 190, 140)).toBe(false);
    });
  });

  describe('badge positions', () => {
    it('returns exact info, link, and subflow badge positions per shape', () => {
      const term = defaultNodeRegistry.get('term');
      expect(term.infoBadgePos(term.size)).toEqual({ x: -62, y: -27 });
      expect(term.linkBadgePos(term.size)).toEqual({ x: -62, y: 27 });
      expect(term.subflowBadgePos(term.size)).toEqual({ x: 60, y: -27 });

      const step = defaultNodeRegistry.get('step');
      expect(step.infoBadgePos(step.size)).toEqual({ x: -82, y: -29 });
      expect(step.linkBadgePos(step.size)).toEqual({ x: -82, y: 29 });
      expect(step.subflowBadgePos(step.size)).toEqual({ x: 60, y: -33 });

      const dec = defaultNodeRegistry.get('dec');
      expect(dec.infoBadgePos(dec.size)).toEqual({ x: -52, y: -27 });
      expect(dec.linkBadgePos(dec.size)).toEqual({ x: -52, y: 27 });
      expect(dec.subflowBadgePos(dec.size)).toEqual({ x: 52, y: -27 });

      const data = defaultNodeRegistry.get('data');
      expect(data.infoBadgePos(data.size)).toEqual({ x: -68, y: -31 });
      expect(data.linkBadgePos(data.size)).toEqual({ x: -74, y: 31 });
      expect(data.subflowBadgePos(data.size)).toEqual({ x: 62, y: -33 });
    });
  });

  describe('defaultOutgoingEdgeLabel', () => {
    it('returns Yes, No, then empty string for dec, and empty string for other shapes', () => {
      const dec = defaultNodeRegistry.get('dec');
      expect(dec.defaultOutgoingEdgeLabel(0)).toBe('Yes');
      expect(dec.defaultOutgoingEdgeLabel(1)).toBe('No');
      expect(dec.defaultOutgoingEdgeLabel(2)).toBe('');
      expect(dec.defaultOutgoingEdgeLabel(5)).toBe('');

      for (const type of ['term', 'step', 'data'] as const) {
        const spec = defaultNodeRegistry.get(type);
        expect(spec.defaultOutgoingEdgeLabel(0)).toBe('');
        expect(spec.defaultOutgoingEdgeLabel(1)).toBe('');
      }
    });
  });

  it('supports registering a custom node type without modifying core types', () => {
    const registry = createDefaultNodeRegistry();
    const customSpec: NodeTypeSpec = {
      id: 'callout',
      label: 'Callout',
      defaultLabel: 'Note',
      toolbarLabel: 'Callout',
      size: { width: 120, height: 40 },
      maxCharsPerLine: 14,
      toolbarIconSvg: '<circle cx="13" cy="8" r="6"/>',
      renderShapeSvg: (size: Size) =>
        `<rect x="${-size.width / 2}" y="${-size.height / 2}" width="${size.width}" height="${size.height}" rx="2"/>`,
      boundaryPoint: (node: FlowNode, targetX: number, targetY: number): Point => {
        const dx = targetX - node.x;
        const dy = targetY - node.y;
        if (dx === 0 && dy === 0) return { x: node.x, y: node.y };
        const scale = 1 / Math.max(Math.abs(dx) / 60, Math.abs(dy) / 20);
        return { x: node.x + dx * scale, y: node.y + dy * scale };
      },
      hitTest: (node: FlowNode, x: number, y: number) =>
        Math.abs(x - node.x) <= 60 && Math.abs(y - node.y) <= 20,
      infoBadgePos: (size: Size) => ({ x: -size.width / 2, y: -size.height / 2 }),
      linkBadgePos: (size: Size) => ({ x: -size.width / 2, y: size.height / 2 }),
      subflowBadgePos: (size: Size) => ({ x: size.width / 2, y: -size.height / 2 }),
      defaultOutgoingEdgeLabel: (count: number) => (count === 0 ? 'Detail' : ''),
    };

    registry.register(customSpec);

    expect(registry.has('callout')).toBe(true);
    expect(registry.get('callout')).toBe(customSpec);
    expect(registry.list().map((s) => s.id)).toContain('callout');
    expect(registry.get('callout').defaultOutgoingEdgeLabel(0)).toBe('Detail');
  });
});
