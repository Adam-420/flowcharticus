import { describe, expect, it } from 'vitest';
import { SequenceIdGenerator } from '../../src/adapters/browser/browser-ports.js';
import {
  createSeedDocument,
  normalizeDocument,
  serializeDocument,
} from '../../src/domain/codec.js';
import { executeCommand, type DocumentCommand } from '../../src/domain/commands.js';
import { defaultNodeRegistry } from '../../src/domain/node-registry.js';
import {
  DEFAULT_LAYOUT,
  symmetricLayout,
  turnPositions,
  type LayoutOptions,
  type LayoutStyle,
} from '../../src/domain/symmetric-layout.js';
import type { FlowNode, Layer, NodeTypeId } from '../../src/domain/types.js';

const STYLES: readonly LayoutStyle[] = ['top-down', 'left-right', 'radial'];

function layer(ids: string, links: string, types: Record<string, NodeTypeId> = {}): Layer {
  return {
    nodes: ids.split(' ').map((id, index): FlowNode => ({
      id,
      type: types[id] ?? 'step',
      label: id,
      x: 100 + index * 7,
      y: 100 + index * 13,
      who: '',
      note: '',
      child: null,
      link: null,
    })),
    edges: links
      .split(' ')
      .filter(Boolean)
      .map((link) => ({ id: link, from: link[0]!, to: link[1]!, label: '' })),
  };
}

function expectNoOverlap(source: Layer, style: LayoutStyle): void {
  const spots = symmetricLayout(source, style, defaultNodeRegistry);
  source.nodes.forEach((a, index) => {
    for (const b of source.nodes.slice(index + 1)) {
      const first = defaultNodeRegistry.get(a.type).size;
      const second = defaultNodeRegistry.get(b.type).size;
      const apart =
        Math.abs(spots.get(a.id)!.x - spots.get(b.id)!.x) >= (first.width + second.width) / 2 ||
        Math.abs(spots.get(a.id)!.y - spots.get(b.id)!.y) >= (first.height + second.height) / 2;
      expect(apart, `${style}: ${a.id} covers ${b.id}`).toBe(true);
    }
  });
}

describe('symmetricLayout', () => {
  // s -> d, which splits into a and b, which rejoin at e
  const diamond = layer('s d a b e', 'sd da db ae be', { s: 'term', d: 'dec', e: 'term' });

  it('mirrors branches either side of the start going top down', () => {
    const spots = symmetricLayout(diamond, 'top-down', defaultNodeRegistry);
    const { x, y } = spots.get('s')!;
    expect(spots.get('d')!.x).toBe(x);
    expect(spots.get('e')!.x).toBe(x);
    expect(x - spots.get('a')!.x).toBe(spots.get('b')!.x - x);
    expect(spots.get('a')!.x).toBeLessThan(x);
    expect(spots.get('a')!.y).toBe(spots.get('b')!.y);
    expect(spots.get('d')!.y).toBeGreaterThan(y);
  });

  it('turns the same shape sideways going left to right', () => {
    const spots = symmetricLayout(diamond, 'left-right', defaultNodeRegistry);
    const { x, y } = spots.get('s')!;
    expect(spots.get('e')!.y).toBe(y);
    expect(y - spots.get('a')!.y).toBe(spots.get('b')!.y - y);
    expect(spots.get('d')!.x).toBeGreaterThan(x);
  });

  it('surrounds the start in the radial style', () => {
    const star = layer('s a b c d', 'sa sb sc sd', { s: 'term' });
    const spots = symmetricLayout(star, 'radial', defaultNodeRegistry);
    const centre = spots.get('s')!;
    const others = ['a', 'b', 'c', 'd'].map((id) => spots.get(id)!);
    expect(others.reduce((sum, spot) => sum + spot.x - centre.x, 0)).toBe(0);
    expect(others.reduce((sum, spot) => sum + spot.y - centre.y, 0)).toBe(0);
  });

  it('keeps a connection that skips a tier clear of the step it passes', () => {
    const skip = layer('s d a e', 'sd da de ae');
    const spots = symmetricLayout(skip, 'top-down', defaultNodeRegistry);
    expect(spots.get('a')!.x).not.toBe(spots.get('s')!.x);
  });

  it.each(STYLES)('copes with loops, loose steps and wide trees (%s)', (style) => {
    expectNoOverlap(layer('s a b c', 'sa ab ba bc cs'), style);
    expectNoOverlap(layer('a b c d e', 'cd'), style);
    expectNoOverlap(layer('s a b c d e f g h i', 'sa sb sc ad ae bf cg ch ci'), style);
    expectNoOverlap(layer('a b c d', 'ac bc cd'), style);
  });

  it.each(STYLES)('leaves the start in place and settles after one go (%s)', (style) => {
    const source = createSeedDocument(new SequenceIdGenerator()).root;
    const once = symmetricLayout(source, style, defaultNodeRegistry);
    const arranged: Layer = {
      ...source,
      nodes: source.nodes.map((node) => ({ ...node, ...once.get(node.id)! })),
    };
    expect(symmetricLayout(arranged, style, defaultNodeRegistry)).toEqual(once);
    expectNoOverlap(source, style);
  });

  it('returns nothing for an empty layer', () => {
    expect(symmetricLayout({ nodes: [], edges: [] }, 'radial', defaultNodeRegistry).size).toBe(0);
  });
});

