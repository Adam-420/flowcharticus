import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createSeedDocument,
  normalizeDocument,
  normalizeLayer,
  serializeDocument,
} from '../../src/domain/codec.js';
import { createDefaultNodeRegistry, defaultNodeRegistry } from '../../src/domain/node-registry.js';
import { countDeep, getLayerAt } from '../../src/domain/tree.js';
import type { IdGenerator } from '../../src/domain/types.js';

function createTestIds(start = 1): IdGenerator {
  let counter = start;
  return {
    nextId(prefix = ''): string {
      const id = `${prefix}${counter}`;
      counter += 1;
      return id;
    },
  };
}

describe('codec', () => {
  describe('normalizeLayer', () => {
    it('returns null for non-objects or layers without a nodes array', () => {
      const ids = createTestIds();
      expect(normalizeLayer(null, ids, defaultNodeRegistry)).toBeNull();
      expect(normalizeLayer(undefined, ids, defaultNodeRegistry)).toBeNull();
      expect(normalizeLayer('invalid', ids, defaultNodeRegistry)).toBeNull();
      expect(normalizeLayer([], ids, defaultNodeRegistry)).toBeNull();
      expect(normalizeLayer({}, ids, defaultNodeRegistry)).toBeNull();
      expect(normalizeLayer({ nodes: 'not-array' }, ids, defaultNodeRegistry)).toBeNull();
    });

    it('normalizes nodes, filters invalid entries, and always includes link', () => {
      const ids = createTestIds();
      const layer = normalizeLayer(
        {
          nodes: [
            null,
            'bad',
            { label: 'missing id' },
            { id: 123, label: 'numeric id' },
            {
              id: 'n1',
              type: 'dec',
              label: 'Check?',
              x: '120',
              y: Number.POSITIVE_INFINITY,
              who: 42,
              note: null,
              link: ['a', 'b'],
            },
            {
              id: 'n2',
              type: 'unknown-type',
              label: undefined,
              x: Number.NaN,
              y: -0,
              link: ['a', 99],
              child: {
                nodes: [{ id: 'c1', type: 'term', label: 'Inner', x: 50, y: 60 }],
                edges: [],
              },
            },
            {
              id: 'n3',
              type: 'data',
              label: 'Record',
              x: true,
              y: -40,
              child: { invalid: true },
            },
          ],
        },
        ids,
        defaultNodeRegistry,
      );

      expect(layer).not.toBeNull();
      expect(layer?.nodes).toEqual([
        {
          id: 'n1',
          type: 'dec',
          label: 'Check?',
          x: 120,
          y: 0,
          who: '42',
          note: '',
          child: null,
          link: ['a', 'b'],
        },
        {
          id: 'n2',
          type: 'step',
          label: '',
          x: 0,
          y: 0,
          who: '',
          note: '',
          child: {
            nodes: [
              {
                id: 'c1',
                type: 'term',
                label: 'Inner',
                x: 50,
                y: 60,
                who: '',
                note: '',
                child: null,
                link: null,
              },
            ],
            edges: [],
          },
          link: null,
        },
        {
          id: 'n3',
          type: 'data',
          label: 'Record',
          x: 0,
          y: -40,
          who: '',
          note: '',
          child: null,
          link: null,
        },
      ]);
      expect(layer?.edges).toEqual([]);
    });

    it('clones valid link arrays so external mutations do not leak', () => {
      const ids = createTestIds();
      const rawLink = ['n2', 'a2'];
      const layer = normalizeLayer(
        { nodes: [{ id: 'n1', link: rawLink }] },
        ids,
        defaultNodeRegistry,
      );
      rawLink.push('mutated');
      expect(layer?.nodes[0]?.link).toEqual(['n2', 'a2']);
    });

    it('filters invalid or dangling edges and assigns missing edge IDs', () => {
      const ids = createTestIds();
      const layer = normalizeLayer(
        {
          nodes: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          edges: [
            null,
            { from: 'a', to: 'missing', label: 'bad' },
            { from: 'missing', to: 'b' },
            { from: 'a', to: 'b' },
            { id: 'e-custom', from: 'b', to: 'a', label: 100 },
          ],
        },
        ids,
        defaultNodeRegistry,
      );

      expect(layer?.edges).toEqual([
        { id: 'e1', from: 'a', to: 'b', label: '' },
        { id: 'e-custom', from: 'b', to: 'a', label: '100' },
      ]);
    });

    it('supports custom node registries when validating node types', () => {
      const ids = createTestIds();
      const customRegistry = createDefaultNodeRegistry();
      const stepSpec = customRegistry.get('step');
      customRegistry.register({ ...stepSpec, id: 'custom-timer', label: 'Timer' });

      const layer = normalizeLayer(
        {
          nodes: [
            { id: 'n1', type: 'custom-timer', label: 'Wait' },
            { id: 'n2', type: 'not-registered', label: 'Fallback' },
          ],
        },
        ids,
        customRegistry,
      );

      expect(layer?.nodes[0]?.type).toBe('custom-timer');
      expect(layer?.nodes[1]?.type).toBe('step');
    });
  });

  describe('normalizeDocument', () => {
    it('returns null when root is invalid and defaults missing title', () => {
      const ids = createTestIds();
      expect(normalizeDocument(null, ids, defaultNodeRegistry)).toBeNull();
      expect(normalizeDocument({ title: 'No root' }, ids, defaultNodeRegistry)).toBeNull();

      const untitled = normalizeDocument(
        { root: { nodes: [], edges: [] } },
        ids,
        defaultNodeRegistry,
      );
      expect(untitled).toEqual({
        title: 'Untitled chart',
        root: { nodes: [], edges: [] },
      });

      const emptyTitle = normalizeDocument(
        { title: '', root: { nodes: [], edges: [] } },
        ids,
        defaultNodeRegistry,
      );
      expect(emptyTitle?.title).toBe('Untitled chart');
    });
  });

  describe('seed, blank, and serialization', () => {
    it('creates the exact lab sample lifecycle seed document', () => {
      const ids = createTestIds();
      const seed = createSeedDocument(ids);

      expect(seed.title).toBe('Example: sample lifecycle');
      expect(seed.root.nodes).toHaveLength(8);
      expect(seed.root.edges).toHaveLength(8);
      expect(countDeep(seed.root)).toEqual({ steps: 37, layers: 5 });

      const recv = getLayerAt(seed, ['n2'])?.layer;
      expect(recv?.nodes).toHaveLength(7);
      expect(recv?.edges).toHaveLength(6);

      const pack = getLayerAt(seed, ['n2', 'a2'])?.layer;
      expect(pack?.nodes).toHaveLength(6);
      expect(pack?.edges).toHaveLength(6);
      expect(pack?.nodes[1]).toMatchObject({
        id: 'b2',
        type: 'step',
        label: 'Check temperature indicator',
        x: 380,
        y: 160,
        who: 'Reception technician',
        note: 'Read the logger or colour indicator against the shipping specification.',
        child: null,
        link: null,
      });

      const prep = getLayerAt(seed, ['n3'])?.layer;
      expect(prep?.nodes).toHaveLength(7);
      expect(prep?.edges).toHaveLength(7);

      const run = getLayerAt(seed, ['n4'])?.layer;
      expect(run?.nodes).toHaveLength(9);
      expect(run?.edges).toHaveLength(9);
    });

    it('creates the blank document with Start and End terminals', () => {
      const ids = createTestIds();
      const blank = createBlankDocument(ids);

      expect(blank).toEqual({
        title: 'My lab process',
        root: {
          nodes: [
            {
              id: 's1',
              type: 'term',
              label: 'Start',
              x: 120,
              y: 160,
              who: '',
              note: '',
              child: null,
              link: null,
            },
            {
              id: 'e2',
              type: 'term',
              label: 'End',
              x: 480,
              y: 160,
              who: '',
              note: '',
              child: null,
              link: null,
            },
          ],
          edges: [],
        },
      });
    });

    it('serializes compact and indented JSON that round-trips via normalizeDocument', () => {
      const ids = createTestIds();
      const seed = createSeedDocument(ids);

      const compact = serializeDocument(seed);
      expect(compact).not.toContain('\n');

      const pretty = serializeDocument(seed, 2);
      expect(pretty).toContain('\n  ');

      const parsed = normalizeDocument(JSON.parse(pretty), createTestIds(), defaultNodeRegistry);
      expect(parsed).toEqual(seed);
    });
  });
});

