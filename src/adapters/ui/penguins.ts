import type { ClockPort, MotionPreferencePort } from '../../application/ports.js';
import {
  ROBOT_PENGUIN,
  ROBOT_SIDE_PENGUIN,
  STONER_PENGUIN,
  WAVING_PENGUIN,
} from './penguin-art.js';

/** How long without any input before a penguin dozes off. */
export const IDLE_NAP_MS = 10_000;
/** Must match the courier animation length in styles.css. */
export const COURIER_MS = 2600;

const ACTIVITY_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;

const CHART_FILE =
  '<svg class="courier-file" viewBox="0 0 20 24"><path d="M2 2h11l5 5v15H2z" fill="#fff" stroke="#000" stroke-width="2" stroke-linejoin="round"/>' +
  '<path d="M6 11h8M6 15h8M6 19h5" stroke="#000" stroke-width="1.6"/></svg>';

export interface PenguinDeps {
  readonly doc: Document;
  readonly stage: HTMLElement;
  readonly greetingHost: HTMLElement | null;
  readonly clock: ClockPort;
  readonly motion: MotionPreferencePort;
}

/** The resident penguins: one greets, one carries saved charts away, one naps. */
export class PenguinController {
  private readonly deps: PenguinDeps;
  private enabled = false;
  private napTimer: number | null = null;
  private courierTimer: number | null = null;
  private greeter: HTMLElement | null = null;
  private napper: HTMLElement | null = null;
  private courier: HTMLElement | null = null;

  constructor(deps: PenguinDeps) {
    this.deps = deps;
    for (const type of ACTIVITY_EVENTS) {
      window.addEventListener(type, () => this.stayAwake(), { passive: true });
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      const host = this.deps.greetingHost;
      if (host && !this.greeter) {
        this.greeter = this.make('penguin-greeter', WAVING_PENGUIN);
        host.prepend(this.greeter);
      }
    } else {
      this.greeter?.remove();
      this.greeter = null;
      this.removeCourier();
    }
    this.stayAwake();
  }

  /** Drives the robot penguin across the canvas with the file that was just saved. */
  deliver(): void {
    if (!this.enabled || this.deps.motion.prefersReducedMotion()) return;
    this.removeCourier();
    this.courier = this.make(
      'penguin-courier',
      `<span class="courier-side">${ROBOT_SIDE_PENGUIN}${CHART_FILE}</span>` +
        `<span class="courier-front">${ROBOT_PENGUIN}</span>`,
    );
    this.deps.stage.appendChild(this.courier);
    this.courierTimer = this.deps.clock.setTimeout(() => this.removeCourier(), COURIER_MS);
  }

  private stayAwake(): void {
    this.napper?.remove();
    this.napper = null;
    if (this.napTimer !== null) this.deps.clock.clearTimeout(this.napTimer);
    this.napTimer = this.enabled ? this.deps.clock.setTimeout(() => this.nap(), IDLE_NAP_MS) : null;
  }

  private nap(): void {
    this.napTimer = null;
    this.napper = this.make('penguin-napper', STONER_PENGUIN);
    this.deps.stage.appendChild(this.napper);
  }

  private removeCourier(): void {
    if (this.courierTimer !== null) this.deps.clock.clearTimeout(this.courierTimer);
    this.courierTimer = null;
    this.courier?.remove();
    this.courier = null;
  }

  private make(className: string, html: string): HTMLElement {
    const el = this.deps.doc.createElement('div');
    el.className = `penguin ${className}`;
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = html;
    return el;
  }
}
