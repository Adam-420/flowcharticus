import type { Point, Rect } from './types.js';

/** A box in screen coordinates. */
export interface ScreenBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const GAP = 14;
const MARGIN = 4;

const clamp = (value: number, size: number, limit: number): number =>
  Math.max(MARGIN, Math.min(value, limit - size - MARGIN));

const overlaps = (spot: Point, card: Rect, box: ScreenBox): boolean =>
  spot.x < box.right &&
  spot.x + card.width > box.left &&
  spot.y < box.bottom &&
  spot.y + card.height > box.top;

/**
 * A place for the card that is inside the stage and covers none of the boxes: right, left,
 * below or above the target, or else against the right edge. Null if there is no such place.
 */
export function findClearSpot(
  target: ScreenBox,
  boxes: readonly ScreenBox[],
  card: Rect,
  stage: Rect,
): Point | null {
  const beside = clamp(target.top, card.height, stage.height);
  const across = clamp((target.left + target.right - card.width) / 2, card.width, stage.width);
  const candidates: Point[] = [
    { x: target.right + GAP, y: beside },
    { x: target.left - GAP - card.width, y: beside },
    { x: across, y: target.bottom + GAP },
    { x: across, y: target.top - GAP - card.height },
    { x: stage.width - card.width - MARGIN, y: beside },
    // Further down the right edge, under whatever is already there
    ...boxes.map((box) => ({ x: stage.width - card.width - MARGIN, y: box.bottom + GAP })),
  ];
  const fits = (spot: Point): boolean =>
    spot.x >= MARGIN &&
    spot.y >= MARGIN &&
    spot.x + card.width <= stage.width - MARGIN &&
    spot.y + card.height <= stage.height - MARGIN &&
    !boxes.some((box) => overlaps(spot, card, box));
  return candidates.find(fits) ?? null;
}

/**
 * Puts a card next to a box without covering it: right, left, below, then above. If it
 * fits nowhere, it goes on the right and is pulled back inside the stage.
 */
export function placeBeside(box: ScreenBox, card: Rect, stage: Rect): Point {
  const beside = clamp(box.top, card.height, stage.height);
  const across = clamp((box.left + box.right - card.width) / 2, card.width, stage.width);
  const right = box.right + GAP;
  const left = box.left - GAP - card.width;
  const below = box.bottom + GAP;
  const above = box.top - GAP - card.height;

  if (right + card.width <= stage.width - MARGIN) return { x: right, y: beside };
  if (left >= MARGIN) return { x: left, y: beside };
  if (below + card.height <= stage.height - MARGIN) return { x: across, y: below };
  if (above >= MARGIN) return { x: across, y: above };
  return { x: clamp(right, card.width, stage.width), y: beside };
}
