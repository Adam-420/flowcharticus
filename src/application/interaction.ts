import { hitTestLayer, screenToWorld, snapToGrid } from '../domain/geometry.js';
import { defaultNodeRegistry, type NodeTypeRegistry } from '../domain/node-registry.js';
import { findNode } from '../domain/tree.js';
import type { AppMode, Layer, Point, Selection, Viewport } from '../domain/types.js';

const DRAG_THRESHOLD_PX = 4;

/** Finite-state machine state for canvas pointer interactions. */
export type InteractionState =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'dragging-node';
      readonly nodeId: string;
      readonly startWorld: Point;
      readonly origPos: Point;
      readonly currentPos: Point;
      readonly moved: boolean;
      readonly dropTargetId: string | null;
    }
  | {
      readonly kind: 'connecting';
      readonly fromNodeId: string;
      readonly cursorWorld: Point;
      readonly hoverNodeId: string | null;
    }
  | {
      readonly kind: 'panning';
      readonly startClient: Point;
      readonly origView: Viewport;
    };

/** Input events processed by the pointer interaction FSM. */
export type InteractionEvent =
  | { readonly type: 'node-down'; readonly nodeId: string; readonly client: Point }
  | { readonly type: 'handle-down'; readonly fromNodeId: string; readonly client: Point }
  | { readonly type: 'canvas-down'; readonly client: Point }
  | { readonly type: 'pointer-move'; readonly client: Point }
  | { readonly type: 'pointer-up'; readonly client: Point }
  | { readonly type: 'cancel' };

/** Declarative side-effect actions emitted by FSM transitions for the UI/store adapter to run. */
export type InteractionEffect =
  | { readonly type: 'select'; readonly selection: Selection }
  | { readonly type: 'nodeClicked' }
  | { readonly type: 'beginUndoSnapshot' }
  | { readonly type: 'previewNodePosition'; readonly nodeId: string; readonly pos: Point }
  | {
      readonly type: 'previewConnection';
      readonly fromNodeId: string;
      readonly toPoint: Point;
      readonly hoverNodeId: string | null;
    }
  | { readonly type: 'clearConnectionPreview' }
  | { readonly type: 'updateDropHighlight'; readonly targetNodeId: string | null }
  | { readonly type: 'commitMove'; readonly nodeId: string; readonly x: number; readonly y: number }
  | { readonly type: 'commitDropInto'; readonly nodeId: string; readonly targetNodeId: string }
  | { readonly type: 'commitAddEdge'; readonly from: string; readonly to: string }
  | {
      readonly type: 'commitAddConnectedNode';
      readonly fromNodeId: string;
      readonly x: number;
      readonly y: number;
    }
  | { readonly type: 'updatePan'; readonly view: Viewport }
  | { readonly type: 'showToast'; readonly message: string; readonly durationMs?: number }
  | { readonly type: 'hideToast' }
  | { readonly type: 'renderCanvas' };

/** External context supplied to each interaction FSM transition. */
export interface InteractionContext {
  readonly layer: Layer;
  readonly view: Viewport;
  readonly rectOrigin: Point;
  readonly mode: AppMode;
  readonly registry?: NodeTypeRegistry;
}

/** Return value of a pure interaction FSM transition. */
export interface InteractionTransition {
  readonly state: InteractionState;
  readonly effects: readonly InteractionEffect[];
}

/** Initial idle interaction state. */
export const IDLE_INTERACTION: InteractionState = { kind: 'idle' };

function toWorld(client: Point, context: InteractionContext): Point {
  return screenToWorld(
    client.x,
    client.y,
    context.rectOrigin.x,
    context.rectOrigin.y,
    context.view,
  );
}

function handleNodeDown(
  nodeId: string,
  client: Point,
  context: InteractionContext,
): InteractionTransition {
  const node = findNode(context.layer, nodeId);
  if (!node) {
    return { state: IDLE_INTERACTION, effects: [] };
  }

  const selectEffect: InteractionEffect = {
    type: 'select',
    selection: { kind: 'node', id: nodeId },
  };

  if (context.mode !== 'edit') {
    return { state: IDLE_INTERACTION, effects: [selectEffect] };
  }

  const startWorld = toWorld(client, context);
  const origPos: Point = { x: node.x, y: node.y };
  return {
    state: {
      kind: 'dragging-node',
      nodeId,
      startWorld,
      origPos,
      currentPos: origPos,
      moved: false,
      dropTargetId: null,
    },
    effects: [selectEffect],
  };
}

