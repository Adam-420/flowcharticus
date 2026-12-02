import type {
  ClockPort,
  FullscreenPort,
  MotionPreferencePort,
  PreferencesPort,
} from '../../application/ports.js';
import { THEMES, type ThemePreference } from '../../application/ports.js';
import type { AppStore, StoreChangeTopic } from '../../application/store.js';
import { screenToWorld } from '../../domain/geometry.js';
import { canRedo, canUndo } from '../../domain/history.js';
import { defaultNodeRegistry, type NodeTypeRegistry } from '../../domain/node-registry.js';
import { nodeInDirection, startNode, type Direction } from '../../domain/spatial-navigation.js';
import { hasNotes } from '../../domain/notes.js';
import { findNode } from '../../domain/tree.js';
import type { AppMode, IdGenerator, LayerPath, NodeTypeId, Point } from '../../domain/types.js';
import { CanvasRenderer } from './canvas-renderer.js';
import { CrumbsRenderer } from './crumbs-renderer.js';
import { BrowserDialogAdapter, LayerPickerController, confirmDiscard } from './dialog-adapter.js';
import { escapeHtml, requireElement } from './dom-utils.js';
import { HelpDialogController } from './help-dialog.js';
import { OutlineRenderer } from './outline-renderer.js';
import { PanelSlider, type PanelName } from './panel-slider.js';
import { SideRenderer } from './side-renderer.js';
import { StartScreenController } from './start-screen.js';
import { SymPanelController } from './sym-panel.js';
import { ToastController } from './toast.js';
import { TooltipController } from './tooltip-controller.js';

const ARROW_DIRECTIONS: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

export interface AppShellDeps {
  readonly doc: Document;
  readonly store: AppStore;
  readonly preferences: PreferencesPort;
  readonly ids: IdGenerator;
  readonly clock: ClockPort;
  readonly motion: MotionPreferencePort;
  readonly fullscreen: FullscreenPort;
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
  private readonly layerPicker: LayerPickerController;
  private readonly startScreen: StartScreenController;
  private readonly slider: PanelSlider;
  private readonly help: HelpDialogController;
  private readonly sym: SymPanelController;
  private readonly fullscreen: FullscreenPort;

  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly editModeBtn: HTMLButtonElement;
  private readonly presentModeBtn: HTMLButtonElement;
  private readonly themeSelect: HTMLSelectElement;
  private lastPath: LayerPath = [];

