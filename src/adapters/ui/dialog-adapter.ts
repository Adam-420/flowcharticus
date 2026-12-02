import type {
  ConfirmDialogOptions,
  DialogPort,
  PromptDialogOptions,
} from '../../application/ports.js';
import type { AppStore } from '../../application/store.js';
import { collectLayers, findNode, getLayerNames, pathKey } from '../../domain/tree.js';
import type { LayerPath } from '../../domain/types.js';
import { escapeHtml, requireElement } from './dom-utils.js';

/** Accessible in-app modal adapter replacing blocking window.prompt/confirm. */
export class BrowserDialogAdapter implements DialogPort {
  private readonly overlay: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly msgEl: HTMLElement;
  private readonly inputEl: HTMLInputElement;
  private readonly errEl: HTMLElement;
  private readonly okBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private activeClose: (() => void) | null = null;

  constructor(doc: Document) {
    this.overlay = requireElement<HTMLElement>(doc, 'modal');
    this.titleEl = requireElement<HTMLElement>(doc, 'modal-h');
    this.msgEl = requireElement<HTMLElement>(doc, 'modal-msg');
    this.inputEl = requireElement<HTMLInputElement>(doc, 'modal-input');
    this.errEl = requireElement<HTMLElement>(doc, 'modal-err');
    this.okBtn = requireElement<HTMLButtonElement>(doc, 'modal-ok');
    this.cancelBtn = requireElement<HTMLButtonElement>(doc, 'modal-cancel');
  }

  isOpen(): boolean {
    return !this.overlay.hidden;
  }

  closeIfOpen(): void {
    this.activeClose?.();
  }

  prompt(options: PromptDialogOptions): Promise<string | null> {
    return new Promise((resolve) => {
      this.openBase(options.title, options.message ?? '');
      this.inputEl.hidden = false;
      this.inputEl.value = options.defaultValue ?? '';
      this.inputEl.placeholder = options.placeholder ?? '';
      this.cancelBtn.hidden = false;
      this.okBtn.textContent = 'Save';
      this.okBtn.className = 'btn primary';

      const cleanup = () => {
        this.overlay.hidden = true;
        this.okBtn.removeEventListener('click', onOk);
        this.cancelBtn.removeEventListener('click', onCancel);
        this.overlay.removeEventListener('click', onBackdrop);
        this.inputEl.removeEventListener('keydown', onKeydown);
        this.activeClose = null;
      };

      const onCancel = () => {
        cleanup();
        resolve(null);
      };

      const onOk = () => {
        const value = this.inputEl.value.trim();
        if (!value) {
          this.errEl.textContent = options.requiredError ?? 'A value is required.';
          this.inputEl.focus();
          return;
        }
        cleanup();
        resolve(value);
      };

      const onBackdrop = (event: MouseEvent) => {
        if (event.target === this.overlay) {
          onCancel();
        }
      };

      const onKeydown = (event: KeyboardEvent) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          onOk();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
        }
      };

      this.activeClose = onCancel;
      this.okBtn.addEventListener('click', onOk);
      this.cancelBtn.addEventListener('click', onCancel);
      this.overlay.addEventListener('click', onBackdrop);
      this.inputEl.addEventListener('keydown', onKeydown);
      this.inputEl.focus();
      this.inputEl.select();
    });
  }

  confirm(options: ConfirmDialogOptions): Promise<boolean> {
    return new Promise((resolve) => {
      this.openBase(options.title, options.message);
      this.inputEl.hidden = true;
      this.cancelBtn.hidden = false;
      this.okBtn.textContent = options.confirmLabel ?? 'Confirm';
      this.okBtn.className = options.danger ? 'btn danger' : 'btn primary';

      const cleanup = () => {
        this.overlay.hidden = true;
        this.okBtn.removeEventListener('click', onOk);
        this.cancelBtn.removeEventListener('click', onCancel);
        this.overlay.removeEventListener('click', onBackdrop);
        this.activeClose = null;
      };

      const onOk = () => {
        cleanup();
        resolve(true);
      };
      const onCancel = () => {
        cleanup();
        resolve(false);
      };
      const onBackdrop = (event: MouseEvent) => {
        if (event.target === this.overlay) {
          onCancel();
        }
      };

      this.activeClose = onCancel;
      this.okBtn.addEventListener('click', onOk);
      this.cancelBtn.addEventListener('click', onCancel);
      this.overlay.addEventListener('click', onBackdrop);
      this.okBtn.focus();
    });
  }

  private openBase(title: string, message: string): void {
    this.activeClose?.();
    this.titleEl.textContent = title;
    this.msgEl.textContent = message;
    this.msgEl.hidden = message.length === 0;
    this.errEl.textContent = '';
    this.overlay.hidden = false;
  }
}

