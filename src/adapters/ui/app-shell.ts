import type {
  ClipboardPort,
  ClockPort,
  FileTransferPort,
  MotionPreferencePort,
  StoragePort,
} from '../../application/ports.js';
import type { AppStore, StoreChangeTopic } from '../../application/store.js';
import { screenToWorld } from '../../domain/geometry.js';
import { canRedo, canUndo } from '../../domain/history.js';
import { defaultNodeRegistry, type NodeTypeRegistry } from '../../domain/node-registry.js';
import { findNode } from '../../domain/tree.js';
import type { AppMode, IdGenerator, LayerPath, NodeTypeId } from '../../domain/types.js';
import { CanvasRenderer } from './canvas-renderer.js';
import { CrumbsRenderer } from './crumbs-renderer.js';
import {
  BrowserDialogAdapter,
  LayerPickerController,
  SaveLoadDialogController,
} from './dialog-adapter.js';
import { escapeHtml, requireElement } from './dom-utils.js';
import { OutlineRenderer } from './outline-renderer.js';
import { SideRenderer } from './side-renderer.js';
import { ToastController } from './toast.js';
import { TooltipController } from './tooltip-controller.js';

export interface AppShellDeps {
  readonly doc: Document;
  readonly store: AppStore;
  readonly storage: StoragePort;
  readonly ids: IdGenerator;
  readonly clock: ClockPort;
  readonly clipboard: ClipboardPort;
  readonly fileTransfer: FileTransferPort;
  readonly motion: MotionPreferencePort;
  readonly registry?: NodeTypeRegistry;
}

export class AppShell {
  private readonly doc: Document;
  private readonly store: AppStore;
  private readonly storage: StoragePort;
  private readonly motion: MotionPreferencePort;
  private readonly registry: NodeTypeRegistry;

  private readonly dialog: BrowserDialogAdapter;
  private readonly toast: ToastController;
  private readonly canvas: CanvasRenderer;
  private readonly outline: OutlineRenderer;
  private readonly crumbs: CrumbsRenderer;
  private readonly side: SideRenderer;
  private readonly tooltip: TooltipController;
  private readonly saveLoadDialog: SaveLoadDialogController;
  private readonly layerPicker: LayerPickerController;

  private readonly titleInput: HTMLInputElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly editModeBtn: HTMLButtonElement;
  private readonly presentModeBtn: HTMLButtonElement;
  private readonly themeBtn: HTMLButtonElement;
  private readonly mediaQuery: MediaQueryList | null;

  constructor(deps: AppShellDeps) {
    this.doc = deps.doc;
    this.store = deps.store;
    this.storage = deps.storage;
    this.motion = deps.motion;
    this.registry = deps.registry ?? defaultNodeRegistry;
    // Applied first because hidden panels change the size of the canvas
    this.applySavedPreferences();

    this.titleInput = requireElement<HTMLInputElement>(this.doc, 'title');
    this.undoBtn = requireElement<HTMLButtonElement>(this.doc, 'undo');
    this.redoBtn = requireElement<HTMLButtonElement>(this.doc, 'redo');
    this.editModeBtn = requireElement<HTMLButtonElement>(this.doc, 'm-edit');
    this.presentModeBtn = requireElement<HTMLButtonElement>(this.doc, 'm-present');
    this.themeBtn = requireElement<HTMLButtonElement>(this.doc, 'theme');
    this.mediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

    this.dialog = new BrowserDialogAdapter(this.doc);
    this.toast = new ToastController(
      requireElement<HTMLElement>(this.doc, 'toast'),
      this.store,
      deps.clock,
    );

    const svgEl = requireElement<SVGSVGElement>(this.doc, 'svg');
    const stageEl = requireElement<HTMLElement>(this.doc, 'stage');
    const tipEl = requireElement<HTMLElement>(this.doc, 'tip');

    this.canvas = new CanvasRenderer(
      svgEl,
      this.store,
      this.toast,
      this.motion,
      {
        onEnterNode: (nodeId) => this.handleEnterNode(nodeId),
        onFollowLink: (nodeId) => this.store.followLink(nodeId),
        onViewApplied: () => this.tooltip.position(),
        onNodeCreated: () => this.focusLabelField(),
      },
      this.registry,
    );

    this.tooltip = new TooltipController(
      tipEl,
      stageEl,
      this.store,
      () => this.canvas.getViewportRect(),
      this.registry,
    );

    this.outline = new OutlineRenderer(
      requireElement<HTMLElement>(this.doc, 'outline'),
      this.store,
      this.dialog,
      (path) => this.handleNavigate(path),
    );

    this.crumbs = new CrumbsRenderer(requireElement<HTMLElement>(this.doc, 'crumbs'), this.store, {
      onNavigate: (path) => this.handleNavigate(path),
      onBack: () => {
        this.store.navigateBack();
      },
      onUp: () => this.handleNavigateUp(),
    });

    this.layerPicker = new LayerPickerController(this.doc, this.store);

    this.side = new SideRenderer(
      requireElement<HTMLElement>(this.doc, 'side'),
      this.store,
      {
        onEnterNode: (nodeId) => this.handleEnterNode(nodeId),
        onOpenLinkPicker: () => this.layerPicker.open(),
        onFollowLink: (nodeId) => this.store.followLink(nodeId),
      },
      this.registry,
    );

    this.saveLoadDialog = new SaveLoadDialogController({
      doc: this.doc,
      store: this.store,
      ids: deps.ids,
      clipboard: deps.clipboard,
      fileTransfer: deps.fileTransfer,
      dialog: this.dialog,
      onFitView: () => this.canvas.fitCurrentView(),
    });

    this.renderToolbarFromRegistry();
    this.bindControls();
    this.bindKeyboardShortcuts();
    this.bindStoreSubscriptions();
    this.syncPanelButtons();
    this.syncThemeButton();
    this.runSplashAnimation();
  }