  constructor(deps: AppShellDeps) {
    this.doc = deps.doc;
    this.store = deps.store;
    this.preferences = deps.preferences;
    this.motion = deps.motion;
    this.fullscreen = deps.fullscreen;
    this.registry = deps.registry ?? defaultNodeRegistry;
    // Applied first because hidden panels change the size of the canvas
    this.applySavedPreferences();

    this.undoBtn = requireElement<HTMLButtonElement>(this.doc, 'undo');
    this.redoBtn = requireElement<HTMLButtonElement>(this.doc, 'redo');
    this.editModeBtn = requireElement<HTMLButtonElement>(this.doc, 'm-edit');
    this.presentModeBtn = requireElement<HTMLButtonElement>(this.doc, 'm-present');
    this.themeSelect = requireElement<HTMLSelectElement>(this.doc, 'theme');

    this.dialog = new BrowserDialogAdapter(this.doc);
    this.toast = new ToastController(
      requireElement<HTMLElement>(this.doc, 'toast'),
      this.store,
      deps.clock,
    );

    const svgEl = requireElement<SVGSVGElement>(this.doc, 'svg');
    const stageEl = requireElement<HTMLElement>(this.doc, 'stage');
    const tipEl = requireElement<HTMLElement>(this.doc, 'tips');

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
        onPaste: () => this.pasteAtCenter(),
      },
      this.registry,
    );

    this.startScreen = new StartScreenController(this.doc, this.store, (created) => {
      // A new blank chart is for editing; an existing one opens ready to present
      this.store.setMode(created ? 'edit' : 'present');
      this.fitNextFrame();
    });

    this.slider = new PanelSlider(this.doc.documentElement, deps.clock);
    this.help = new HelpDialogController(this.doc);
    this.sym = new SymPanelController(this.doc, this.store, this.preferences, () =>
      this.canvas.fitCurrentView(),
    );

    this.renderToolbarFromRegistry();
    this.bindControls();
    this.bindFullscreen();
    this.bindKeyboardShortcuts();
    this.bindStoreSubscriptions();
    this.syncPanelButtons();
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
    this.syncFileStatus();
  }

  private applySavedPreferences(): void {
    const { dataset } = this.doc.documentElement;
    this.applyTheme(this.preferences.loadTheme() ?? 'auto');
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
      }
      if (topics.has('selection') || topics.has('clipboard')) {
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
    // Registered second, so the screen is up to date before the highlight is placed
    this.store.subscribe((topics) => {
      if (topics.has('mode') || topics.has('navigation') || topics.has('doc')) {
        this.ensureActiveNode();
      }
    });
  }

  /**
   * Present mode always has an active step for the keyboard to start from. After going up,
   * that is the step whose sub-flow was just left.
   */
  private ensureActiveNode(): void {
    const state = this.store.getState();
    const previous = this.lastPath;
    this.lastPath = state.path;
    if (state.mode !== 'present') return;

    const { layer } = this.store.getCurrentLayer();
    const wentUp =
      previous.length > state.path.length && state.path.every((id, i) => previous[i] === id);
    const cameFrom = wentUp ? findNode(layer, previous[state.path.length]!) : undefined;
    const selected =
      state.selection?.kind === 'node' ? findNode(layer, state.selection.id) : undefined;
    const next = cameFrom ?? (selected ? undefined : startNode(layer));
    if (next) this.store.select({ kind: 'node', id: next.id });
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
    const spot = this.store.findNonOverlappingSpot(this.viewCentre());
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

  /** The middle of the canvas, above the toolbar, in chart coordinates. */
  private viewCentre(): Point {
    const svg = requireElement<SVGSVGElement>(this.doc, 'svg');
    const rect = svg.getBoundingClientRect();
    const view = this.store.getOrFitView(this.canvas.getViewportRect());
    return screenToWorld(
      rect.left + rect.width / 2,
      rect.top + (rect.height - 90) / 2,
      rect.left,
      rect.top,
      view,
    );
  }

  private pasteAtCenter(): void {
    const result = this.store.paste(this.viewCentre());
    // A crowded layer can push the step off screen
    if (result?.createdNodeId) this.keepNodeInView(result.createdNodeId);
  }

  /** Ctrl+C, X and V for steps. Returns true if the key was used. */
  private handleClipboardKey(event: KeyboardEvent): boolean {
    if (this.store.getState().mode !== 'edit' || event.shiftKey || event.altKey) return false;
    const key = event.key.toLowerCase();
    // Text highlighted on the page is left to the browser to copy
    const textSelected = Boolean(this.doc.getSelection()?.toString());
    if (key === 'c') return !textSelected && this.store.copySelection();
    if (key === 'x') return !textSelected && this.store.cutSelection();
    if (key !== 'v' || !this.store.canPaste()) return false;
    // Holding the keys down must not fill the layer with copies
    if (!event.repeat) this.pasteAtCenter();
    return true;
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

    requireElement(this.doc, 'tg-outline').addEventListener('click', () =>
      this.togglePanel('outline'),
    );
    requireElement(this.doc, 'tg-side').addEventListener('click', () => this.togglePanel('side'));
    requireElement(this.doc, 'edge-outline').addEventListener('click', () =>
      this.togglePanel('outline'),
    );
    requireElement(this.doc, 'edge-side').addEventListener('click', () => this.togglePanel('side'));

    this.themeSelect.addEventListener('change', () => {
      const theme = THEMES.find((name) => name === this.themeSelect.value) ?? 'auto';
      this.applyTheme(theme);
      this.preferences.saveTheme(theme);
      // Otherwise keyboard shortcuts and arrow keys would still go to the list
      this.themeSelect.blur();
    });

    requireElement(this.doc, 'save').addEventListener('click', () => void this.store.save());
    requireElement(this.doc, 'save-as').addEventListener('click', () => void this.store.saveAs());
    requireElement(this.doc, 'new-file').addEventListener('click', () => void this.createAnother());
    requireElement(this.doc, 'open-file').addEventListener('click', () => void this.openAnother());

    window.addEventListener('beforeunload', (event) => {
      if (this.store.getFileState().unsaved) {
        event.preventDefault();
      }
    });
    window.addEventListener('resize', () => this.canvas.applyView());
  }

  private bindFullscreen(): void {
    const button = requireElement<HTMLButtonElement>(this.doc, 'fullscreen');
    const sync = (): void => {
      const active = this.fullscreen.isActive();
      button.setAttribute('aria-pressed', String(active));
      button.title = active ? 'Leave full screen (Esc)' : 'Full screen';
      button.setAttribute('aria-label', button.title);
    };
    button.hidden = !this.fullscreen.isSupported();
    sync();
    button.addEventListener('click', () => {
      // Otherwise Space or Enter in present mode would press this button again
      button.blur();
      void this.fullscreen.toggle();
    });
    this.fullscreen.onChange(() => {
      sync();
      // A presented chart should fill whatever room there now is
      if (this.store.getState().mode === 'present') this.fitNextFrame();
    });
  }

  private bindKeyboardShortcuts(): void {
    window.addEventListener('keydown', (event) => {
      const target = event.target as Element | null;
      // Sliders and tick boxes take no text, so Ctrl+Z still undoes while one has focus
      const typing = Boolean(
        target?.matches('input:not([type=range],[type=checkbox]),textarea,select'),
      );

      // Handled first so Ctrl+S works while typing and never opens the browser's "Save page"
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!event.repeat && !this.dialog.isOpen()) void this.store.save();
        return;
      }

      if (this.startScreen.isOpen()) return;

      // Not Ctrl+Shift+S, which Edge keeps for its screen capture
      if (event.altKey && event.shiftKey && !event.ctrlKey && event.code === 'KeyS') {
        event.preventDefault();
        if (!event.repeat && !this.dialog.isOpen()) void this.store.saveAs();
        return;
      }

      if (this.help.isOpen()) {
        if (event.key === 'Escape') this.help.close();
        return;
      }

      if (this.dialog.isOpen()) {
        if (event.key === 'Escape') this.dialog.closeIfOpen();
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
        } else if (this.handleClipboardKey(event)) {
          event.preventDefault();
        }
        return;
      }

      if (event.key === 'Escape' && this.sym.isOpen()) {
        this.sym.setOpen(false);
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
      if (state.mode === 'present' && this.handlePresentKey(event)) return;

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
        if (state.selection) {
          this.store.select(null);
        } else {
          this.handleNavigateUp();
        }
      }
    });
  }

  /** Keyboard navigation, which only present mode has. Returns true if the key was used. */
  private handlePresentKey(event: KeyboardEvent): boolean {
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    const state = this.store.getState();
    const selectedId = state.selection?.kind === 'node' ? state.selection.id : null;
    const direction = ARROW_DIRECTIONS[event.key];
    const onButton = (event.target as Element | null)?.closest<HTMLElement>('button');

    if (direction) {
      event.preventDefault();
      // A button left focused by an earlier click would otherwise take the next Enter or Space
      onButton?.blur();
      this.moveHighlight(direction);
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      this.handleNavigateUp();
    } else if (event.key === 'Escape') {
      this.handleNavigateUp();
    } else if (event.key.toLowerCase() === 'f') {
      this.canvas.fitCurrentView();
    } else if (event.key.toLowerCase() === 'l' && selectedId) {
      if (!this.store.followLink(selectedId)) this.store.emitToast('This step has no link');
    } else if (event.key === ' ' && selectedId && !onButton) {
      event.preventDefault();
      this.toggleNotes(selectedId);
    } else {
      return false;
    }
    return true;
  }

  private moveHighlight(direction: Direction): void {
    const { layer } = this.store.getCurrentLayer();
    const { selection } = this.store.getState();
    const current = selection?.kind === 'node' ? findNode(layer, selection.id) : undefined;
    const next = current ? nodeInDirection(layer, current.id, direction) : startNode(layer);
    if (!next) return;
    this.store.select({ kind: 'node', id: next.id });
    this.keepNodeInView(next.id);
  }

  private toggleNotes(nodeId: string): void {
    const node = findNode(this.store.getCurrentLayer().layer, nodeId);
    if ((node && hasNotes(node)) || this.store.isNotePinned(nodeId)) {
      this.store.toggleNote(nodeId);
    } else {
      this.store.emitToast('This step has no notes');
    }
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

  private async createAnother(): Promise<void> {
    if (!(await confirmDiscard(this.store, this.dialog))) return;
    const result = await this.store.createFile();
    if (result.status === 'ok') {
      // A blank chart is for editing, as it is from the start screen
      this.store.setMode('edit');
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
    let parts: string[] = [];
    if (name !== null) {
      parts = [name, ' \u00b7 ', unsaved ? 'Unsaved changes' : 'Saved'];
    } else if (this.store.hasChart()) {
      parts = ['Not saved to a file'];
    }
    const text = parts.join('');
    // Only written when it changes, so screen readers are not told the same thing repeatedly
    if (status.textContent !== text) {
      status.replaceChildren(
        ...parts.map((part) => {
          const span = this.doc.createElement('span');
          span.textContent = part;
          return span;
        }),
      );
    }
    status.title = text;
    status.classList.toggle('unsaved', unsaved);
    requireElement(this.doc, 'save').classList.toggle('unsaved', unsaved);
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

  /** Opens or closes a panel. follow keeps the canvas in step with its new size. */
  private slidePanel(which: PanelName, follow: () => void): void {
    // Narrow windows stack the panels, so there is nothing to slide sideways
    const narrow = window.matchMedia?.('(max-width: 900px)').matches ?? false;
    const animate = !narrow && !this.motion.prefersReducedMotion();
    if (animate) this.slider.slide(which, follow);
    this.flipPanel(which);
    if (!animate) requestAnimationFrame(follow);
  }

  /** Pans just far enough if the node is cut off by the edge of the canvas. */
  private keepNodeInView(nodeId: string): void {
    const node = findNode(this.store.getCurrentLayer().layer, nodeId);
    const rect = this.canvas.getViewportRect();
    if (!node || rect.width <= 0) return;
    const view = this.store.getOrFitView(rect);
    const { size } = this.registry.get(node.type);
    const shift = (centre: number, half: number, length: number): number => {
      const overFar = centre + half + 16 - length;
      const overNear = 16 - (centre - half);
      if (overNear > 0) return overNear;
      return overFar > 0 ? -overFar : 0;
    };
    const dx = shift(view.x + node.x * view.k, (size.width / 2) * view.k, rect.width);
    const dy = shift(view.y + node.y * view.k, (size.height / 2) * view.k, rect.height);
    if (dx !== 0 || dy !== 0) {
      this.store.setView({ ...view, x: view.x + dx, y: view.y + dy });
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
  }

  private applyTheme(theme: ThemePreference): void {
    const { dataset } = this.doc.documentElement;
    // With no theme set, the styles follow the computer's setting
    if (theme === 'auto') delete dataset.theme;
    else dataset.theme = theme;
    requireElement<HTMLSelectElement>(this.doc, 'theme').value = theme;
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