describe('ARRANGE_LAYER', () => {
  const ids = { nextId: () => 'x' };

  it('moves steps once, then reports no change', () => {
    const command = { type: 'ARRANGE_LAYER', path: [], style: 'top-down' } as const;
    const first = executeCommand(
      createSeedDocument(new SequenceIdGenerator()),
      command,
      ids,
      defaultNodeRegistry,
    );
    expect(first.changed).toBe(true);
    expect(executeCommand(first.doc, command, ids, defaultNodeRegistry).changed).toBe(false);
  });

  it('fails for a layer that does not exist', () => {
    const command = { type: 'ARRANGE_LAYER', path: ['no'], style: 'radial' } as const;
    expect(
      executeCommand(
        createSeedDocument(new SequenceIdGenerator()),
        command,
        ids,
        defaultNodeRegistry,
      ).error,
    ).toBeDefined();
  });
});

describe('layout adjustments', () => {
  const star = layer('s a b c d', 'sa sb sc sd', { s: 'term' });
  const arrange = (source: Layer, style: LayoutStyle, options: Partial<LayoutOptions>) => {
    const spots = symmetricLayout(source, style, defaultNodeRegistry, {
      ...DEFAULT_LAYOUT,
      ...options,
    });
    const root = spots.get(source.nodes[0]!.id)!;
    return (id: string) => ({ x: spots.get(id)!.x - root.x, y: spots.get(id)!.y - root.y });
  };

  it('offers a turn for each balanced position, according to the branches', () => {
    expect(turnPositions(star)).toBe(8);
    expect(turnPositions(layer('s a b c', 'sa sb sc'))).toBe(6);
    expect(turnPositions(layer('s a', 'sa'))).toBe(4);
    expect(turnPositions(layer('s', ''))).toBe(1);
    expect(turnPositions({ nodes: [], edges: [] })).toBe(1);
  });

  it('turns four branches from the sides into the corners', () => {
    const plain = arrange(star, 'radial', {});
    expect(plain('a').y).toBe(0);
    const turned = arrange(star, 'radial', { turn: 1 });
    for (const id of ['a', 'b', 'c', 'd']) {
      expect(Math.abs(turned(id).x)).toBe(Math.abs(turned('a').x));
      expect(Math.abs(turned(id).y)).toBe(Math.abs(turned('a').y));
    }
    expect(turned('a').y).not.toBe(0);
  });

  it('spaces the first branches evenly even when one is much busier', () => {
    const lopsided = layer('s a b c d e f', 'sa sb sc ad ae af');
    const spot = arrange(lopsided, 'radial', {});
    expect(spot('b').x).toBe(spot('c').x);
    expect(spot('b').y).toBe(-spot('c').y || 0);
  });

  it('widens spacing and rings without moving the start', () => {
    expect(arrange(star, 'top-down', { across: 40 })('b').x).not.toBe(
      arrange(star, 'top-down', {})('b').x,
    );
    expect(arrange(star, 'top-down', { along: 100 })('a').y).toBe(
      arrange(star, 'top-down', {})('a').y + 100,
    );
    expect(arrange(star, 'radial', { ring: 100 })('a').x).toBe(
      arrange(star, 'radial', {})('a').x - 100,
    );
    const wide = symmetricLayout(star, 'radial', defaultNodeRegistry, {
      ...DEFAULT_LAYOUT,
      ring: 300,
    });
    expect(wide.get('s')).toEqual({ x: 100, y: 100 });
  });

  it.each(STYLES)('mirrors the branch order when flipped (%s)', (style) => {
    const plain = arrange(star, style, {});
    const flipped = arrange(star, style, { flip: true });
    for (const id of ['a', 'b', 'c', 'd']) {
      const { x, y } = plain(id);
      expect(flipped(id)).toEqual(style === 'left-right' ? { x, y: -y || 0 } : { x: -x || 0, y });
    }
  });

  it('arranges a sub-flow without touching the layer above', () => {
    const base = createSeedDocument(new SequenceIdGenerator());
    const parent = { ...base.root.nodes[0]!, child: layer('s a b', 'sa sb') };
    const doc = { ...base, root: { ...base.root, nodes: [parent, ...base.root.nodes.slice(1)] } };
    const result = executeCommand(
      doc,
      { type: 'ARRANGE_LAYER', path: [parent.id], style: 'top-down' },
      new SequenceIdGenerator(),
      defaultNodeRegistry,
    );
    const [first, ...rest] = result.doc.root.nodes;
    expect(first!.child).not.toEqual(parent.child);
    expect({ ...first, child: null }).toEqual({ ...parent, child: null });
    expect(rest).toEqual(base.root.nodes.slice(1));
  });
});

