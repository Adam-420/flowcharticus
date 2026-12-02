import type {
  ChartQueries,
  NoteCard,
  NotesPort,
  ViewportPort,
} from '../../application/inbound-ports.js';
import { createProcessSections } from './process-notes-view.js';
import { findClearSpot, placeBeside, type ScreenBox } from '../../domain/card-placement.js';
import { worldToScreen } from '../../domain/geometry.js';
import type { NodeTypeRegistry } from '../../domain/node-registry.js';
import { hasNotes, noteStyleOf } from '../../domain/notes.js';
import { pathKey } from '../../domain/tree.js';
import type { FlowNode, Point, Rect, Viewport } from '../../domain/types.js';

const MARGIN = 4;
/** How many card-wide columns may be set aside when re-fitting the chart. */
const MAX_COLUMNS = 2;

/** One card on screen: a pinned note, or the preview under the cursor. */
interface ShownCard {
  readonly key: string;
  readonly node: FlowNode;
  readonly note: NoteCard | null;
  readonly el: HTMLElement;
}

function makeDiv(className: string, text: string): HTMLDivElement {
  const div = document.createElement('div');
  div.className = className;
  div.textContent = text;
  return div;
}

function createCard(node: FlowNode): HTMLElement {
  const el = document.createElement('div');
  el.className = 'tip';
  el.dataset.node = node.id;
  return el;
}

function fillCard(el: HTMLElement, node: FlowNode): void {
  // Rewritten only when the text changes, so a card keeps its scroll position
  const signature = JSON.stringify([node.label, node.who, node.note, node.noteStyle, node.process]);
  if (el.dataset.signature === signature) return;
  el.dataset.signature = signature;
  el.textContent = '';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'tip-x';
  closeBtn.setAttribute('aria-label', 'Close notes');
  closeBtn.textContent = '✕';
  el.appendChild(closeBtn);
  el.appendChild(makeDiv('tip-h', node.label || 'Untitled'));
  if (node.who) el.appendChild(makeDiv('tip-who', node.who));
  el.appendChild(
    noteStyleOf(node) === 'process' ? createProcessSections(node) : makeDiv('tip-note', node.note),
  );
}

/** What this needs of the application. */
type TooltipStore = Pick<ChartQueries, 'getState' | 'getCurrentLayer' | 'findStep'> &
  Pick<ViewportPort, 'getOrFitView' | 'setView' | 'fitWithin'> &
  Pick<NotesPort, 'getOpenNotes' | 'closeNote' | 'setNoteOffset'>;

/** Draws the note cards for the current layer and keeps them out of each other's way. */
export class TooltipController {
  private readonly hostEl: HTMLElement;
  private readonly stageEl: HTMLElement;
  private readonly store: TooltipStore;
  private readonly registry: NodeTypeRegistry;
  private readonly getViewportRect: () => Rect;

  private shown: ShownCard[] = [];
  /** Pinned cards already considered for room, so later panning is never overridden. */
  private settled = new Set<string>();
  /** Set while the chart is re-fitted to make room, with what to go back to. */
  private refit: { layerKey: string; before: Viewport; applied: Viewport } | null = null;

  constructor(
    hostEl: HTMLElement,
    stageEl: HTMLElement,
    store: TooltipStore,
    getViewportRect: () => Rect,
    registry: NodeTypeRegistry,
  ) {
    this.hostEl = hostEl;
    this.stageEl = stageEl;
    this.store = store;
    this.getViewportRect = getViewportRect;
    this.registry = registry;
    this.bindEvents();
  }

  render(): void {
    this.syncCards();
    const pinned = this.shown.filter((card) => card.note !== null);
    const newKeys = new Set(
      pinned.filter((card) => !this.settled.has(card.key)).map((card) => card.key),
    );
    this.settled = new Set(pinned.map((card) => card.key));

    if (pinned.length === 0) this.restoreView();
    const crowded = this.position();
    if (crowded.some((card) => newKeys.has(card.key))) this.makeRoom();
  }

  /** Lays the cards out. Returns the pinned ones for which no clear place was found. */
  position(): ShownCard[] {
    if (this.shown.length === 0) return [];
    const stage = { width: this.stageEl.clientWidth, height: this.stageEl.clientHeight };
    const taken: ScreenBox[] = this.store
      .getCurrentLayer()
      .layer.nodes.map((node) => this.toScreenBox(node));
    const crowded: ShownCard[] = [];
    const isDragged = (card: ShownCard): boolean => (card.note?.offsetX ?? null) !== null;

    // Cards the user has placed stay put, so the others have to avoid them
    const order = [...this.shown].sort((a, b) => Number(isDragged(b)) - Number(isDragged(a)));
    for (const card of order) {
      card.el.hidden = false;
      const size = { width: card.el.offsetWidth, height: card.el.offsetHeight };
      let spot: Point;
      if (card.note && card.note.offsetX !== null && card.note.offsetY !== null) {
        const anchor = this.badgePosition(card.node);
        spot = { x: anchor.x + card.note.offsetX, y: anchor.y + card.note.offsetY };
      } else {
        const target = this.toScreenBox(card.node);
        const clear = findClearSpot(target, taken, size, stage);
        if (!clear && card.note) crowded.push(card);
        spot = clear ?? placeBeside(target, size, stage);
      }
      const left = Math.max(MARGIN, Math.min(spot.x, stage.width - size.width - MARGIN));
      const top = Math.max(MARGIN, Math.min(spot.y, stage.height - size.height - MARGIN));
      card.el.style.left = `${left}px`;
      card.el.style.top = `${top}px`;
      taken.push({ left, top, right: left + size.width, bottom: top + size.height });
    }
    return crowded;
  }

