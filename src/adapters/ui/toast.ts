import type { SubscriptionPort } from '../../application/inbound-ports.js';
import type { ClockPort } from '../ui-ports.js';

export class ToastController {
  private readonly element: HTMLElement;
  private readonly clock: ClockPort;
  private timerId: number | null = null;
  private readonly unsubscribe: () => void;

  constructor(element: HTMLElement, store: Pick<SubscriptionPort, 'onToast'>, clock: ClockPort) {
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