describe('saved layout settings', () => {
  const ids = new SequenceIdGenerator();
  const settings = {
    style: 'radial',
    across: 40,
    along: 20,
    ring: 60,
    turn: 1,
    flip: true,
  } as const;
  const { style, ...options } = settings;
  const arranged = executeCommand(
    createSeedDocument(ids),
    { type: 'ARRANGE_LAYER', path: [], style, options },
    ids,
    defaultNodeRegistry,
  ).doc;

  it('are kept on the layer and survive saving and loading', () => {
    expect(arranged.root.layout).toEqual(settings);
    const loaded = normalizeDocument(
      JSON.parse(serializeDocument(arranged)),
      ids,
      defaultNodeRegistry,
    );
    expect(loaded!.root.layout).toEqual(settings);
  });

  it('are absent from older charts, and dropped if unreadable', () => {
    const plain = createSeedDocument(ids);
    expect(normalizeDocument(plain, ids, defaultNodeRegistry)!.root).not.toHaveProperty('layout');
    const bad = { ...plain, root: { ...plain.root, layout: { style: 'nope' } } };
    expect(normalizeDocument(bad, ids, defaultNodeRegistry)!.root).not.toHaveProperty('layout');
  });

  it('survive later edits to the layer and to layers below it', () => {
    const [first, second, third] = arranged.root.nodes;
    const commands: DocumentCommand[] = [
      { type: 'ADD_NODE', path: [], nodeType: 'step', x: 0, y: 0 },
      { type: 'ADD_CONNECTED_NODE', path: [], fromNodeId: first!.id, nodeType: 'step', x: 0, y: 0 },
      { type: 'MOVE_NODE', path: [], nodeId: first!.id, x: 0, y: 0 },
      { type: 'ADD_EDGE', path: [], from: third!.id, to: first!.id },
      { type: 'DELETE_SELECTION', path: [], selection: { kind: 'node', id: first!.id } },
      { type: 'DROP_NODE_INTO', path: [], nodeId: third!.id, targetNodeId: second!.id },
      { type: 'ADD_NODE', path: [second!.id], nodeType: 'step', x: 0, y: 0 },
    ];
    for (const command of commands) {
      const result = executeCommand(arranged, command, ids, defaultNodeRegistry);
      expect(result.changed, command.type).toBe(true);
      expect(result.doc.root.layout, command.type).toEqual(settings);
    }
    const wrapped = executeCommand(
      arranged,
      { type: 'WRAP_IN_PARENT_LAYER', title: 'Up' },
      ids,
      defaultNodeRegistry,
    );
    expect(wrapped.doc.root.nodes[0]!.child!.layout).toEqual(settings);
  });
});