  async start(): Promise<void> {
    this.store.setMode('present');
    await this.store.bootstrap();
    this.renderAll();
    requestAnimationFrame(() => {
      this.canvas.fitCurrentView();
    });
  }

  renderAll(): void {
    this.syncModeAttributes();
    this.outline.render();
    this.crumbs.render();
    this.canvas.render();
    this.side.render();
    this.tooltip.render();
    this.syncHistoryButtons();
    this.syncTitleInput();
  }

  private applySavedPreferences(): void {
    const { dataset } = this.doc.documentElement;
    const theme = this.storage.loadTheme?.();
    if (theme) dataset.theme = theme;
    const panels = this.storage.loadPanelPrefs?.();
    if (panels?.outline === false) dataset.outline = 'off';
    if (panels?.side === false) dataset.side = 'off';
  }

  private renderToolbarFromRegistry(): void {
    const toolbar = requireElement<HTMLElement>(this.doc, 'toolbar');
    const buttons = this.registry
      .list()
      .map(
        (spec) =>
          `<button type="button" class="tool" data-add="${escapeHtml(spec.id)}">` +
          `<svg width="26" height="16" viewBox="0 0 26 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">${spec.toolbarIconSvg}</svg>` +
          `${escapeHtml(spec.toolbarLabel)}</button>`,
      )
      .join('');
    toolbar.innerHTML = `<span class="lbl">Add</span>${buttons}`;
  }

  private bindStoreSubscriptions(): void {
    this.store.subscribe((topics: ReadonlySet<StoreChangeTopic>) => {
      if (topics.has('mode')) {
        this.renderAll();
        if (this.store.getState().mode === 'present') {
          this.canvas.fitCurrentView();
        }
        return;
      }

      if (topics.has('doc') || topics.has('navigation')) {
        this.outline.render();
        this.crumbs.render();
        this.canvas.render();
        this.syncHistoryButtons();
        this.syncTitleInput();
        // Avoid tearing down the sidebar while the user is actively typing inside it
        if (!this.isTypingInSide()) {
          this.side.render();
        }
        this.tooltip.render();
        return;
      }

      if (topics.has('outline')) {
        this.outline.render();
      }
      if (topics.has('selection')) {
        this.canvas.render();
        this.side.render();
      }
      if (topics.has('view')) {
        this.canvas.applyView();
      }
      if (topics.has('tooltip')) {
        this.tooltip.render();
        this.canvas.render();
      }
    });
  }

  private isTypingInSide(): boolean {
    const active = this.doc.activeElement;
    const side = this.doc.getElementById('side');
    return Boolean(active && side?.contains(active) && active.matches('input,textarea,select'));
  }

  private focusLabelField(): void {
    const labelEl = this.doc.getElementById('f-label') as HTMLTextAreaElement | null;
    if (labelEl) {
      labelEl.focus();
      labelEl.select();
    }
  }

  private handleEnterNode(nodeId: string): void {
    const { layer } = this.store.getCurrentLayer();
    const node = findNode(layer, nodeId);
    const view = this.store.getOrFitView(this.canvas.getViewportRect());
    const originX = node ? view.x + node.x * view.k : this.canvas.getViewportRect().width / 2;
    const originY = node ? view.y + node.y * view.k : this.canvas.getViewportRect().height / 2;

    const result = this.store.enterNode(nodeId);
    if (result.entered) {
      this.canvas.flash('in', originX, originY);
    }
  }

