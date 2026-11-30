import type { AppStore } from '../../application/store.js';
import { worldToScreen } from '../../domain/geometry.js';
import { defaultNodeRegistry, type NodeTypeRegistry } from '../../domain/node-registry.js';
import { findNode, pathKey } from '../../domain/tree.js';
import type { Point, Rect } from '../../domain/types.js';

function hasNoteText(note: string): boolean {
  return note.trim().length > 0;
}

function makeDiv(className: string, text: string): HTMLDivElement {
  const div = document.createElement('div');
  div.className = className;
  div.textContent = text;
  return div;
}

export class TooltipController {
  private readonly tipEl: HTMLElement;
  private readonly stageEl: HTMLElement;
  private readonly store: AppStore;
  private readonly registry: NodeTypeRegistry;
  private readonly getViewportRect: () => Rect;

  constructor(
    tipEl: HTMLElement,
    stageEl: HTMLElement,
    store: AppStore,
    getViewportRect: () => Rect,
    registry: NodeTypeRegistry = defaultNodeRegistry,
  ) {
    this.tipEl = tipEl;
    this.stageEl = stageEl;
    this.store = store;
    this.getViewportRect = getViewportRect;
    this.registry = registry;
    this.bindEvents();
  }

  render(): void {
    const state = this.store.getState();
    const tip = state.tooltip;
    if (!tip) {
      this.tipEl.hidden = true;
      this.tipEl.classList.remove('locked');
      return;
    }

    if (tip.layerKey !== pathKey(state.path)) {
      this.store.hideTooltip();
      return;
    }

    const node = findNode(this.store.getCurrentLayer().layer, tip.nodeId);
    if (!node || !hasNoteText(node.note)) {
      this.store.hideTooltip();
      return;
    }

    this.tipEl.classList.toggle('locked', tip.locked);
    this.tipEl.textContent = '';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tip-x';
    closeBtn.setAttribute('aria-label', 'Close notes');
    closeBtn.textContent = '\u2715';
    this.tipEl.appendChild(closeBtn);
    this.tipEl.appendChild(makeDiv('tip-h', node.label || 'Untitled'));
    if (node.who) {
      this.tipEl.appendChild(makeDiv('tip-who', node.who));
    }
    this.tipEl.appendChild(makeDiv('tip-note', node.note));

    this.position();
  }

  position(): void {
    const tip = this.store.getState().tooltip;
    if (!tip) {
      this.tipEl.hidden = true;
      return;
    }

    const anchor = this.getIconScreenPos();
    if (!anchor) {
      this.tipEl.hidden = true;
      return;
    }

    const margin = 4;
    this.tipEl.hidden = false;
    const stageW = this.stageEl.clientWidth;
    const stageH = this.stageEl.clientHeight;
    const tipW = this.tipEl.offsetWidth;
    const tipH = this.tipEl.offsetHeight;

    let left: number;
    let top: number;
    if (tip.offsetX !== null && tip.offsetY !== null) {
      left = anchor.x + tip.offsetX;
      top = anchor.y + tip.offsetY;
    } else {
      left = anchor.x + 16;
      top = anchor.y + 16;
      if (left + tipW > stageW - 8) left = anchor.x - 16 - tipW;
      if (top + tipH > stageH - 8) top = anchor.y - 16 - tipH;
    }

    this.tipEl.style.left = `${Math.max(margin, Math.min(left, stageW - tipW - margin))}px`;
    this.tipEl.style.top = `${Math.max(margin, Math.min(top, stageH - tipH - margin))}px`;
  }

  private getIconScreenPos(): Point | null {
    const tip = this.store.getState().tooltip;
    if (!tip) return null;
    const node = findNode(this.store.getCurrentLayer().layer, tip.nodeId);
    if (!node) return null;
    const spec = this.registry.get(node.type);
    const badgePos = spec.infoBadgePos(spec.size);
    const view = this.store.getOrFitView(this.getViewportRect());
    return worldToScreen(node.x + badgePos.x, node.y + badgePos.y, view);
  }

  private bindEvents(): void {
    this.tipEl.addEventListener('click', (event) => {
      if ((event.target as Element | null)?.closest('.tip-x')) {
        this.store.hideTooltip();
      }
    });

    this.tipEl.addEventListener('pointerdown', (event) => {
      const tip = this.store.getState().tooltip;
      if (
        !tip?.locked ||
        event.button !== 0 ||
        (event.target as Element | null)?.closest('.tip-x')
      ) {
        return;
      }
      const rect = this.tipEl.getBoundingClientRect();
      if (
        event.clientX - rect.left > this.tipEl.clientWidth + 1 ||
        event.clientY - rect.top > this.tipEl.clientHeight + 1
      ) {
        return;
      }

      event.preventDefault();
      const startX = event.clientX;
      const startY = event.clientY;
      const origLeft = Number.parseFloat(this.tipEl.style.left) || 0;
      const origTop = Number.parseFloat(this.tipEl.style.top) || 0;
      const margin = 4;

      this.tipEl.classList.add('dragging');

      const onMove = (moveEv: PointerEvent) => {
        const stageW = this.stageEl.clientWidth;
        const stageH = this.stageEl.clientHeight;
        const tipW = this.tipEl.offsetWidth;
        const tipH = this.tipEl.offsetHeight;
        const left = Math.max(
          margin,
          Math.min(origLeft + moveEv.clientX - startX, stageW - tipW - margin),
        );
        const top = Math.max(
          margin,
          Math.min(origTop + moveEv.clientY - startY, stageH - tipH - margin),
        );
        this.tipEl.style.left = `${left}px`;
        this.tipEl.style.top = `${top}px`;
        const anchor = this.getIconScreenPos();
        if (anchor) {
          this.store.setTooltipOffset(left - anchor.x, top - anchor.y);
        }
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        this.tipEl.classList.remove('dragging');
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }
}
