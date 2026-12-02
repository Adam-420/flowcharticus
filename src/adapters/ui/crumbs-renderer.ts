import type { ChartQueries } from '../../application/inbound-ports.js';
import type { LayerPath } from '../../domain/types.js';
import { escapeHtml } from './dom-utils.js';

/** What this needs of the application. */
type CrumbsStore = Pick<ChartQueries, 'getState' | 'getCurrentLayer'>;

export class CrumbsRenderer {
  private readonly container: HTMLElement;
  private readonly store: CrumbsStore;
  private readonly onNavigate: (path: LayerPath) => void;
  private readonly onBack: () => void;
  private readonly onUp: () => void;

  constructor(
    container: HTMLElement,
    store: CrumbsStore,
    callbacks: {
      readonly onNavigate: (path: LayerPath) => void;
      readonly onBack: () => void;
      readonly onUp: () => void;
    },
  ) {
    this.container = container;
    this.store = store;
    this.onNavigate = callbacks.onNavigate;
    this.onBack = callbacks.onBack;
    this.onUp = callbacks.onUp;

    this.container.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (target.closest('#back')) {
        this.onBack();
        return;
      }
      if (target.closest('#up')) {
        this.onUp();
        return;
      }
      const depthBtn = target.closest<HTMLElement>('[data-depth]');
      if (depthBtn?.dataset.depth !== undefined) {
        const depth = Number(depthBtn.dataset.depth);
        this.onNavigate(this.store.getState().path.slice(0, depth));
      }
    });
  }

  render(): void {
    const state = this.store.getState();
    const { parents } = this.store.getCurrentLayer();

    let html =
      `<button type="button" class="crumb${parents.length ? '' : ' on'}" data-depth="0">` +
      `<span class="lv">L1</span>${escapeHtml(state.doc.title)}</button>`;

    parents.forEach((node, index) => {
      const isLast = index === parents.length - 1;
      html +=
        `<span class="sep" aria-hidden="true">\u203a</span>` +
        `<button type="button" class="crumb${isLast ? ' on' : ''}" data-depth="${index + 1}">` +
        `<span class="lv">L${index + 2}</span>${escapeHtml(node.label || 'Untitled')}</button>`;
    });

    if (state.navBack.length > 0) {
      html += `<button type="button" class="btn up" id="back" title="Back to where you followed a link from (Alt+Left)">\u2190 Back</button>`;
    }
    if (parents.length > 0) {
      html += `<button type="button" class="btn up" id="up" title="Back up one layer (Esc)">\u2191 Up one layer</button>`;
    }

    this.container.innerHTML = html;
  }
}
