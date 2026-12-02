import type { FileResult, FilesPort } from '../../application/inbound-ports.js';
import { requireElement } from './dom-utils.js';

/** What this needs of the application. */
type StartScreenStore = Pick<FilesPort, 'canUseFiles' | 'openFile' | 'createFile'>;

/** The opening screen: no chart is shown until the user opens or creates a chart file. */
export class StartScreenController {
  private readonly overlay: HTMLElement;
  private readonly errEl: HTMLElement;
  private readonly buttons: readonly HTMLButtonElement[];
  private readonly doc: Document;
  private readonly store: StartScreenStore;

  constructor(doc: Document, store: StartScreenStore, onReady: () => void) {
    this.doc = doc;
    this.store = store;
    this.overlay = requireElement<HTMLElement>(doc, 'start');
    this.errEl = requireElement<HTMLElement>(doc, 'start-err');
    const openBtn = requireElement<HTMLButtonElement>(doc, 'start-open');
    const newBtn = requireElement<HTMLButtonElement>(doc, 'start-new');
    this.buttons = [openBtn, newBtn];

    const run = async (action: () => Promise<FileResult>) => {
      this.errEl.textContent = '';
      const result = await action();
      if (result.status === 'ok') {
        this.setOpen(false);
        onReady();
      } else if (result.status === 'failed') {
        this.errEl.textContent = result.error;
      }
    };
    openBtn.addEventListener('click', () => void run(() => store.openFile()));
    newBtn.addEventListener('click', () => void run(() => store.createFile()));
  }

  isOpen(): boolean {
    return !this.overlay.hidden;
  }

  show(): void {
    if (!this.store.canUseFiles()) {
      this.errEl.textContent =
        'This browser cannot save to files. Please open Flow~Charticus in Chrome or Edge.';
      for (const button of this.buttons) button.disabled = true;
    }
    this.setOpen(true);
  }

  private setOpen(open: boolean): void {
    this.overlay.hidden = !open;
    // Keeps keyboard focus out of the app behind the start screen
    this.doc.querySelector('.app')?.toggleAttribute('inert', open);
  }
}
