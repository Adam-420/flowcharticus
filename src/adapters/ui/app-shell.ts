import type {
  ClipboardPort,
  ClockPort,
  FileTransferPort,
  MotionPreferencePort,
  PreferencesPort,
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
  confirmDiscard,
} from './dialog-adapter.js';
import { escapeHtml, requireElement } from './dom-utils.js';
import { MascotController, type PanelName } from './mascot.js';
import { OutlineRenderer } from './outline-renderer.js';
import { PenguinController } from './penguins.js';
import { SideRenderer } from './side-renderer.js';
import { StartScreenController } from './start-screen.js';
import { ToastController } from './toast.js';
import { TooltipController } from './tooltip-controller.js';

export interface AppShellDeps {
  readonly doc: Document;
  readonly store: AppStore;
  readonly preferences: PreferencesPort;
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
  private readonly preferences: PreferencesPort;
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
  private readonly startScreen: StartScreenController;
  private readonly mascot: MascotController;
  private readonly penguins: PenguinController;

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
    this.preferences = deps.preferences;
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
        onNodeClicked: (nodeId) => this.revealDetails(nodeId),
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

    this.startScreen = new StartScreenController(this.doc, this.store, (created) => {
      // A new blank chart is for editing; an existing one opens ready to present
      this.store.setMode(created ? 'edit' : 'present');
      this.fitNextFrame();
    });

    this.mascot = new MascotController(this.doc, stageEl.parentElement ?? stageEl, deps.clock);

    this.penguins = new PenguinController({
      doc: this.doc,
      stage: stageEl,
      greetingHost: this.doc.querySelector<HTMLElement>('#start .dialog'),
      clock: deps.clock,
      motion: deps.motion,
    });
    this.applyPenguins(this.preferences.loadPenguins());

