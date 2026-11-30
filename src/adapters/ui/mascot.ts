import type { ClockPort } from '../../application/ports.js';

export type PanelName = 'outline' | 'side';

/** Must match the mushroom-shove animation length in styles.css. */
export const MASCOT_DURATION_MS = 800;

const MOUTHS = {
  flat: '<path d="M250 851H320"/>',
  tongue: '<path d="M267 853v13a18 18 0 0 0 36 0v-13" fill="#ff80b3"/><path d="M250 853H320"/>',
  grin:
    '<path d="M257 840h56v19a28 28 0 0 1-56 0z" fill="#28220b"/>' +
    '<path d="M260 871q25-27 50 0q-9 16-25 16t-25-16z" fill="#ff5757"/>',
  ooh: '<circle cx="285" cy="856" r="16" fill="#28220b"/>',
} as const;

const MUSHROOMS: readonly { readonly cap: string; readonly mouth: keyof typeof MOUTHS }[] = [
  { cap: '#ffd42a', mouth: 'flat' },
  { cap: '#9955ff', mouth: 'tongue' },
  { cap: '#37c837', mouth: 'grin' },
  { cap: '#ff0000', mouth: 'ooh' },
];

function eye(x: number): string {
  return (
    `<circle cx="${x}" cy="827" r="22" fill="#000"/>` +
    `<circle cx="${x + 4}" cy="829" r="14" fill="#fff" stroke="none"/>`
  );
}

function mushroomSvg(cap: string, mouth: keyof typeof MOUTHS): string {
  return (
    `<svg viewBox="70 558 428 500" stroke="#000" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">` +
    `<g fill="#f4eed7"><circle cx="158" cy="880" r="53"/><circle cx="407" cy="880" r="53"/>` +
    `<path d="M184 777C188 762 200 755 215 755H350C368 755 379 765 383 778L396 828L420 932` +
    `C426 962 431 993 431 1013C431 1038 424 1049 409 1050C380 1052 320 1054 309 1050` +
    `C298 1044 290 1022 286 1000C281 1022 273 1044 262 1050C250 1054 190 1051 163 1050` +
    `C149 1049 142 1037 142 1012C142 990 146 960 150 933L173 829Z"/></g>` +
    `<path fill="${cap}" d="M87 771C80 771 75 766 75.5 759C82 650 173 562.5 283.5 562.5` +
    `S485 650 491.5 759C492 766 487 771 480 771Z"/>` +
    eye(215) +
    eye(354) +
    `<g fill="none">${MOUTHS[mouth]}</g></svg>`
  );
}

/**
 * Sends a little mushroom to push a panel shut or drag it open. While it works, the
 * root element carries data-sliding-<panel>, which is what lets the panel slide.
 */
export class MascotController {
  private readonly doc: Document;
  private readonly host: HTMLElement;
  private readonly clock: ClockPort;
  private readonly random: () => number;

  private timer: number | null = null;
  private pending: (() => void)[] = [];

  constructor(
    doc: Document,
    host: HTMLElement,
    clock: ClockPort,
    random: () => number = Math.random,
  ) {
    this.doc = doc;
    this.host = host;
    this.clock = clock;
    this.random = random;
  }

  /** Call in the same tick as the panel's state change. onDone runs once the slide is over. */
  play(panel: PanelName, closing: boolean, onDone: () => void): void {
    this.removeMushroom();
    if (this.timer !== null) this.clock.clearTimeout(this.timer);

    this.doc.documentElement.setAttribute(`data-sliding-${panel}`, '');
    const pick = MUSHROOMS[Math.floor(this.random() * MUSHROOMS.length)] ?? MUSHROOMS[0]!;
    const el = this.doc.createElement('div');
    el.className = `mascot at-${panel} ${closing ? 'closing' : 'opening'}`;
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = mushroomSvg(pick.cap, pick.mouth);
    this.host.appendChild(el);

    // Callbacks from an interrupted slide are kept, so no panel misses its refit
    this.pending.push(onDone);
    this.timer = this.clock.setTimeout(() => this.finish(), MASCOT_DURATION_MS);
  }

  private finish(): void {
    this.timer = null;
    this.removeMushroom();
    this.doc.documentElement.removeAttribute('data-sliding-outline');
    this.doc.documentElement.removeAttribute('data-sliding-side');
    for (const done of this.pending.splice(0)) done();
  }

  private removeMushroom(): void {
    this.host.querySelector('.mascot')?.remove();
  }
}