/** Resolves true when there is nothing unsaved to lose, or the user agrees to lose it. */
export async function confirmDiscard(store: AppStore, dialog: DialogPort): Promise<boolean> {
  if (!store.getFileState().unsaved) {
    return true;
  }
  return dialog.confirm({
    title: 'Discard unsaved changes?',
    message: 'Your latest changes have not been saved and will be lost.',
    confirmLabel: 'Discard',
    danger: true,
  });
}

export class LayerPickerController {
  private readonly overlay: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly queryInput: HTMLInputElement;
  private readonly store: AppStore;

  constructor(doc: Document, store: AppStore) {
    this.store = store;
    this.overlay = requireElement<HTMLElement>(doc, 'pick');
    this.listEl = requireElement<HTMLElement>(doc, 'pick-list');
    this.queryInput = requireElement<HTMLInputElement>(doc, 'pick-q');

    requireElement(doc, 'pick-close').addEventListener('click', () => this.close());
    this.overlay.addEventListener('click', (event) => {
      if (event.target === this.overlay) {
        this.close();
      }
    });

    this.queryInput.addEventListener('input', () => {
      const query = this.queryInput.value.trim().toLowerCase();
      for (const child of Array.from(this.listEl.children)) {
        const li = child as HTMLElement;
        li.hidden = query.length > 0 && !(li.textContent ?? '').toLowerCase().includes(query);
      }
    });

    this.listEl.addEventListener('click', (event) => {
      const button = (event.target as Element | null)?.closest<HTMLButtonElement>('.pick-item');
      if (!button || button.disabled || !button.dataset.path) {
        return;
      }
      const state = this.store.getState();
      if (state.selection?.kind !== 'node') {
        return;
      }
      const targetPath = JSON.parse(button.dataset.path) as LayerPath;
      this.store.dispatch({
        type: 'SET_LINK',
        path: state.path,
        nodeId: state.selection.id,
        targetPath,
      });
      this.close();
      const names = getLayerNames(this.store.getState().doc, targetPath);
      const targetLabel = names?.[names.length - 1] ?? 'Untitled';
      this.store.emitToast(`Linked to \u201c${targetLabel}\u201d`);
    });
  }

  isOpen(): boolean {
    return !this.overlay.hidden;
  }

  open(): void {
    const state = this.store.getState();
    if (state.mode !== 'edit' || state.selection?.kind !== 'node') {
      return;
    }
    const node = findNode(this.store.getCurrentLayer().layer, state.selection.id);
    if (!node) {
      return;
    }

    const hereKey = pathKey(state.path);
    const currentLinkKey = node.link ? pathKey(node.link) : null;
    const entries = collectLayers(state.doc);

    this.listEl.innerHTML = entries
      .map((entry) => {
        const key = pathKey(entry.path);
        const isHere = key === hereKey;
        const isCurrent = currentLinkKey !== null && key === currentLinkKey;
        return (
          `<li><button type="button" class="pick-item${isCurrent ? ' cur' : ''}" ` +
          `data-path="${escapeHtml(JSON.stringify(entry.path))}" ` +
          `style="--d:${entry.depth}"${isHere ? ' disabled' : ''}>` +
          `<span class="lv">L${entry.depth + 1}</span>` +
          `<span class="nm">${escapeHtml(entry.title || 'Untitled')}</span>` +
          `<span class="ct">${isHere ? 'this layer' : entry.nodeCount}</span>` +
          `</button></li>`
        );
      })
      .join('');

    this.queryInput.value = '';
    this.overlay.hidden = false;
    this.queryInput.focus();
  }

  close(): void {
    this.overlay.hidden = true;
  }
}