function handleHandleDown(
  fromNodeId: string,
  client: Point,
  context: InteractionContext,
): InteractionTransition {
  if (context.mode !== 'edit') {
    return { state: IDLE_INTERACTION, effects: [] };
  }
  const fromNode = findNode(context.layer, fromNodeId);
  if (!fromNode) {
    return { state: IDLE_INTERACTION, effects: [] };
  }
  const cursorWorld = toWorld(client, context);
  return {
    state: {
      kind: 'connecting',
      fromNodeId,
      cursorWorld,
      hoverNodeId: null,
    },
    effects: [
      {
        type: 'previewConnection',
        fromNodeId,
        toPoint: cursorWorld,
        hoverNodeId: null,
      },
    ],
  };
}

function handleCanvasDown(client: Point, context: InteractionContext): InteractionTransition {
  return {
    state: {
      kind: 'panning',
      startClient: client,
      origView: context.view,
    },
    effects: [],
  };
}

function moveDraggingNode(
  state: Extract<InteractionState, { kind: 'dragging-node' }>,
  client: Point,
  context: InteractionContext,
): InteractionTransition {
  const world = toWorld(client, context);
  const screenDistance = Math.hypot(
    (world.x - state.startWorld.x) * context.view.k,
    (world.y - state.startWorld.y) * context.view.k,
  );
  const moved = state.moved || screenDistance >= DRAG_THRESHOLD_PX;
  if (!moved) {
    return { state, effects: [] };
  }

  const effects: InteractionEffect[] = [];
  if (!state.moved) {
    effects.push({ type: 'beginUndoSnapshot' });
  }

  const snappedPos: Point = {
    x: snapToGrid(state.origPos.x + (world.x - state.startWorld.x)),
    y: snapToGrid(state.origPos.y + (world.y - state.startWorld.y)),
  };
  effects.push({ type: 'previewNodePosition', nodeId: state.nodeId, pos: snappedPos });

  const registry = context.registry ?? defaultNodeRegistry;
  const hitNode = hitTestLayer(context.layer, world.x, world.y, state.nodeId, registry);
  const nextDropTargetId = hitNode ? hitNode.id : null;

  if (nextDropTargetId !== state.dropTargetId) {
    effects.push({ type: 'updateDropHighlight', targetNodeId: nextDropTargetId });
    if (hitNode !== null) {
      effects.push({
        type: 'showToast',
        message: `Drop to move inside "${hitNode.label || 'Untitled'}"`,
      });
    } else {
      effects.push({ type: 'hideToast' });
    }
  }

  return {
    state: {
      ...state,
      currentPos: snappedPos,
      moved: true,
      dropTargetId: nextDropTargetId,
    },
    effects,
  };
}

function moveConnecting(
  state: Extract<InteractionState, { kind: 'connecting' }>,
  client: Point,
  context: InteractionContext,
): InteractionTransition {
  const cursorWorld = toWorld(client, context);
  const registry = context.registry ?? defaultNodeRegistry;
  const hitNode = hitTestLayer(context.layer, cursorWorld.x, cursorWorld.y, undefined, registry);
  const hoverNodeId = hitNode ? hitNode.id : null;

  return {
    state: {
      ...state,
      cursorWorld,
      hoverNodeId,
    },
    effects: [
      {
        type: 'previewConnection',
        fromNodeId: state.fromNodeId,
        toPoint: cursorWorld,
        hoverNodeId,
      },
    ],
  };
}

function movePanning(
  state: Extract<InteractionState, { kind: 'panning' }>,
  client: Point,
): InteractionTransition {
  const nextView: Viewport = {
    x: state.origView.x + (client.x - state.startClient.x),
    y: state.origView.y + (client.y - state.startClient.y),
    k: state.origView.k,
  };
  return {
    state,
    effects: [{ type: 'updatePan', view: nextView }],
  };
}