  private handleNavigate(path: LayerPath): void {
    const result = this.store.navigateTo(path);
    if (result.moved && result.direction === 'out') {
      const rect = this.canvas.getViewportRect();
      this.canvas.flash('out', rect.width / 2, rect.height / 2);
    }
  }

  private handleNavigateUp(): void {
    const moved = this.store.navigateUp();
    if (moved) {
      const rect = this.canvas.getViewportRect();
      this.canvas.flash('out', rect.width / 2, rect.height / 2);
    }
  }

  private addNodeAtCenter(nodeType: NodeTypeId): void {
    if (this.store.getState().mode !== 'edit') return;
    const svg = requireElement<SVGSVGElement>(this.doc, 'svg');
    const rect = svg.getBoundingClientRect();
    const view = this.store.getOrFitView(this.canvas.getViewportRect());
    const centerWorld = screenToWorld(
      rect.left + rect.width / 2,
      rect.top + (rect.height - 90) / 2,
      rect.left,
      rect.top,
      view,
    );
    const spot = this.store.findNonOverlappingSpot(centerWorld);
    const result = this.store.dispatch({
      type: 'ADD_NODE',
      path: this.store.getState().path,
      nodeType,
      x: spot.x,
      y: spot.y,
    });
    if (result.changed) {
      this.focusLabelField();
    }
  }

