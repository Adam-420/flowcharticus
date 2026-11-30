import type { ClockPort } from '../../application/ports.js';

export type PanelName = 'outline' | 'side';

/** Matches the layer transition, and the panel slide timing in styles.css. */
export const SLIDE_MS = 240;

/**
 * Marks the root element with data-sliding-<panel> while a panel moves, which is what
 * enables the CSS transition, and lets the canvas follow its changing size.
 */
export class PanelSlider {
  private readonly root: HTMLElement;
  private readonly clock: ClockPort;
  private readonly running = new Map<PanelName, number>();

  constructor(root: HTMLElement, clock: ClockPort) {
    this.root = root;
    this.clock = clock;
  }

  /**
   * Call in the same tick as the panel's state change. follow runs on every frame of the
   * slide and once more when it has finished.
   */
  slide(panel: PanelName, follow: () => void): void {
    const attribute = `data-sliding-${panel}`;
    const previous = this.running.get(panel);
    if (previous !== undefined) this.clock.clearTimeout(previous);
    this.root.setAttribute(attribute, '');

    const timer = this.clock.setTimeout(() => {
      this.running.delete(panel);
      this.root.removeAttribute(attribute);
      follow();
    }, SLIDE_MS);
    this.running.set(panel, timer);

    // Stops once this slide has finished or a newer one has replaced it
    const frame = (): void => {
      if (this.running.get(panel) !== timer) return;
      follow();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}