function handlePointerMove(
  state: InteractionState,
  client: Point,
  context: InteractionContext,
): InteractionTransition {
  switch (state.kind) {
    case 'idle':
      return { state, effects: [] };
    case 'dragging-node':
      return moveDraggingNode(state, client, context);
    case 'connecting':
      return moveConnecting(state, client, context);
    case 'panning':
      return movePanning(state, client);
  }
}

function handlePointerUp(
  state: InteractionState,
  client: Point,
  context: InteractionContext,
): InteractionTransition {
  switch (state.kind) {
    case 'idle':
      return { state, effects: [] };
    case 'dragging-node': {
      const effects: InteractionEffect[] = [];
      if (state.dropTargetId !== null) {
        effects.push({ type: 'updateDropHighlight', targetNodeId: null });
        effects.push({ type: 'hideToast' });
        effects.push({
          type: 'commitDropInto',
          nodeId: state.nodeId,
          targetNodeId: state.dropTargetId,
        });
        effects.push({ type: 'renderCanvas' });
      } else if (state.moved) {
        effects.push({
          type: 'commitMove',
          nodeId: state.nodeId,
          x: state.currentPos.x,
          y: state.currentPos.y,
        });
        effects.push({ type: 'renderCanvas' });
      } else {
        // Reported on release, so the layout does not shift while a drag may be starting
        effects.push({ type: 'nodeClicked' });
      }
      return { state: IDLE_INTERACTION, effects };
    }
    case 'connecting': {
      const cursorWorld = toWorld(client, context);
      const registry = context.registry ?? defaultNodeRegistry;
      const hitNode = hitTestLayer(
        context.layer,
        cursorWorld.x,
        cursorWorld.y,
        undefined,
        registry,
      );
      const targetId = hitNode ? hitNode.id : null;

      const effects: InteractionEffect[] = [{ type: 'clearConnectionPreview' }];
      if (targetId !== null && targetId !== state.fromNodeId) {
        effects.push({ type: 'commitAddEdge', from: state.fromNodeId, to: targetId });
      } else if (targetId === null) {
        effects.push({
          type: 'commitAddConnectedNode',
          fromNodeId: state.fromNodeId,
          x: snapToGrid(cursorWorld.x),
          y: snapToGrid(cursorWorld.y),
        });
      }
      effects.push({ type: 'renderCanvas' });
      return { state: IDLE_INTERACTION, effects };
    }
    case 'panning': {
      const panDistance = Math.hypot(
        client.x - state.startClient.x,
        client.y - state.startClient.y,
      );
      const effects: InteractionEffect[] =
        panDistance < DRAG_THRESHOLD_PX ? [{ type: 'select', selection: null }] : [];
      return { state: IDLE_INTERACTION, effects };
    }
  }
}

function handleCancel(state: InteractionState): InteractionTransition {
  switch (state.kind) {
    case 'idle':
      return { state, effects: [] };
    case 'dragging-node': {
      const effects: InteractionEffect[] = [];
      if (state.dropTargetId !== null) {
        effects.push({ type: 'updateDropHighlight', targetNodeId: null });
        effects.push({ type: 'hideToast' });
      }
      if (state.moved) {
        effects.push({ type: 'renderCanvas' });
      }
      return { state: IDLE_INTERACTION, effects };
    }
    case 'connecting':
      return {
        state: IDLE_INTERACTION,
        effects: [{ type: 'clearConnectionPreview' }, { type: 'renderCanvas' }],
      };
    case 'panning':
      return { state: IDLE_INTERACTION, effects: [] };
  }
}

/** Pure transition function advancing the canvas pointer interaction FSM and returning declarative effects. */
export function transitionInteraction(
  state: InteractionState,
  event: InteractionEvent,
  context: InteractionContext,
): InteractionTransition {
  switch (event.type) {
    case 'node-down':
      return handleNodeDown(event.nodeId, event.client, context);
    case 'handle-down':
      return handleHandleDown(event.fromNodeId, event.client, context);
    case 'canvas-down':
      return handleCanvasDown(event.client, context);
    case 'pointer-move':
      return handlePointerMove(state, event.client, context);
    case 'pointer-up':
      return handlePointerUp(state, event.client, context);
    case 'cancel':
      return handleCancel(state);
  }
}
