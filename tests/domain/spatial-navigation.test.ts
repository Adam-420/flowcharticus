import { describe, expect, it } from 'vitest';
import { nodeInDirection, startNode } from '../../src/domain/spatial-navigation.js';
import type { FlowNode, Layer } from '../../src/domain/types.js';

const node = (id: string, x: number, y: number): FlowNode => ({
  id,
  type: 'step',
  label: id,
  x,
  y,
  who: '',
  note: '',
  link: null,
  child: null,
});

const layer: Layer = {
  nodes: [
    node('hub', 0, 0),
    node('above', 0, -200),
    node('right', 300, 20),
    node('farRight', 600, 0),
    node('diagonal', 200, 250),
  ],
  edges: [
    { id: 'e1', from: 'hub', to: 'above', label: '' },
    { id: 'e2', from: 'hub', to: 'right', label: '' },
    { id: 'e3', from: 'right', to: 'farRight', label: '' },
    { id: 'e4', from: 'hub', to: 'diagonal', label: '' },
  ],
};

describe('spatial navigation', () => {
  it('moves to the closest step in each direction', () => {
    expect(nodeInDirection(layer, 'hub', 'up')?.id).toBe('above');
    expect(nodeInDirection(layer, 'hub', 'right')?.id).toBe('right');
    expect(nodeInDirection(layer, 'right', 'right')?.id).toBe('farRight');
    expect(nodeInDirection(layer, 'right', 'left')?.id).toBe('hub');
    expect(nodeInDirection(layer, 'hub', 'down')?.id).toBe('diagonal');
  });

  it('stays put when nothing lies that way, or the step is unknown', () => {
    expect(nodeInDirection(layer, 'hub', 'left')).toBeUndefined();
    expect(nodeInDirection(layer, 'missing', 'up')).toBeUndefined();
  });

  it('starts where the flow begins, falling back to the top-left step', () => {
    expect(startNode(layer)?.id).toBe('hub');
    expect(startNode({ nodes: layer.nodes, edges: [] })?.id).toBe('above');
    expect(startNode({ nodes: [], edges: [] })).toBeUndefined();
  });
});
