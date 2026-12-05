import {
  IDLE_INTERACTION,
  transitionInteraction,
  type InteractionContext,
  type InteractionEffect,
  type InteractionState,
} from '../../application/interaction.js';
import type {
  ChartQueries,
  EditSession,
  EditingPort,
  NavigationPort,
  NotesPort,
  ViewportPort,
} from '../../application/inbound-ports.js';
import {
  boundaryPoint,
  edgeGeometry,
  edgePath,
  ownerOffset,
  stackOffsets,
  screenToWorld,
  sidePoint,
  wrapText,
  zoomViewportAt,
} from '../../domain/geometry.js';
import type { NodeTypeRegistry } from '../../domain/node-registry.js';
import { hasNotes, noteStyleOf } from '../../domain/notes.js';
import { subflowDepth } from '../../domain/tree.js';
import { NODE_SIDES } from '../../domain/types.js';
import type {
  EdgeCurve,
  EdgeGeometry,
  FlowNode,
  NodeSide,
  Point,
  Rect,
  Viewport,
} from '../../domain/types.js';
import type { MotionPreferencePort } from '../ui-ports.js';
import { escapeHtml } from './dom-utils.js';
import type { ToastController } from './toast.js';

/** A box with inputs from the left, top and bottom, and an output on the right. */
const PROCESS_BADGE =
  '<rect class="bg" x="-14" y="-14" width="28" height="28" rx="6"/>' +
  '<path class="glyph" d="M-4.5 -4.5h9v9h-9z M-12 0h7 M-7.5 -2.5L-5 0l-2.5 2.5 ' +
  'M0 -12v7 M-2.5 -7.5L0 -5l2.5 -2.5 M0 12v-7 M-2.5 7.5L0 5l2.5 2.5 ' +
  'M4.5 0h7.5 M9.5 -2.5L12 0l-2.5 2.5"/>';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface CanvasCallbacks {
  readonly onEnterNode: (nodeId: string) => void;
  readonly onFollowLink: (nodeId: string) => void;
  readonly onViewApplied: () => void;
  readonly onNodeCreated?: () => void;
  /** A node was clicked, not dragged, in edit mode. */
  readonly onNodeClicked?: (nodeId: string) => void;
}

/** What this needs of the application. */
type CanvasStore = Pick<
  ChartQueries,
  'getState' | 'getCurrentLayer' | 'findStep' | 'findConnection' | 'getLayerNames'
> &
  Pick<
    EditingPort,
    'beginEditSession' | 'dispatch' | 'addNodeAt' | 'addConnectedNode' | 'dropNodeInto'
  > &
  Pick<NavigationPort, 'select'> &
  Pick<ViewportPort, 'getOrFitView' | 'setView' | 'resetCurrentView'> &
  Pick<NotesPort, 'isNotePinned' | 'toggleNote' | 'previewNote'>;

/** The two draggable control points of the selected connection. */
function renderBendHandles(edgeId: string, geom: EdgeGeometry): string {
  const arm = (end: 'from' | 'to', anchor: Point, control: Point): string =>
    `<line x1="${anchor.x}" y1="${anchor.y}" x2="${control.x}" y2="${control.y}"/>` +
    `<circle class="bend" data-end="${end}" cx="${control.x}" cy="${control.y}" r="6"><title>Drag to curve, double-click to straighten</title></circle>`;
  return (
    `<g class="bends" data-id="${escapeHtml(edgeId)}">` +
    arm('from', geom.start, geom.control1) +
    arm('to', geom.end, geom.control2) +
    `</g>`
  );
}

export class CanvasRenderer {
  private readonly svgEl: SVGSVGElement;
  private readonly store: CanvasStore;
  private readonly toast: ToastController;
  private readonly motion: MotionPreferencePort;
  private readonly registry: NodeTypeRegistry;
  private readonly callbacks: CanvasCallbacks;

  private interaction: InteractionState = IDLE_INTERACTION;
  /** Open while a step is being dragged. */
  private drag: EditSession | null = null;

  constructor(
    svgEl: SVGSVGElement,
    store: CanvasStore,
    toast: ToastController,
    motion: MotionPreferencePort,
    callbacks: CanvasCallbacks,
    registry: NodeTypeRegistry,
  ) {
    this.svgEl = svgEl;
    this.store = store;
    this.toast = toast;
    this.motion = motion;
    this.callbacks = callbacks;
    this.registry = registry;
    this.bindEvents();
  }

