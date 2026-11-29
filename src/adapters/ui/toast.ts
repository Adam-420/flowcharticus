import type { ClockPort } from '../../application/ports.js';
import type { AppStore } from '../../application/store.js';

export class ToastController {
  private readonly element: HTMLElement;
  private readonly clock: ClockPort;
  private timerId: number | null = null;
  private readonly unsubscribe: () => void;

  constructor(element: HTMLElement, store: AppStore, clock: ClockPort) {
    this.element = element;
    this.clock = clock;
    this.unsubscribe = store.onToast((event) => {
      this.show(event.message, event.durationMs);
    });
  }

  show(message: string, durationMs = 2400): void {
    this.element.textContent = message;
    this.element.classList.add('on');
    if (this.timerId !== null) {
      this.clock.clearTimeout(this.timerId);
    }
    this.timerId = this.clock.setTimeout(() => {
      this.timerId = null;
      this.element.classList.remove('on');
    }, durationMs);
  }

  hide(): void {
    if (this.timerId !== null) {
      this.clock.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.element.classList.remove('on');
  }

  destroy(): void {
    this.hide();
    this.unsubscribe();
  }
}