describe('process model notes in a file', () => {
  const load = (extra: object) => {
    const raw = { title: 'T', root: { nodes: [{ id: 'a', ...extra }], edges: [] } };
    return normalizeDocument(raw, { nextId: () => 'x' }, defaultNodeRegistry)!.root.nodes[0]!;
  };

  it('keeps them, filling in missing headings', () => {
    const node = load({ noteStyle: 'process', process: { inputs: 'Sample', outputs: 3 } });
    expect(node.noteStyle).toBe('process');
    expect(node.process).toEqual({ inputs: 'Sample', outputs: '3', resources: '', controls: '' });
  });

  it('adds nothing to a step that does not use them', () => {
    for (const extra of [{}, { noteStyle: 'other', process: 'text' }]) {
      expect(load(extra)).not.toHaveProperty('noteStyle');
      expect(load(extra)).not.toHaveProperty('process');
    }
  });
});

describe('connection shapes', () => {
  const edgeFrom = (extra: object) =>
    normalizeLayer(
      { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ id: 'e', from: 'a', to: 'b', ...extra }] },
      { nextId: () => 'x' },
      createDefaultNodeRegistry(),
    )?.edges[0];

  it('keeps valid sides and curves and drops anything else', () => {
    const shape = {
      fromSide: 'left',
      toSide: 'top',
      curve: { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
    };
    expect(edgeFrom(shape)).toMatchObject(shape);
    expect(edgeFrom({ fromSide: 'middle', toSide: 3, curve: { from: { x: 1, y: 'no' } } })).toEqual(
      { id: 'e', from: 'a', to: 'b', label: '' },
    );
  });
});