  getViewportRect(): Rect {
    const rect = this.svgEl.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  render(): void {
    const state = this.store.getState();
    const { layer } = this.store.getCurrentLayer();
    const nodeById = new Map<string, FlowNode>();
    for (const node of layer.nodes) {
      nodeById.set(node.id, node);
    }

    const view = this.store.getOrFitView(this.getViewportRect());
    let html =
      `<defs>` +
      `<marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="mk" d="M0 0L10 5L0 10z"/></marker>` +
      `<marker id="ah-s" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path class="mk-s" d="M0 0L10 5L0 10z"/></marker>` +
      `</defs>` +
      `<g id="world" transform="translate(${view.x} ${view.y}) scale(${view.k})">`;
    let bendHandles = '';

    for (const edge of layer.edges) {
      const fromNode = nodeById.get(edge.from);
      const toNode = nodeById.get(edge.to);
      if (!fromNode || !toNode) continue;

      const hasReverse = layer.edges.some(
        (other) => other.from === edge.to && other.to === edge.from,
      );
      const geom = edgeGeometry(fromNode, toNode, hasReverse, this.registry, edge);
      const d = edgePath(geom);
      const isSelected = state.selection?.kind === 'edge' && state.selection.id === edge.id;

      html +=
        `<g class="edge${isSelected ? ' sel' : ''}" data-id="${escapeHtml(edge.id)}" data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}">` +
        `<path class="hit" d="${d}"/>` +
        `<path class="line" d="${d}" marker-end="url(#${isSelected ? 'ah-s' : 'ah'})"/>` +
        (edge.label
          ? `<text class="elabel" x="${geom.labelPos.x}" y="${geom.labelPos.y}">${escapeHtml(edge.label)}</text>`
          : '') +
        `</g>`;
      // Drawn after the steps, so that a control point over a step can still be grabbed
      if (isSelected && state.mode === 'edit') bendHandles = renderBendHandles(edge.id, geom);
    }

    for (const node of layer.nodes) {
      html += this.renderNodeSvg(node);
    }
    html += bendHandles;

    html += `</g>`;
    this.svgEl.innerHTML = html;
    this.applyView(view);
  }

  applyView(view?: Viewport): void {
    const v = view ?? this.store.getOrFitView(this.getViewportRect());
    const world = this.svgEl.querySelector<SVGGElement>('#world');
    if (world) {
      world.setAttribute('transform', `translate(${v.x} ${v.y}) scale(${v.k})`);
    }
    this.svgEl.style.backgroundSize = `${24 * v.k}px ${24 * v.k}px`;
    this.svgEl.style.backgroundPosition = `${v.x}px ${v.y}px`;
    // The star layers follow a pan by differing amounts, which gives them depth
    this.svgEl.parentElement?.style.setProperty('--pan-x', `${v.x}px`);
    this.svgEl.parentElement?.style.setProperty('--pan-y', `${v.y}px`);
    this.callbacks.onViewApplied();
  }

  flash(kind: 'in' | 'out', originX: number, originY: number): void {
    if (this.motion.prefersReducedMotion() || typeof this.svgEl.animate !== 'function') {
      return;
    }
    this.svgEl.style.transformOrigin = `${originX}px ${originY}px`;
    this.svgEl.animate(
      kind === 'in'
        ? [
            { opacity: 0, transform: 'scale(.8)' },
            { opacity: 1, transform: 'scale(1)' },
          ]
        : [
            { opacity: 0, transform: 'scale(1.08)' },
            { opacity: 1, transform: 'scale(1)' },
          ],
      { duration: 240, easing: 'ease-out' },
    );
  }

  zoomAtCenter(factor: number): void {
    const rect = this.svgEl.getBoundingClientRect();
    const view = this.store.getOrFitView(this.getViewportRect());
    const next = zoomViewportAt(view, rect.width / 2, rect.height / 2, factor);
    this.store.setView(next);
  }

  fitCurrentView(): void {
    const fitted = this.store.resetCurrentView(this.getViewportRect());
    this.applyView(fitted);
  }

  /** Moves only the dragged node and its connections, avoiding a full redraw on every pointer move. */
  /**
   * Highlights the pinned info badge without rebuilding the SVG. Replacing the badge under
   * the cursor makes the browser fire pointerover again, which loops and swallows clicks.
   */
  syncPinnedBadge(): void {
    for (const nodeEl of Array.from(this.svgEl.querySelectorAll<SVGElement>('.node'))) {
      const pinned = this.store.isNotePinned(nodeEl.dataset.id ?? '');
      nodeEl.querySelector('.info')?.classList.toggle('on', pinned);
    }
  }

  private previewNodePosition(nodeId: string, pos: Point): void {
    const nodeEl = this.svgEl.querySelector<SVGGElement>(`.node[data-id="${CSS.escape(nodeId)}"]`);
    if (nodeEl) {
      nodeEl.setAttribute('transform', `translate(${pos.x} ${pos.y})`);
    }

    const { layer } = this.store.getCurrentLayer();
    const nodeById = new Map<string, FlowNode>();
    for (const node of layer.nodes) {
      nodeById.set(node.id, node.id === nodeId ? { ...node, x: pos.x, y: pos.y } : node);
    }

    for (const edge of layer.edges) {
      if (edge.from !== nodeId && edge.to !== nodeId) continue;
      const fromNode = nodeById.get(edge.from);
      const toNode = nodeById.get(edge.to);
      if (!fromNode || !toNode) continue;

      const edgeEl = this.svgEl.querySelector<SVGGElement>(
        `.edge[data-id="${CSS.escape(edge.id)}"]`,
      );
      if (!edgeEl) continue;

      const hasReverse = layer.edges.some(
        (other) => other.from === edge.to && other.to === edge.from,
      );
      const geom = edgeGeometry(fromNode, toNode, hasReverse, this.registry, edge);
      const d = edgePath(geom);
      // Control points would be left behind by a moving step; the redraw afterwards restores them
      this.svgEl.querySelector(`.bends[data-id="${CSS.escape(edge.id)}"]`)?.remove();

      const hitPath = edgeEl.querySelector<SVGPathElement>('.hit');
      const linePath = edgeEl.querySelector<SVGPathElement>('.line');
      const labelEl = edgeEl.querySelector<SVGTextElement>('.elabel');
      hitPath?.setAttribute('d', d);
      linePath?.setAttribute('d', d);
      if (labelEl) {
        labelEl.setAttribute('x', String(geom.labelPos.x));
        labelEl.setAttribute('y', String(geom.labelPos.y));
      }
    }
  }

  /** Redraws one connection and its control points while its curve is being dragged. */
  private previewCurve(edgeId: string, curve: EdgeCurve): void {
    const edge = this.store.findConnection(edgeId);
    const from = edge && this.store.findStep(edge.from);
    const to = edge && this.store.findStep(edge.to);
    const edgeEl = this.svgEl.querySelector(`.edge[data-id="${CSS.escape(edgeId)}"]`);
    if (!edge || !from || !to || !edgeEl) return;

    const geom = edgeGeometry(from, to, false, this.registry, { ...edge, curve });
    const d = edgePath(geom);
    edgeEl.querySelector('.hit')?.setAttribute('d', d);
    edgeEl.querySelector('.line')?.setAttribute('d', d);
    const labelEl = edgeEl.querySelector('.elabel');
    labelEl?.setAttribute('x', String(geom.labelPos.x));
    labelEl?.setAttribute('y', String(geom.labelPos.y));
    const bends = this.svgEl.querySelector(`.bends[data-id="${CSS.escape(edgeId)}"]`);
    if (bends) bends.outerHTML = renderBendHandles(edgeId, geom);
  }

  /** Updates the temporary connection line and target highlight without redrawing the canvas. */
  private previewConnection(
    fromNodeId: string,
    toPoint: Point,
    hoverNodeId: string | null,
    fromSide?: NodeSide,
  ): void {
    const world = this.svgEl.querySelector<SVGGElement>('#world');
    const fromNode = this.store.findStep(fromNodeId);
    if (!world || !fromNode) return;

    const start = fromSide
      ? sidePoint(fromNode, fromSide, this.registry)
      : boundaryPoint(fromNode, toPoint.x, toPoint.y, this.registry);
    let tmp = world.querySelector<SVGPathElement>('path.tmp');
    if (!tmp) {
      tmp = document.createElementNS(SVG_NS, 'path');
      tmp.setAttribute('class', 'tmp');
      world.appendChild(tmp);
    }
    tmp.setAttribute('d', `M${start.x} ${start.y}L${toPoint.x} ${toPoint.y}`);

    for (const el of Array.from(this.svgEl.querySelectorAll('.node.target'))) {
      el.classList.remove('target');
    }
    if (hoverNodeId && hoverNodeId !== fromNodeId) {
      this.svgEl
        .querySelector(`.node[data-id="${CSS.escape(hoverNodeId)}"]`)
        ?.classList.add('target');
    }
  }

  private clearConnectionPreview(): void {
    this.svgEl.querySelector('path.tmp')?.remove();
    for (const el of Array.from(this.svgEl.querySelectorAll('.node.target'))) {
      el.classList.remove('target');
    }
  }

  private updateDropHighlight(targetNodeId: string | null): void {
    for (const el of Array.from(this.svgEl.querySelectorAll('.node.drop'))) {
      el.classList.remove('drop');
    }
    if (targetNodeId) {
      this.svgEl
        .querySelector(`.node[data-id="${CSS.escape(targetNodeId)}"]`)
        ?.classList.add('drop');
    }
  }

  private renderNodeSvg(node: FlowNode): string {
    const state = this.store.getState();
    const spec = this.registry.get(node.type);
    const { width, height } = spec.size;
    const hasChild = node.child !== null;
    const lines = wrapText(node.label || 'Untitled', spec.maxCharsPerLine, 3);
    const isSelected = state.selection?.kind === 'node' && state.selection.id === node.id;

    let out = `<g class="node t-${escapeHtml(spec.id)}${isSelected ? ' sel' : ''}" data-id="${escapeHtml(node.id)}" transform="translate(${node.x} ${node.y})">`;

    if (hasChild) {
      const shapeMarkup = spec.renderShapeSvg(spec.size);
      for (const offset of stackOffsets(node)) {
        out += `<g class="stack" transform="translate(${offset} ${offset})">${shapeMarkup}</g>`;
      }
    }

    out += `<g class="shape">${spec.renderShapeSvg(spec.size)}</g>`;
    out +=
      `<text class="label${node.label ? '' : ' empty'}" text-anchor="middle">` +
      lines
        .map(
          (line, idx) =>
            `<tspan x="0" y="${(idx - (lines.length - 1) / 2) * 16}">${escapeHtml(line)}</tspan>`,
        )
        .join('') +
      `</text>`;

    if (node.who) {
      const whoText = node.who.length > 28 ? `${node.who.slice(0, 27)}\u2026` : node.who;
      const { layer } = this.store.getCurrentLayer();
      const offset = ownerOffset(node, layer, whoText.length * 6.6, this.registry);
      out += `<text class="who" text-anchor="middle" x="0" y="${offset}">${escapeHtml(whoText)}</text>`;
    }

    if (hasNotes(node)) {
      const infoPos = spec.infoBadgePos(spec.size);
      const lockedHere = this.store.isNotePinned(node.id);
      const isProcess = noteStyleOf(node) === 'process';
      const icon = isProcess
        ? PROCESS_BADGE
        : '<circle r="10"/><text text-anchor="middle" y="1">i</text>';
      out += `<g class="info${isProcess ? ' process' : ''}${lockedHere ? ' on' : ''}" transform="translate(${infoPos.x} ${infoPos.y})">${icon}</g>`;
    }

    if (node.link !== null) {
      const linkPos = spec.linkBadgePos(spec.size);
      const names = this.store.getLayerNames(node.link);
      const tipText = names ? `Go to: ${names.join(' \u203a ')}` : 'Link target no longer exists';
      out += `<g class="lnk${names ? '' : ' bad'}" transform="translate(${linkPos.x} ${linkPos.y})"><title>${escapeHtml(tipText)}</title><circle r="10"/><text text-anchor="middle" y="1">\u2197</text></g>`;
    }

    if (hasChild && node.child) {
      const badgePos = spec.subflowBadgePos(spec.size);
      const count = node.child.nodes.length;
      const depth = subflowDepth(node);
      const summary = `${count} step${count === 1 ? '' : 's'}, ${depth} level${depth === 1 ? '' : 's'} deep`;
      out += `<g class="badge" transform="translate(${badgePos.x} ${badgePos.y})"><title>Open sub-flow (${summary})</title><rect x="-23" y="-10" width="46" height="20" rx="10"/><text text-anchor="middle" dominant-baseline="central" y="1">\u25b8 ${count}</text></g>`;
    }

    if (state.mode === 'edit') {
      const dots: Record<NodeSide, Point> = {
        top: { x: 0, y: -height / 2 },
        right: { x: width / 2, y: 0 },
        bottom: { x: 0, y: height / 2 },
        left: { x: -width / 2, y: 0 },
      };
      for (const side of NODE_SIDES) {
        const { x, y } = dots[side];
        out += `<circle class="handle" data-side="${side}" cx="${x}" cy="${y}" r="6.5"><title>Drag to connect from the ${side}</title></circle>`;
      }
    }

    return `${out}</g>`;
  }

  private getInteractionContext(): InteractionContext {
    const rect = this.svgEl.getBoundingClientRect();
    return {
      layer: this.store.getCurrentLayer().layer,
      view: this.store.getOrFitView(this.getViewportRect()),
      rectOrigin: { x: rect.left, y: rect.top },
      mode: this.store.getState().mode,
      registry: this.registry,
    };
  }

  private applyEffects(effects: readonly InteractionEffect[]): void {
    const state = this.store.getState();
    for (const effect of effects) {
      switch (effect.type) {
        case 'select':
          this.store.select(effect.selection);
          break;
        case 'beginUndoSnapshot':
          this.drag = this.store.beginEditSession();
          break;
        case 'previewNodePosition':
          this.previewNodePosition(effect.nodeId, effect.pos);
          break;
        case 'previewConnection':
          this.previewConnection(
            effect.fromNodeId,
            effect.toPoint,
            effect.hoverNodeId,
            effect.fromSide,
          );
          break;
        case 'clearConnectionPreview':
          this.clearConnectionPreview();
          break;
        case 'updateDropHighlight':
          this.updateDropHighlight(effect.targetNodeId);
          break;
        case 'commitMove':
          this.drag?.apply({
            type: 'MOVE_NODE',
            path: state.path,
            nodeId: effect.nodeId,
            x: effect.x,
            y: effect.y,
          });
          this.endDrag();
          break;
        case 'commitDropInto':
          if (this.drag) {
            this.store.dropNodeInto(effect.nodeId, effect.targetNodeId, this.drag);
          }
          this.endDrag();
          break;
        case 'commitAddEdge':
          this.store.dispatch({
            type: 'ADD_EDGE',
            path: state.path,
            from: effect.from,
            to: effect.to,
            ...(effect.fromSide && { fromSide: effect.fromSide }),
          });
          break;
        case 'previewCurve':
          this.previewCurve(effect.edgeId, effect.curve);
          break;
        case 'commitCurve':
          this.store.dispatch({
            type: 'SHAPE_EDGE',
            path: state.path,
            edgeId: effect.edgeId,
            curve: effect.curve,
          });
          break;
        case 'commitAddConnectedNode': {
          const result = this.store.addConnectedNode(effect.fromNodeId, effect, effect.fromSide);
          if (result.changed) {
            this.callbacks.onNodeCreated?.();
          }
          break;
        }
        case 'nodeClicked': {
          const { selection } = state;
          if (selection?.kind === 'node') this.callbacks.onNodeClicked?.(selection.id);
          break;
        }
        case 'updatePan':
          this.store.setView(effect.view);
          break;
        case 'showToast':
          this.toast.show(effect.message, effect.durationMs ?? 60_000);
          break;
        case 'hideToast':
          this.toast.hide();
          break;
        case 'renderCanvas':
          this.render();
          break;
      }
    }
  }

  private endDrag(): void {
    this.drag?.end();
    this.drag = null;
  }

  private startPointerTracking(): void {
    const onMove = (moveEv: PointerEvent) => {
      const next = transitionInteraction(
        this.interaction,
        { type: 'pointer-move', client: { x: moveEv.clientX, y: moveEv.clientY } },
        this.getInteractionContext(),
      );
      this.interaction = next.state;
      this.applyEffects(next.effects);
    };

    const onUp = (upEv: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      const next = transitionInteraction(
        this.interaction,
        { type: 'pointer-up', client: { x: upEv.clientX, y: upEv.clientY } },
        this.getInteractionContext(),
      );
      this.interaction = next.state;
      this.applyEffects(next.effects);
    };

    const onCancel = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      const next = transitionInteraction(
        this.interaction,
        { type: 'cancel' },
        this.getInteractionContext(),
      );
      this.interaction = next.state;
      this.endDrag();
      this.applyEffects(next.effects);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  private bindEvents(): void {
    this.svgEl.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (!target) return;

      const nodeEl = target.closest<HTMLElement>('.node');
      const edgeEl = target.closest<HTMLElement>('.edge');

      if (nodeEl?.dataset.id && target.closest('.badge')) {
        this.callbacks.onEnterNode(nodeEl.dataset.id);
        return;
      }
      if (nodeEl?.dataset.id && target.closest('.lnk')) {
        this.callbacks.onFollowLink(nodeEl.dataset.id);
        return;
      }
      if (nodeEl?.dataset.id && target.closest('.info')) {
        this.store.toggleNote(nodeEl.dataset.id);
        return;
      }

      this.store.previewNote(null);

      const client: Point = { x: event.clientX, y: event.clientY };

      const bendEl = target.closest<SVGElement>('.bend');
      const bendId = bendEl?.closest<SVGElement>('.bends')?.dataset.id;
      if (bendEl && bendId) {
        const end = bendEl.dataset.end === 'to' ? 'to' : 'from';
        const next = transitionInteraction(
          IDLE_INTERACTION,
          { type: 'bend-down', edgeId: bendId, end, client },
          this.getInteractionContext(),
        );
        this.interaction = next.state;
        if (this.interaction.kind !== 'idle') {
          this.startPointerTracking();
        }
        return;
      }

      const handleEl = target.closest<SVGElement>('.handle');
      if (nodeEl?.dataset.id && handleEl) {
        const fromSide = NODE_SIDES.find((side) => side === handleEl.dataset.side);
        const next = transitionInteraction(
          IDLE_INTERACTION,
          {
            type: 'handle-down',
            fromNodeId: nodeEl.dataset.id,
            ...(fromSide && { fromSide }),
            client,
          },
          this.getInteractionContext(),
        );
        this.interaction = next.state;
        this.applyEffects(next.effects);
        if (this.interaction.kind !== 'idle') {
          this.startPointerTracking();
        }
        return;
      }

      if (nodeEl?.dataset.id) {
        const next = transitionInteraction(
          IDLE_INTERACTION,
          { type: 'node-down', nodeId: nodeEl.dataset.id, client },
          this.getInteractionContext(),
        );
        this.interaction = next.state;
        this.applyEffects(next.effects);
        if (this.interaction.kind !== 'idle') {
          this.startPointerTracking();
        }
        return;
      }

      if (edgeEl?.dataset.id) {
        this.store.select({ kind: 'edge', id: edgeEl.dataset.id });
        return;
      }

      const next = transitionInteraction(
        IDLE_INTERACTION,
        { type: 'canvas-down', client },
        this.getInteractionContext(),
      );
      this.interaction = next.state;
      this.applyEffects(next.effects);
      this.startPointerTracking();
    });

    this.svgEl.addEventListener('pointerover', (event) => {
      if (event.pointerType === 'touch') return;
      const infoEl = (event.target as Element | null)?.closest('.info');
      const nodeEl = infoEl?.closest<HTMLElement>('.node');
      if (nodeEl?.dataset.id && !this.store.isNotePinned(nodeEl.dataset.id)) {
        this.store.previewNote(nodeEl.dataset.id);
      }
    });

    this.svgEl.addEventListener('pointerout', (event) => {
      if ((event.target as Element | null)?.closest('.info')) {
        this.store.previewNote(null);
      }
    });

    this.svgEl.addEventListener('dblclick', (event) => {
      const target = event.target as Element | null;
      const bendId = target?.closest('.bend')?.closest<SVGElement>('.bends')?.dataset.id;
      if (bendId) {
        // Chosen sides bend a line too, so both go back to automatic along with the curve
        this.store.dispatch({
          type: 'SHAPE_EDGE',
          path: this.store.getState().path,
          edgeId: bendId,
          fromSide: null,
          toSide: null,
          curve: null,
        });
        return;
      }
      const nodeEl = target?.closest<HTMLElement>('.node');
      if (nodeEl?.dataset.id) {
        this.callbacks.onEnterNode(nodeEl.dataset.id);
        return;
      }
      if (this.store.getState().mode !== 'edit' || target?.closest('.edge, .bends')) {
        return;
      }
      const rect = this.svgEl.getBoundingClientRect();
      const view = this.store.getOrFitView(this.getViewportRect());
      const world = screenToWorld(event.clientX, event.clientY, rect.left, rect.top, view);
      const result = this.store.addNodeAt(world);
      if (result.changed) {
        this.callbacks.onNodeCreated?.();
      }
    });

    this.svgEl.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const rect = this.svgEl.getBoundingClientRect();
        const view = this.store.getOrFitView(this.getViewportRect());
        const next = zoomViewportAt(
          view,
          event.clientX - rect.left,
          event.clientY - rect.top,
          Math.exp(-event.deltaY * 0.0015),
        );
        this.store.setView(next);
      },
      { passive: false },
    );
  }
}
