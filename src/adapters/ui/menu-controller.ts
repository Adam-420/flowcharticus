import { requireElement } from './dom-utils.js';

interface Menu {
  readonly button: HTMLElement;
  readonly popup: HTMLElement;
}

/** The drop-down menus in the top bar. Only one is open at a time. */
export class MenuController {
  private readonly menus: readonly Menu[];

  constructor(doc: Document, names: readonly string[]) {
    this.menus = names.map((name) => ({
      button: requireElement<HTMLElement>(doc, `${name}-menu-btn`),
      popup: requireElement<HTMLElement>(doc, `${name}-menu`),
    }));

    for (const menu of this.menus) {
      menu.button.addEventListener('click', () => {
        const opening = menu.popup.hidden;
        this.close();
        this.setOpen(menu, opening);
        // Otherwise keyboard shortcuts such as Space would press this button again
        if (!opening) menu.button.blur();
      });
      // Choosing a command closes its menu; settings leave it open so they can be tried out
      menu.popup.addEventListener('click', (event) => {
        if ((event.target as Element | null)?.closest('button:not([data-keep-open])')) this.close();
      });
    }

    doc.addEventListener('pointerdown', (event) => {
      const target = event.target as Node;
      const inside = this.menus.some(
        ({ button, popup }) => button.contains(target) || popup.contains(target),
      );
      if (!inside) this.close();
    });
  }

  isOpen(): boolean {
    return this.menus.some(({ popup }) => !popup.hidden);
  }

  /** Whether an element is part of an open menu. */
  contains(target: Node | null): boolean {
    return this.menus.some(({ popup }) => !popup.hidden && popup.contains(target));
  }

  close(): void {
    for (const menu of this.menus) {
      // Focus must not be left on something that is about to be hidden
      const active = menu.popup.ownerDocument.activeElement as HTMLElement | null;
      if (active && menu.popup.contains(active)) active.blur();
      this.setOpen(menu, false);
    }
  }

  private setOpen({ button, popup }: Menu, open: boolean): void {
    popup.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  }
}