  /** Creates, updates and removes card elements to match the store. */
  private syncCards(): void {
    const state = this.store.getState();
    const previous = new Map(this.shown.map((card) => [card.key, card.el]));
    const wanted: { nodeId: string; note: NoteCard | null }[] = this.store
      .getOpenNotes()
      .map((note) => ({ nodeId: note.nodeId, note }));
    const preview = state.preview;
    if (preview && !wanted.some((item) => item.nodeId === preview)) {
      wanted.push({ nodeId: preview, note: null });
    }

    this.shown = [];
    for (const { nodeId, note } of wanted) {
      const node = this.store.findStep(nodeId);
      if (!node || !hasNotes(node)) continue;
      const key = `${pathKey(state.path)}/${nodeId}`;
      const el = previous.get(key) ?? createCard(node);
      previous.delete(key);
      fillCard(el, node);
      el.classList.toggle('locked', note !== null);
      if (!el.isConnected) this.hostEl.appendChild(el);
      this.shown.push({ key, node, note, el });
    }
    for (const el of previous.values()) el.remove();
  }

  /** Re-fits the chart, leaving room at the side for cards that would otherwise cover something. */
  private makeRoom(): void {
    const stageW = this.stageEl.clientWidth;
    const cardW = Math.max(...this.shown.map((card) => card.el.offsetWidth));
    const layerKey = pathKey(this.store.getState().path);
    const before =
      this.refit?.layerKey === layerKey
        ? this.refit.before
        : this.store.getOrFitView(this.getViewportRect());

    for (let columns = 1; columns <= MAX_COLUMNS; columns++) {
      const width = stageW - columns * (cardW + 20);
      if (width < 200) return;
      const applied = this.store.fitWithin({ width, height: this.getViewportRect().height });
      this.refit = { layerKey, before, applied };
      this.store.setView(applied);
      if (this.position().length === 0) return;
    }
  }

  /** Puts the chart back, unless the user has since moved it or gone to another layer. */
  private restoreView(): void {
    const refit = this.refit;
    this.refit = null;
    if (!refit || refit.layerKey !== pathKey(this.store.getState().path)) return;
    if (this.store.getOrFitView(this.getViewportRect()) === refit.applied) {
      this.store.setView(refit.before);
    }
  }

  /** A step's outline on screen, including a sub-flow's stacked edge and the owner below. */
  private toScreenBox(node: FlowNode): ScreenBox {
    const { size } = this.registry.get(node.type);
    const view = this.store.getOrFitView(this.getViewportRect());
    const stack = node.child ? 12 : 0;
    const below = node.who ? 28 : stack;
    const start = worldToScreen(node.x - size.width / 2, node.y - size.height / 2, view);
    const end = worldToScreen(
      node.x + size.width / 2 + stack,
      node.y + size.height / 2 + below,
      view,
    );
    return { left: start.x, top: start.y, right: end.x, bottom: end.y };
  }

  private badgePosition(node: FlowNode): Point {
    const spec = this.registry.get(node.type);
    const badge = spec.infoBadgePos(spec.size);
    const view = this.store.getOrFitView(this.getViewportRect());
    return worldToScreen(node.x + badge.x, node.y + badge.y, view);
  }

  private bindEvents(): void {
    this.hostEl.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      const nodeId = target?.closest<HTMLElement>('.tip')?.dataset.node;
      if (nodeId && target?.closest('.tip-x')) {
        this.store.closeNote(nodeId);
      }
    });

    this.hostEl.addEventListener('pointerdown', (event) => {
      const target = event.target as Element | null;
      const el = target?.closest<HTMLElement>('.tip.locked');
      const nodeId = el?.dataset.node;
      if (!el || !nodeId || event.button !== 0 || target?.closest('.tip-x')) return;
      const rect = el.getBoundingClientRect();
      if (
        event.clientX - rect.left > el.clientWidth + 1 ||
        event.clientY - rect.top > el.clientHeight + 1
      ) {
        return;
      }

      event.preventDefault();
      const startX = event.clientX;
      const startY = event.clientY;
      const origLeft = Number.parseFloat(el.style.left) || 0;
      const origTop = Number.parseFloat(el.style.top) || 0;
      el.classList.add('dragging');

      const onMove = (moveEv: PointerEvent) => {
        const node = this.store.findStep(nodeId);
        if (!node) return;
        const maxLeft = this.stageEl.clientWidth - el.offsetWidth - MARGIN;
        const maxTop = this.stageEl.clientHeight - el.offsetHeight - MARGIN;
        const left = Math.max(MARGIN, Math.min(origLeft + moveEv.clientX - startX, maxLeft));
        const top = Math.max(MARGIN, Math.min(origTop + moveEv.clientY - startY, maxTop));
        const anchor = this.badgePosition(node);
        this.store.setNoteOffset(nodeId, left - anchor.x, top - anchor.y);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        el.classList.remove('dragging');
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }
}
