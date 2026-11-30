import { describe, expect, it } from 'vitest';
import { findClearSpot, placeBeside } from '../../src/domain/card-placement.js';

const stage = { width: 800, height: 600 };
const card = { width: 200, height: 100 };

describe('findClearSpot', () => {
  const target = { left: 100, top: 50, right: 300, bottom: 120 };

  it('skips sides where another box is in the way', () => {
    const neighbour = { left: 320, top: 50, right: 500, bottom: 120 };
    expect(findClearSpot(target, [target], card, stage)).toEqual({ x: 314, y: 50 });
    expect(findClearSpot(target, [target, neighbour], card, stage)).toEqual({ x: 100, y: 134 });
  });

  it('reports when nowhere is clear', () => {
    const everything = { left: 0, top: 0, right: 800, bottom: 600 };
    expect(findClearSpot(target, [everything], card, stage)).toBeNull();
  });
});

describe('placeBeside', () => {
  it('prefers the right, then the left, then below, then above', () => {
    expect(placeBeside({ left: 100, top: 50, right: 300, bottom: 120 }, card, stage)).toEqual({
      x: 314,
      y: 50,
    });
    expect(placeBeside({ left: 500, top: 50, right: 700, bottom: 120 }, card, stage)).toEqual({
      x: 286,
      y: 50,
    });
    expect(placeBeside({ left: 100, top: 50, right: 700, bottom: 120 }, card, stage)).toEqual({
      x: 300,
      y: 134,
    });
    expect(placeBeside({ left: 100, top: 450, right: 700, bottom: 560 }, card, stage)).toEqual({
      x: 300,
      y: 336,
    });
  });

  it('keeps the card inside the stage, even when there is no free side', () => {
    expect(placeBeside({ left: 100, top: 560, right: 300, bottom: 640 }, card, stage).y).toBe(496);
    expect(placeBeside({ left: 0, top: 0, right: 800, bottom: 600 }, card, stage)).toEqual({
      x: 596,
      y: 4,
    });
  });
});
