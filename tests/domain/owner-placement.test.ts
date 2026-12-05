import { describe, expect, it } from 'vitest';
import { edgeGeometry, ownerOffset, stackOffsets } from '../../src/domain/geometry.js';
import { defaultNodeRegistry } from '../../src/domain/node-registry.js';
import type { FlowNode, Layer } from '../../src/domain/types.js';

describe('connections around sub-flows and owners', () => {
  const step = (id: string, y: number, child: Layer | null = null): FlowNode => ({
    id,
    type: 'step',
    label: id,
    x: 0,
    y,
    who: 'Owner',
    note: '',
    child,
    link: null,
  });
  const link = (from: string, to: string) => ({ id: from + to, from, to, label: '' });
  const top = step('top', 0, { nodes: [], edges: [] });
  const under = step('under', 300);

  it('ends an arrow outside the outlines stacked behind a step', () => {
    expect(edgeGeometry(under, top, false, defaultNodeRegistry).end.y).toBeCloseTo(38, 1);
    expect(
      edgeGeometry(under, { ...top, child: null }, false, defaultNodeRegistry).end.y,
    ).toBeCloseTo(33, 1);
  });

  it('draws one outline for each layer underneath, up to seven', () => {
    const nested = (levels: number): FlowNode =>
      step(
        'n',
        0,
        levels === 0 ? null : { nodes: levels === 1 ? [] : [nested(levels - 1)], edges: [] },
      );
    expect(stackOffsets(nested(0))).toEqual([]);
    expect(stackOffsets(nested(1))).toEqual([5]);
    expect(stackOffsets(nested(2))).toEqual([10, 5]);
    expect(stackOffsets(nested(3))).toEqual([15, 10, 5]);
    expect(stackOffsets(nested(4))).toEqual([20, 15, 10, 5]);
    const deepest = stackOffsets(nested(9));
    expect(deepest).toHaveLength(7);
    expect(deepest[0]).toBe(20);
    deepest.forEach((offset, index) => expect(offset).toBeCloseTo((20 * (7 - index)) / 7));
    // The deepest branch counts, wherever it comes among the steps
    const mixed = step('m', 0, { nodes: [nested(0), nested(2), nested(1)], edges: [] });
    expect(stackOffsets(mixed)).toHaveLength(3);
  });

  it('moves the owner above only when a connection runs through the space below', () => {
    const layer = { nodes: [top, under], edges: [link('under', 'top')] };
    expect(ownerOffset(top, layer, 40, defaultNodeRegistry)).toBeLessThan(0);
    expect(ownerOffset(under, layer, 40, defaultNodeRegistry)).toBeGreaterThan(0);
    // With connections both above and below there is nowhere better, so it stays below
    const nodes = [step('over', -300), top, under];
    const both = { nodes, edges: [link('under', 'top'), link('over', 'top')] };
    expect(ownerOffset(top, both, 40, defaultNodeRegistry)).toBeGreaterThan(0);
  });
});