  private bindControls(): void {
    requireElement(this.doc, 'toolbar').addEventListener('click', (event) => {
      const btn = (event.target as Element | null)?.closest<HTMLElement>('[data-add]');
      if (btn?.dataset.add) {
        this.addNodeAtCenter(btn.dataset.add);
      }
    });

    requireElement(this.doc, 'z-in').addEventListener('click', () =>
      this.canvas.zoomAtCenter(1.25),
    );
    requireElement(this.doc, 'z-out').addEventListener('click', () =>
      this.canvas.zoomAtCenter(0.8),
    );
    requireElement(this.doc, 'z-fit').addEventListener('click', () => this.canvas.fitCurrentView());

    requireElement(this.doc, 'logo').addEventListener('click', () => {
      if (this.store.getState().path.length > 0) {
        this.handleNavigate([]);
      } else {
        this.canvas.fitCurrentView();
      }
    });

    requireElement(this.doc, 'add-parent').addEventListener('click', async () => {
      if (this.store.getState().mode !== 'edit') return;
      const title = await this.dialog.prompt({
        title: 'Name for the new top-level flowchart',
        defaultValue: 'New top layer',
        requiredError: 'A layer name is required.',
      });
      if (title === null) return;
      this.store.dispatch({ type: 'WRAP_IN_PARENT_LAYER', title });
      requestAnimationFrame(() => this.canvas.fitCurrentView());
      this.store.emitToast('New parent layer created; original chart preserved inside its node');
    });

    this.undoBtn.addEventListener('click', () => this.store.undo());
    this.redoBtn.addEventListener('click', () => this.store.redo());

    this.editModeBtn.addEventListener('click', () => this.setMode('edit'));
    this.presentModeBtn.addEventListener('click', () => this.setMode('present'));

    this.titleInput.addEventListener('focus', () => this.store.beginTextEdit());
    this.titleInput.addEventListener('input', () => {
      this.store.dispatch(
        { type: 'SET_TITLE', title: this.titleInput.value },
        { recordUndo: false, saveMode: 'debounced' },
      );
    });
    this.titleInput.addEventListener('blur', () => this.store.commitTextEdit());
    this.titleInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        this.titleInput.blur();
      }
    });

    requireElement(this.doc, 'tg-outline').addEventListener('click', () =>
      this.togglePanel('outline'),
    );
    requireElement(this.doc, 'tg-side').addEventListener('click', () => this.togglePanel('side'));

    this.themeBtn.addEventListener('click', () => {
      const next = this.effectiveTheme() === 'dark' ? 'light' : 'dark';
      this.doc.documentElement.dataset.theme = next;
      this.storage.saveTheme?.(next);
      this.syncThemeButton();
    });

    this.mediaQuery?.addEventListener?.('change', () => this.syncThemeButton());

    window.addEventListener('pagehide', () => this.store.flushSave());
    window.addEventListener('resize', () => this.canvas.applyView());
  }

  private bindKeyboardShortcuts(): void {
    window.addEventListener('keydown', (event) => {
      const target = event.target as Element | null;
      const typing = Boolean(target?.matches('input,textarea,select'));

      if (this.dialog.isOpen()) {
        if (event.key === 'Escape') this.dialog.closeIfOpen();
        return;
      }
      if (this.saveLoadDialog.isOpen()) {
        if (event.key === 'Escape') this.saveLoadDialog.close();
        return;
      }
      if (this.layerPicker.isOpen()) {
        if (event.key === 'Escape') this.layerPicker.close();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && !typing) {
        const key = event.key.toLowerCase();
        if (key === 'z') {
          event.preventDefault();
          if (event.shiftKey) this.store.redo();
          else this.store.undo();
        } else if (key === 'y') {
          event.preventDefault();
          this.store.redo();
        }
        return;
      }

      if (typing) {
        if (event.key === 'Escape') (target as HTMLElement).blur();
        return;
      }

      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        this.store.navigateBack();
        return;
      }
      if (!event.altKey && event.key === '[') {
        this.togglePanel('outline');
        return;
      }
      if (!event.altKey && event.key === ']') {
        this.togglePanel('side');
        return;
      }

      const state = this.store.getState();
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (state.mode === 'edit' && state.selection) {
          event.preventDefault();
          this.store.dispatch({
            type: 'DELETE_SELECTION',
            path: state.path,
            selection: state.selection,
          });
        }
      } else if (event.key === 'Enter') {
        if (state.selection?.kind === 'node' && !target?.closest('button')) {
          this.handleEnterNode(state.selection.id);
        }
      } else if (event.key === 'Escape') {
        if (state.tooltip) {
          this.store.hideTooltip();
        } else if (state.selection) {
          this.store.select(null);
        } else {
          this.handleNavigateUp();
        }
      }
    });
  }

  private setMode(mode: AppMode): void {
    this.store.setMode(mode);
  }

  private syncModeAttributes(): void {
    const mode = this.store.getState().mode;
    this.doc.body.dataset.mode = mode;
    this.editModeBtn.setAttribute('aria-pressed', String(mode === 'edit'));
    this.presentModeBtn.setAttribute('aria-pressed', String(mode === 'present'));
  }

  private syncHistoryButtons(): void {
    const { history } = this.store.getState();
    this.undoBtn.disabled = !canUndo(history);
    this.redoBtn.disabled = !canRedo(history);
  }

  private syncTitleInput(): void {
    const state = this.store.getState();
    if (this.doc.activeElement !== this.titleInput) {
      this.titleInput.value = state.doc.title;
    }
    this.titleInput.readOnly = state.mode !== 'edit';
  }

  private isPanelOn(which: 'outline' | 'side'): boolean {
    return this.doc.documentElement.dataset[which] !== 'off';
  }

  private syncPanelButtons(): void {
    const specs: readonly (readonly ['outline' | 'side', string, string, string])[] = [
      ['outline', 'tg-outline', 'layers', '['],
      ['side', 'tg-side', 'details', ']'],
    ];
    for (const [which, id, label, key] of specs) {
      const btn = requireElement<HTMLButtonElement>(this.doc, id);
      const on = this.isPanelOn(which);
      btn.setAttribute('aria-pressed', String(on));
      btn.title = `${on ? 'Hide' : 'Show'} the ${label} panel ( ${key} )`;
    }
  }

  private togglePanel(which: 'outline' | 'side'): void {
    const ds = this.doc.documentElement.dataset;
    if (ds[which] === 'off') {
      delete ds[which];
    } else {
      ds[which] = 'off';
    }
    this.storage.savePanelPrefs?.({
      outline: this.isPanelOn('outline'),
      side: this.isPanelOn('side'),
    });
    this.syncPanelButtons();
    this.store.hideTooltip();
    requestAnimationFrame(() => {
      this.store.clearAllViews();
      this.canvas.applyView();
    });
  }

  private effectiveTheme(): 'light' | 'dark' {
    const explicit = this.doc.documentElement.dataset.theme;
    if (explicit === 'light' || explicit === 'dark') return explicit;
    return this.mediaQuery?.matches ? 'dark' : 'light';
  }

  private syncThemeButton(): void {
    const current = this.effectiveTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    this.themeBtn.textContent = current === 'dark' ? '\u2600 Light' : '\u263e Dark';
    this.themeBtn.title = `Switch to ${next} theme`;
    this.themeBtn.setAttribute('aria-label', this.themeBtn.title);
  }

  private runSplashAnimation(): void {
    const splash = this.doc.getElementById('splash');
    if (!splash) return;
    if (this.motion.prefersReducedMotion()) {
      splash.remove();
      return;
    }
    let finished = false;
    const dismiss = () => {
      if (finished) return;
      finished = true;
      splash.classList.add('out');
      window.setTimeout(() => {
        if (splash.parentNode) splash.remove();
      }, 550);
    };
    window.setTimeout(dismiss, 2100);
    splash.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', dismiss, { once: true });
  }
}
