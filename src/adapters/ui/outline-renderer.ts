import type { DialogPort } from '../../application/ports.js';
import type { AppStore } from '../../application/store.js';
import { findNode, getLayerAt, isSamePath } from '../../domain/tree.js';
import type { Layer, LayerPath } from '../../domain/types.js';
import { escapeHtml } from './dom-utils.js';

export class OutlineRenderer {
  private readonly listEl: HTMLElement;
  private readonly store: AppStore;
  private readonly dialog: DialogPort;
  private readonly onNavigate: (path: LayerPath) => void;

  constructor(
    listEl: HTMLElement,
    store: AppStore,
    dialog: DialogPort,
    onNavigate: (path: LayerPath) => void,
  ) {
    this.listEl = listEl;
    this.store = store;
    this.dialog = dialog;
    this.onNavigate = onNavigate;

    this.listEl.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      if (!target) return;

      const toggleBtn = target.closest<HTMLElement>('[data-toggle-layer]');
      if (toggleBtn?.dataset.toggleLayer) {
        this.store.toggleCollapsedLayer(toggleBtn.dataset.toggleLayer);
        return;
      }

      const renameBtn = target.closest<HTMLElement>('[data-rename-layer]');
      if (renameBtn?.dataset.renameLayer) {
        void this.handleRename(JSON.parse(renameBtn.dataset.renameLayer) as LayerPath);
        return;
      }

      const pathBtn = target.closest<HTMLElement>('[data-path]');
      if (pathBtn?.dataset.path) {
        this.onNavigate(JSON.parse(pathBtn.dataset.path) as LayerPath);
      }
    });
  }

  render(): void {
    const state = this.store.getState();
    let html = '';

    const walk = (layer: Layer, path: LayerPath, title: string, depth: number): void => {
      const key = JSON.stringify(path);
      const hasChildren = layer.nodes.some((node) => node.child !== null);
      const closed = Boolean(state.collapsedLayers[key]);
      const isCurrent = isSamePath(path, state.path);
      const safeTitle = escapeHtml(title || 'Untitled');

      html +=
        `<li><div class="tree-row${isCurrent ? ' current' : ''}" style="--d:${depth}">` +
        `<button type="button" class="tree-toggle" data-toggle-layer="${escapeHtml(key)}" ` +
        `aria-label="${closed ? 'Expand' : 'Collapse'} ${safeTitle}" aria-expanded="${!closed}"` +
        `${hasChildren ? '' : ' disabled'}>${closed ? '\u25b8' : '\u25be'}</button>` +
        `<button type="button" class="tree-name" data-path="${escapeHtml(key)}"${isCurrent ? ' aria-current="true"' : ''}>` +
        `<span class="lv">L${depth + 1}</span>` +
        `<span class="nm">${safeTitle}</span>` +
        `<span class="ct">${layer.nodes.length}</span></button>` +
        (state.mode === 'edit'
          ? `<button type="button" class="tree-rename" data-rename-layer="${escapeHtml(key)}" title="Rename" aria-label="Rename ${safeTitle}">\u270e</button>`
          : '') +
        `</div></li>`;

      if (!closed) {
        for (const node of layer.nodes) {
          if (node.child !== null) {
            walk(node.child, [...path, node.id], node.label, depth + 1);
          }
        }
      }
    };

    walk(state.doc.root, [], state.doc.title, 0);
    this.listEl.innerHTML = html;
  }

  private async handleRename(path: LayerPath): Promise<void> {
    const state = this.store.getState();
    if (state.mode !== 'edit') return;

    let currentName = state.doc.title;
    if (path.length > 0) {
      const parentCtx = getLayerAt(state.doc, path.slice(0, -1));
      const targetId = path[path.length - 1];
      const node = parentCtx && targetId ? findNode(parentCtx.layer, targetId) : undefined;
      if (!node) return;
      currentName = node.label;
    }

    const nextName = await this.dialog.prompt({
      title: path.length > 0 ? 'Rename flowchart step / layer' : 'Rename root flowchart',
      defaultValue: currentName,
      requiredError: 'Name cannot be empty.',
    });
    if (nextName === null || nextName === currentName) return;

    this.store.dispatch({ type: 'RENAME_LAYER', path, name: nextName });
  }
}
