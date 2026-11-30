import { requireElement } from './dom-utils.js';

/** The help window opened by the ? button. Its text is in index.html. */
export class HelpDialogController {
  private readonly doc: Document;
  private readonly overlay: HTMLElement;
  private readonly openBtn: HTMLButtonElement;

  constructor(doc: Document) {
    this.doc = doc;
    this.overlay = requireElement<HTMLElement>(doc, 'help');
    this.openBtn = requireElement<HTMLButtonElement>(doc, 'help-open');
    this.openBtn.addEventListener('click', () => this.setOpen(true));
    requireElement(doc, 'help-close').addEventListener('click', () => this.close());
    // A click on the dimmed background, outside the window itself
    this.overlay.addEventListener('click', (event) => {
      if (event.target === this.overlay) this.close();
    });
  }

  isOpen(): boolean {
    return !this.overlay.hidden;
  }

  close(): void {
    this.setOpen(false);
  }

  private setOpen(open: boolean): void {
    this.overlay.hidden = !open;
    // Keeps keyboard focus out of the app behind the window
    this.doc.querySelector('.app')?.toggleAttribute('inert', open);
    if (open) requireElement<HTMLButtonElement>(this.doc, 'help-close').focus();
    else this.openBtn.blur();
  }
}
