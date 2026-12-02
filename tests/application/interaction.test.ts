import { describe, expect, it } from 'vitest';
import {
  IDLE_INTERACTION,
  transitionInteraction,
  type InteractionContext,
  type InteractionState,
} from '../../src/application/interaction.js';
import { defaultNodeRegistry } from '../../src/domain/node-registry.js';
import type { FlowNode, Layer, Viewport } from '../../src/domain/types.js';

function makeNode(id: string, x: number, y: number, label = `Node ${id}`): FlowNode {
  return {
    id,
    type: 'step',
    label,
    x,
    y,
    who: '',
    note: '',
    child: null,
    link: null,
  };
}

function makeContext(overrides: Partial<InteractionContext> = {}): InteractionContext {
  const defaultLayer: Layer = {
    nodes: [makeNode('n1', 100, 100, 'First'), makeNode('n2', 400, 100, 'Second')],
    edges: [],
  };
  const defaultView: Viewport = { x: 0, y: 0, k: 1 };
  return {
    layer: defaultLayer,
    view: defaultView,
    rectOrigin: { x: 0, y: 0 },
    mode: 'edit',
    registry: defaultNodeRegistry,
    ...overrides,
  };
}

describe('interaction FSM', () => {
  it('ignores move and up events while idle', () => {
    const ctx = makeContext();
    const moveRes = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'pointer-move', client: { x: 50, y: 50 } },
      ctx,
    );
    expect(moveRes.state).toEqual({ kind: 'idle' });
    expect(moveRes.effects).toEqual([]);

    const upRes = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'pointer-up', client: { x: 50, y: 50 } },
      ctx,
    );
    expect(upRes.state).toEqual({ kind: 'idle' });
    expect(upRes.effects).toEqual([]);
  });

  it('does not push undo or commit move when node drag stays below 4px threshold', () => {
    const ctx = makeContext();
    const down = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'node-down', nodeId: 'n1', client: { x: 100, y: 100 } },
      ctx,
    );
    expect(down.state.kind).toBe('dragging-node');
    expect(down.effects).toEqual([{ type: 'select', selection: { kind: 'node', id: 'n1' } }]);

    const move = transitionInteraction(
      down.state,
      { type: 'pointer-move', client: { x: 102, y: 102 } },
      ctx,
    );
    expect(move.state).toMatchObject({ kind: 'dragging-node', moved: false });
    expect(move.effects).toEqual([]);

    const up = transitionInteraction(
      move.state,
      { type: 'pointer-up', client: { x: 102, y: 102 } },
      ctx,
    );
    expect(up.state).toEqual({ kind: 'idle' });
    expect(up.effects.some((e) => e.type === 'beginUndoSnapshot')).toBe(false);
    expect(up.effects.some((e) => e.type === 'commitMove')).toBe(false);
  });

  it('snaps node position to 20px grid, emits previewNodePosition, and commits MOVE_NODE past 4px threshold', () => {
    const ctx = makeContext();
    const down = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'node-down', nodeId: 'n1', client: { x: 100, y: 100 } },
      ctx,
    );

    const move1 = transitionInteraction(
      down.state,
      { type: 'pointer-move', client: { x: 147, y: 163 } },
      ctx,
    );
    expect(move1.state).toMatchObject({
      kind: 'dragging-node',
      moved: true,
      currentPos: { x: 140, y: 160 },
      dropTargetId: null,
    });
    expect(move1.effects).toEqual([
      { type: 'beginUndoSnapshot' },
      { type: 'previewNodePosition', nodeId: 'n1', pos: { x: 140, y: 160 } },
    ]);

    // Subsequent move does not emit beginUndoSnapshot again
    const move2 = transitionInteraction(
      move1.state,
      { type: 'pointer-move', client: { x: 184, y: 204 } },
      ctx,
    );
    expect(move2.effects).toEqual([
      { type: 'previewNodePosition', nodeId: 'n1', pos: { x: 180, y: 200 } },
    ]);

    const up = transitionInteraction(
      move2.state,
      { type: 'pointer-up', client: { x: 184, y: 204 } },
      ctx,
    );
    expect(up.state).toEqual({ kind: 'idle' });
    expect(up.effects).toEqual([
      { type: 'commitMove', nodeId: 'n1', x: 180, y: 200 },
      { type: 'renderCanvas' },
    ]);
  });

  it('detects drop target on node hover, emits toast, and commits DROP_NODE_INTO on pointerup', () => {
    const ctx = makeContext();
    const down = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'node-down', nodeId: 'n1', client: { x: 100, y: 100 } },
      ctx,
    );

    // Drag cursor onto n2 at (400, 100)
    const overTarget = transitionInteraction(
      down.state,
      { type: 'pointer-move', client: { x: 400, y: 100 } },
      ctx,
    );
    expect(overTarget.state).toMatchObject({
      kind: 'dragging-node',
      moved: true,
      dropTargetId: 'n2',
    });
    expect(overTarget.effects).toContainEqual({
      type: 'updateDropHighlight',
      targetNodeId: 'n2',
    });
    expect(overTarget.effects.some((e) => e.type === 'showToast')).toBe(true);

    // Moving away clears drop target and hides toast
    const away = transitionInteraction(
      overTarget.state,
      { type: 'pointer-move', client: { x: 250, y: 250 } },
      ctx,
    );
    expect(away.state).toMatchObject({ kind: 'dragging-node', dropTargetId: null });
    expect(away.effects).toContainEqual({ type: 'updateDropHighlight', targetNodeId: null });
    expect(away.effects).toContainEqual({ type: 'hideToast' });

    // Move back over n2 and release
    const backOver = transitionInteraction(
      away.state,
      { type: 'pointer-move', client: { x: 400, y: 100 } },
      ctx,
    );
    const dropUp = transitionInteraction(
      backOver.state,
      { type: 'pointer-up', client: { x: 400, y: 100 } },
      ctx,
    );
    expect(dropUp.state).toEqual({ kind: 'idle' });
    expect(dropUp.effects).toEqual([
      { type: 'updateDropHighlight', targetNodeId: null },
      { type: 'hideToast' },
      { type: 'commitDropInto', nodeId: 'n1', targetNodeId: 'n2' },
      { type: 'renderCanvas' },
    ]);
  });

  it('commits ADD_EDGE when handle dragged onto another node, ADD_CONNECTED_NODE on empty canvas, and cancels on self', () => {
    const ctx = makeContext();

    // 1. Connect to another node (n2)
    const down1 = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'handle-down', fromNodeId: 'n1', client: { x: 186, y: 100 } },
      ctx,
    );
    expect(down1.state.kind).toBe('connecting');

    const moveToN2 = transitionInteraction(
      down1.state,
      { type: 'pointer-move', client: { x: 400, y: 100 } },
      ctx,
    );
    expect(moveToN2.state).toMatchObject({
      kind: 'connecting',
      fromNodeId: 'n1',
      hoverNodeId: 'n2',
    });
    expect(moveToN2.effects).toEqual([
      {
        type: 'previewConnection',
        fromNodeId: 'n1',
        toPoint: { x: 400, y: 100 },
        hoverNodeId: 'n2',
      },
    ]);

    const upOnN2 = transitionInteraction(
      moveToN2.state,
      { type: 'pointer-up', client: { x: 400, y: 100 } },
      ctx,
    );
    expect(upOnN2.state).toEqual({ kind: 'idle' });
    expect(upOnN2.effects).toEqual([
      { type: 'clearConnectionPreview' },
      { type: 'commitAddEdge', from: 'n1', to: 'n2' },
      { type: 'renderCanvas' },
    ]);

    // 2. Release on empty canvas commits ADD_CONNECTED_NODE snapped to grid
    const down2 = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'handle-down', fromNodeId: 'n1', client: { x: 186, y: 100 } },
      ctx,
    );
    const upOnEmpty = transitionInteraction(
      down2.state,
      { type: 'pointer-up', client: { x: 253, y: 298 } },
      ctx,
    );
    expect(upOnEmpty.state).toEqual({ kind: 'idle' });
    expect(upOnEmpty.effects).toEqual([
      { type: 'clearConnectionPreview' },
      { type: 'commitAddConnectedNode', fromNodeId: 'n1', x: 260, y: 300 },
      { type: 'renderCanvas' },
    ]);

    // 3. Release on self cancels without committing
    const down3 = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'handle-down', fromNodeId: 'n1', client: { x: 186, y: 100 } },
      ctx,
    );
    const upOnSelf = transitionInteraction(
      down3.state,
      { type: 'pointer-up', client: { x: 100, y: 100 } },
      ctx,
    );
    expect(upOnSelf.state).toEqual({ kind: 'idle' });
    expect(upOnSelf.effects).toEqual([
      { type: 'clearConnectionPreview' },
      { type: 'renderCanvas' },
    ]);
  });

  it('pans viewport smoothly and clears selection when clicking empty canvas without dragging', () => {
    const ctx = makeContext({ view: { x: 50, y: 20, k: 1.5 } });
    const down = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'canvas-down', client: { x: 200, y: 200 } },
      ctx,
    );
    expect(down.state).toEqual({
      kind: 'panning',
      startClient: { x: 200, y: 200 },
      origView: { x: 50, y: 20, k: 1.5 },
    });

    const move = transitionInteraction(
      down.state,
      { type: 'pointer-move', client: { x: 245, y: 185 } },
      ctx,
    );
    expect(move.effects).toEqual([{ type: 'updatePan', view: { x: 95, y: 5, k: 1.5 } }]);

    const upAfterPan = transitionInteraction(
      move.state,
      { type: 'pointer-up', client: { x: 245, y: 185 } },
      ctx,
    );
    expect(upAfterPan.state).toEqual({ kind: 'idle' });
    expect(upAfterPan.effects).toEqual([]);

    // Click without pan clears selection
    const clickUp = transitionInteraction(
      down.state,
      { type: 'pointer-up', client: { x: 201, y: 201 } },
      ctx,
    );
    expect(clickUp.state).toEqual({ kind: 'idle' });
    expect(clickUp.effects).toEqual([{ type: 'select', selection: null }]);
  });

  it('cancels active interaction cleanly and avoids dragging in present mode', () => {
    const presentCtx = makeContext({ mode: 'present' });
    const downPresent = transitionInteraction(
      IDLE_INTERACTION,
      { type: 'node-down', nodeId: 'n1', client: { x: 100, y: 100 } },
      presentCtx,
    );
    expect(downPresent.state).toEqual({ kind: 'idle' });
    expect(downPresent.effects).toEqual([
      { type: 'select', selection: { kind: 'node', id: 'n1' } },
    ]);

    const draggingState: InteractionState = {
      kind: 'dragging-node',
      nodeId: 'n1',
      startWorld: { x: 100, y: 100 },
      origPos: { x: 100, y: 100 },
      currentPos: { x: 140, y: 140 },
      moved: true,
      dropTargetId: 'n2',
    };
    const cancelled = transitionInteraction(draggingState, { type: 'cancel' }, makeContext());
    expect(cancelled.state).toEqual({ kind: 'idle' });
    expect(cancelled.effects).toEqual([
      { type: 'updateDropHighlight', targetNodeId: null },
      { type: 'hideToast' },
      { type: 'renderCanvas' },
    ]);

    // Unknown node-down and present-mode handle-down stay idle
    expect(
      transitionInteraction(
        IDLE_INTERACTION,
        { type: 'node-down', nodeId: 'missing', client: { x: 0, y: 0 } },
        makeContext(),
      ),
    ).toEqual({ state: { kind: 'idle' }, effects: [] });

    expect(
      transitionInteraction(
        IDLE_INTERACTION,
        { type: 'handle-down', fromNodeId: 'n1', client: { x: 186, y: 100 } },
        presentCtx,
      ),
    ).toEqual({ state: { kind: 'idle' }, effects: [] });

    // Cancel connecting and panning states
    const connectingState: InteractionState = {
      kind: 'connecting',
      fromNodeId: 'n1',
      cursorWorld: { x: 200, y: 200 },
      hoverNodeId: null,
    };
    expect(transitionInteraction(connectingState, { type: 'cancel' }, makeContext())).toEqual({
      state: { kind: 'idle' },
      effects: [{ type: 'clearConnectionPreview' }, { type: 'renderCanvas' }],
    });

    const panningState: InteractionState = {
      kind: 'panning',
      startClient: { x: 0, y: 0 },
      origView: { x: 0, y: 0, k: 1 },
    };
    expect(transitionInteraction(panningState, { type: 'cancel' }, makeContext())).toEqual({
      state: { kind: 'idle' },
      effects: [],
    });
  });
});