    this.renderToolbarFromRegistry();
    this.bindControls();
    this.bindKeyboardShortcuts();
    this.bindStoreSubscriptions();
    this.syncPanelButtons();
    this.syncThemeButton();
    this.runSplashAnimation();
  }

  start(): void {
    this.store.setMode('present');
    this.renderAll();
    this.startScreen.show();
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
    this.syncFileStatus();
  }

  private applySavedPreferences(): void {
    const { dataset } = this.doc.documentElement;
    const theme = this.preferences.loadTheme();
    if (theme) dataset.theme = theme;
    const panels = this.preferences.loadPanelPrefs();
    if (!panels.outline) dataset.outline = 'off';
    if (!panels.side) dataset.side = 'off';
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
      if (topics.has('doc') || topics.has('file')) {
        this.syncFileStatus();
      }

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
        this.canvas.syncPinnedBadge();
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
        { recordUndo: false },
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
    requireElement(this.doc, 'edge-outline').addEventListener('click', () =>
      this.togglePanel('outline'),
    );
    requireElement(this.doc, 'edge-side').addEventListener('click', () => this.togglePanel('side'));

    this.themeBtn.addEventListener('click', () => {
      const next = this.effectiveTheme() === 'dark' ? 'light' : 'dark';
      this.doc.documentElement.dataset.theme = next;
      this.preferences.saveTheme(next);
      this.syncThemeButton();
    });

    this.mediaQuery?.addEventListener?.('change', () => this.syncThemeButton());

    requireElement(this.doc, 'save').addEventListener('click', () => void this.save());
    requireElement(this.doc, 'tg-penguins').addEventListener('click', () => {
      const on = !this.preferences.loadPenguins();
      this.preferences.savePenguins(on);
      this.applyPenguins(on);
    });
    requireElement(this.doc, 'open-file').addEventListener('click', () => void this.openAnother());

    window.addEventListener('beforeunload', (event) => {
      if (this.store.getFileState().unsaved) {
        event.preventDefault();
      }
    });
    window.addEventListener('resize', () => this.canvas.applyView());
  }

  private bindKeyboardShortcuts(): void {
    window.addEventListener('keydown', (event) => {
      const target = event.target as Element | null;
      const typing = Boolean(target?.matches('input,textarea,select'));

      // Handled first so Ctrl+S works while typing and never opens the browser's "Save page"
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!event.repeat && !this.dialog.isOpen()) void this.save();
        return;
      }

      if (this.startScreen.isOpen()) return;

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

  private async save(): Promise<void> {
    const result = await this.store.save();
    if (result.status === 'ok') this.penguins.deliver();
  }

  private applyPenguins(on: boolean): void {
    this.penguins.setEnabled(on);
    const btn = requireElement<HTMLButtonElement>(this.doc, 'tg-penguins');
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Send the penguins home' : 'Bring the penguins back';
  }

  private async openAnother(): Promise<void> {
    if (!(await confirmDiscard(this.store, this.dialog))) return;
    const result = await this.store.openFile();
    if (result.status === 'ok') {
      this.fitNextFrame();
    } else if (result.status === 'failed') {
      this.store.emitToast(result.error, 9000);
    }
  }

  private fitNextFrame(): void {
    requestAnimationFrame(() => this.canvas.fitCurrentView());
  }

  private syncFileStatus(): void {
    const status = requireElement<HTMLElement>(this.doc, 'file-status');
    const { name, unsaved } = this.store.getFileState();
    let text = '';
    if (name !== null) {
      text = `${name} \u00b7 ${unsaved ? 'Unsaved changes' : 'Saved'}`;
    } else if (this.store.hasChart()) {
      text = 'Not saved to a file';
    }
    // Only written when it changes, so screen readers are not told the same thing repeatedly
    if (status.textContent !== text) status.textContent = text;
    status.title = text;
    status.classList.toggle('unsaved', unsaved);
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
    const specs: readonly (readonly ['outline' | 'side', string, string])[] = [
      ['outline', 'layers', '['],
      ['side', 'details', ']'],
    ];
    for (const [which, label, key] of specs) {
      const btn = requireElement<HTMLButtonElement>(this.doc, `tg-${which}`);
      const edge = requireElement<HTMLButtonElement>(this.doc, `edge-${which}`);
      const on = this.isPanelOn(which);
      const action = `${on ? 'Hide' : 'Show'} the ${label} panel`;
      btn.setAttribute('aria-pressed', String(on));
      btn.title = `${action} ( ${key} )`;
      edge.setAttribute('aria-expanded', String(on));
      edge.setAttribute('aria-label', action);
      edge.title = btn.title;
    }
  }

  private togglePanel(which: 'outline' | 'side'): void {
    this.slidePanel(which, () => {
      this.store.clearAllViews();
      this.canvas.applyView();
    });
  }

  /**
   * Opens the details panel for a clicked node. The view is not refitted, so the node stays
   * under the cursor and a double-click still enters its sub-flow.
   */
  private revealDetails(nodeId: string): void {
    if (this.isPanelOn('side')) return;
    this.slidePanel('side', () => this.keepNodeInView(nodeId));
  }

  /** Opens or closes a panel, then runs `afterwards` once the canvas has its new size. */
  private slidePanel(which: PanelName, afterwards: () => void): void {
    // Narrow windows stack the panels, so there is no sideways slide to act out
    const narrow = window.matchMedia?.('(max-width: 900px)').matches ?? false;
    const animate = !narrow && !this.motion.prefersReducedMotion();
    if (animate) this.mascot.play(which, this.isPanelOn(which), afterwards);
    this.flipPanel(which);
    if (!animate) requestAnimationFrame(afterwards);
  }

  /** Pans left just far enough if the narrower canvas now cuts off the node. */
  private keepNodeInView(nodeId: string): void {
    const node = findNode(this.store.getCurrentLayer().layer, nodeId);
    const rect = this.canvas.getViewportRect();
    if (!node || rect.width <= 0) return;
    const view = this.store.getOrFitView(rect);
    const halfWidth = this.registry.get(node.type).size.width / 2;
    const overflow = view.x + (node.x + halfWidth) * view.k + 16 - rect.width;
    if (overflow > 0) {
      this.store.setView({ ...view, x: view.x - overflow });
    } else {
      this.canvas.applyView();
    }
  }

  private flipPanel(which: 'outline' | 'side'): void {
    const ds = this.doc.documentElement.dataset;
    if (ds[which] === 'off') {
      delete ds[which];
    } else {
      ds[which] = 'off';
    }
    this.preferences.savePanelPrefs({
      outline: this.isPanelOn('outline'),
      side: this.isPanelOn('side'),
    });
    this.syncPanelButtons();
    this.store.hideTooltip();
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
