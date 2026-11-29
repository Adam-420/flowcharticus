import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createSeedDocument,
  importDocument,
  migrateV3Workspace,
  normalizeDocument,
  normalizeLayer,
  serializeDocument,
} from '../../src/domain/codec.js';
import { createDefaultNodeRegistry } from '../../src/domain/node-registry.js';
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
      expect(normalizeLayer(null, ids)).toBeNull();
      expect(normalizeLayer(undefined, ids)).toBeNull();
      expect(normalizeLayer('invalid', ids)).toBeNull();
      expect(normalizeLayer([], ids)).toBeNull();
      expect(normalizeLayer({}, ids)).toBeNull();
      expect(normalizeLayer({ nodes: 'not-array' }, ids)).toBeNull();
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
      expect(normalizeDocument(null, ids)).toBeNull();
      expect(normalizeDocument({ title: 'No root' }, ids)).toBeNull();

      const untitled = normalizeDocument({ root: { nodes: [], edges: [] } }, ids);
      expect(untitled).toEqual({
        title: 'Untitled chart',
        root: { nodes: [], edges: [] },
      });

      const emptyTitle = normalizeDocument({ title: '', root: { nodes: [], edges: [] } }, ids);
      expect(emptyTitle?.title).toBe('Untitled chart');
    });
  });

  describe('migrateV3Workspace', () => {
    it('returns null for non-v3 payloads or invalid workstream charts', () => {
      const ids = createTestIds();
      expect(migrateV3Workspace(null, ids)).toBeNull();
      expect(migrateV3Workspace({ version: 2, businessFunctions: [] }, ids)).toBeNull();
      expect(migrateV3Workspace({ version: 3 }, ids)).toBeNull();
      expect(
        migrateV3Workspace(
          {
            version: 3,
            businessFunctions: [
              {
                id: 'f1',
                name: 'Lab',
                areas: [
                  {
                    id: 'a1',
                    name: 'Prep',
                    workstreams: [{ id: 'w1', name: 'Broken', chart: { bad: true } }],
                  },
                ],
              },
            ],
          },
          ids,
        ),
      ).toBeNull();
    });

    it('migrates v3 hierarchy, orgNodes, orgEdges, grid fallbacks, and deduplicates IDs', () => {
      const ids = createTestIds();
      const v3 = {
        version: 3,
        orgNodes: [{ id: 'dup', type: 'data', label: 'Shared LIMS', x: 50, y: 75, who: 'IT', note: 'Hub' }],
        orgEdges: [
          { from: 'fn1', to: 'dup', label: 'logs to' },
          { from: 'dup', to: 'dup', label: 'self-loop ignored' },
          { from: 'fn1', to: 'nonexistent', label: 'dangling ignored' },
        ],
        businessFunctions: [
          {
            id: 'fn1',
            name: 'Operations',
            owner: 'Director',
            description: 'Main operations',
            areas: [
              {
                id: 'dup',
                name: 'Intake',
                x: 200,
                y: 300,
                orgNodes: [{ id: 'note1', type: 'unknown', label: 'Policy', x: 'bad', y: 40 }],
                orgEdges: [{ from: 'ws1', to: 'note1', label: 'ref' }],
                workstreams: [
                  {
                    id: 'ws1',
                    name: 'Receiving',
                    chart: {
                      title: 'Receiving chart',
                      root: {
                        nodes: [{ id: 's1', type: 'term', label: 'Start', x: 100, y: 100 }],
                        edges: [],
                      },
                    },
                  },
                ],
              },
            ],
          },
          { id: 'fn2', areas: [] },
          { id: 'fn3', areas: [] },
          { id: 'fn4', areas: [] },
          { id: 'fn5', areas: [] },
        ],
      };

      const doc = migrateV3Workspace(v3, ids);
      expect(doc).not.toBeNull();
      expect(doc?.title).toBe('Flow~Charticus');

      // Root has 5 business functions + 1 orgNode; fn5 gets second row grid fallback
      expect(doc?.root.nodes).toHaveLength(6);
      const fn1 = doc?.root.nodes[0];
      expect(fn1).toMatchObject({
        id: 'fn1',
        type: 'step',
        label: 'Operations',
        x: 160,
        y: 180,
        who: 'Director',
        note: 'Main operations',
        link: null,
      });
      const fn5 = doc?.root.nodes[4];
      expect(fn5).toMatchObject({
        id: 'fn5',
        label: 'Untitled',
        x: 160,
        y: 360,
      });

      // Root orgNode had 'dup' which collided with area 'dup' (migrated earlier in depth-first map)
      const rootOrgNode = doc?.root.nodes[5];
      expect(rootOrgNode?.id).not.toBe('dup');
      expect(rootOrgNode).toMatchObject({
        type: 'data',
        label: 'Shared LIMS',
        x: 50,
        y: 75,
        who: 'IT',
        note: 'Hub',
        child: null,
        link: null,
      });

      // Root orgEdge from fn1 -> dup remaps to rootOrgNode's deduplicated ID
      expect(doc?.root.edges).toEqual([
        { id: expect.stringMatching(/^e/), from: 'fn1', to: rootOrgNode!.id, label: 'logs to' },
      ]);

      // Area node kept explicit x/y and nested workstream chart
      const area = fn1?.child?.nodes[0];
      expect(area).toMatchObject({ id: 'dup', label: 'Intake', x: 200, y: 300, link: null });
      const areaOrgNode = area?.child?.nodes[1];
      expect(areaOrgNode).toMatchObject({ id: 'note1', type: 'step', label: 'Policy', x: 0, y: 40 });
      expect(area?.child?.edges).toEqual([
        { id: expect.stringMatching(/^e/), from: 'ws1', to: 'note1', label: 'ref' },
      ]);

      const wsLayer = getLayerAt(doc!, ['fn1', 'dup', 'ws1'])?.layer;
      expect(wsLayer?.nodes[0]).toMatchObject({ id: 's1', type: 'term', label: 'Start' });
    });
  });

  describe('importDocument', () => {
    it('imports both v4 documents and v3 workspaces, returning null otherwise', () => {
      const ids = createTestIds();
      const v4 = importDocument({ title: 'V4', root: { nodes: [{ id: 'n1' }], edges: [] } }, ids);
      expect(v4?.title).toBe('V4');

      const v3 = importDocument({ version: 3, businessFunctions: [] }, ids);
      expect(v3?.title).toBe('Flow~Charticus');

      expect(importDocument({ version: 99 }, ids)).toBeNull();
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

    it('serializes compact and indented JSON that round-trips via importDocument', () => {
      const ids = createTestIds();
      const seed = createSeedDocument(ids);

      const compact = serializeDocument(seed);
      expect(compact).not.toContain('\n');

      const pretty = serializeDocument(seed, 2);
      expect(pretty).toContain('\n  ');

      const parsed = importDocument(JSON.parse(pretty), createTestIds());
      expect(parsed).toEqual(seed);
    });
  });
});
