import type { ChartQueries, EditSession, EditingPort } from '../../application/inbound-ports.js';
import {
  DEFAULT_LAYOUT,
  type LayoutSettings,
  type LayoutStyle,
} from '../../domain/symmetric-layout.js';
import type { LayoutPreferencesPort } from '../ui-ports.js';
import { requireElement } from './dom-utils.js';

const SLIDERS = ['across', 'along', 'ring', 'turn'] as const;

/** What this needs of the application. */
type SymPanelStore = Pick<ChartQueries, 'getState' | 'getCurrentLayer' | 'getTurnPositions'> &
  Pick<EditingPort, 'beginEditSession'>;

/**
 * The Sym panel. Every change is applied to the chart straight away, and everything done while
 * it is open is undone together.
 */
export class SymPanelController {
  private readonly button: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly flip: HTMLInputElement;
  private settings: LayoutSettings;
  /** Open for as long as the panel is. */
  private session: EditSession | null = null;

  constructor(
    private readonly doc: Document,
    private readonly store: SymPanelStore,
    private readonly preferences: LayoutPreferencesPort,
    private readonly fitView: () => void,
  ) {
    this.button = requireElement<HTMLButtonElement>(doc, 'z-sym');
    this.panel = requireElement<HTMLElement>(doc, 'sym-panel');
    this.flip = requireElement<HTMLInputElement>(doc, 'sym-flip');
    this.settings = preferences.loadLayout() ?? DEFAULT_LAYOUT;
    this.bind();
  }

  isOpen(): boolean {
    return !this.panel.hidden;
  }

  /** Opening alone leaves the chart as it is. */
  setOpen(open: boolean): void {
    this.panel.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
    this.session?.end();
    this.session = open ? this.store.beginEditSession() : null;
    if (!open) return;
    // A layer shows its own settings; one never arranged starts from the last ones used
    this.settings =
      this.store.getCurrentLayer().layer.layout ?? this.preferences.loadLayout() ?? this.settings;
    this.sync();
  }

  private bind(): void {
    this.button.addEventListener('click', () => this.setOpen(!this.isOpen()));

    this.panel.addEventListener('click', (event) => {
      const choice = (event.target as Element).closest<HTMLElement>('[data-layout]');
      if (!choice) return;
      this.apply({ style: choice.dataset.layout as LayoutStyle });
      this.finish();
    });

    for (const name of SLIDERS) {
      const slider = this.slider(name);
      slider.addEventListener('input', () => this.apply({ [name]: Number(slider.value) }));
      // Fitted on release only: re-fitting during a drag would hide the change in spacing
      slider.addEventListener('change', () => this.finish());
    }
    this.flip.addEventListener('change', () => {
      this.apply({ flip: this.flip.checked });
      this.finish();
    });

    // A press anywhere else closes it, including on the canvas
    this.doc.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target as Node;
        const inside = this.panel.contains(target) || this.button.contains(target);
        if (this.isOpen() && !inside) this.setOpen(false);
      },
      true,
    );
  }

  private apply(change: Partial<LayoutSettings>): void {
    const { mode, path } = this.store.getState();
    if (mode !== 'edit' || !this.session) return;
    this.settings = { ...this.settings, ...change };
    const { style, ...options } = this.settings;
    this.session.apply({ type: 'ARRANGE_LAYER', path, style, options });
    this.sync();
  }

  private finish(): void {
    this.preferences.saveLayout(this.settings);
    this.fitView();
  }

  private slider(name: (typeof SLIDERS)[number]): HTMLInputElement {
    return requireElement<HTMLInputElement>(this.doc, `sym-${name}`);
  }

  /** Shows the controls that suit the chosen style, set to the current values. */
  private sync(): void {
    const { style } = this.settings;
    for (const button of this.panel.querySelectorAll<HTMLElement>('[data-layout]')) {
      button.setAttribute('aria-pressed', String(button.dataset.layout === style));
    }
    for (const row of this.panel.querySelectorAll<HTMLElement>('[data-for]')) {
      row.hidden = (row.dataset.for === 'radial') !== (style === 'radial');
    }

    const positions = this.store.getTurnPositions();
    this.slider('turn').max = String(positions - 1);
    const turn = this.settings.turn % positions;
    for (const name of SLIDERS) {
      this.slider(name).value = String(name === 'turn' ? turn : this.settings[name]);
    }
    requireElement(this.doc, 'sym-degrees').textContent =
      `${Math.round((turn * 360) / positions)}\u00b0`;
    this.flip.checked = this.settings.flip;
  }
}
