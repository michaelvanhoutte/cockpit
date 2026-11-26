import { describe, expect, it } from 'vitest';
import { isOutside, overlap, placeBelowOrAbove } from '../../src/floatingList';

/**
 * F1: where the Panel list goes, as sums over bands of the screen. That it is
 * drawn there, over the rows below the field and whole inside the window, is the
 * walks in tests/e2e/workspace-capture.test.ts and item-editing.test.ts; the
 * phone's keyboard cannot be raised in a test browser, so the room it leaves is
 * only checked here, as a screen that ends higher.
 */

const FIELD = { top: 300, bottom: 330 };
const GAP = 4;
const EDGE = 8;
const place = (room: { top: number; bottom: number }, natural: number, field = FIELD) =>
  placeBelowOrAbove(field, room, natural, GAP, EDGE);

describe('Capture', () => {
  describe('the Panel list opens where it can be seen whole, and scrolls within itself for the room it has', () => {
    it.each([
      { situation: 'there is room under the field', room: { top: 0, bottom: 720 }, natural: 200, expected: { underneath: true, height: 200, top: 334 } },
      {
        situation: 'the list is taller than the room under the field and there is more room above',
        room: { top: 0, bottom: 420 },
        natural: 200,
        expected: { underneath: false, height: 200, top: 96 },
      },
      {
        situation: 'neither side holds it, so it takes the roomier side and scrolls there',
        room: { top: 200, bottom: 400 },
        natural: 224,
        expected: { underneath: false, height: 88, top: 208 },
      },
      {
        situation: 'a phone keyboard has taken the lower part of the screen',
        room: { top: 0, bottom: 400 },
        natural: 150,
        expected: { underneath: false, height: 150, top: 146 },
      },
      {
        situation: 'a window that cuts off what overflows ends just under the field',
        room: { top: 0, bottom: 345 },
        natural: 150,
        expected: { underneath: false, height: 150, top: 146 },
      },
    ])('is drawn as it should be when $situation', ({ room, natural, expected }) => {
      expect(place(room, natural)).toEqual(expected);
    });

    it('is never taller than the room, and never negative', () => {
      const { height } = place({ top: 295, bottom: 335 }, 224);
      expect(height).toBe(0);
    });
  });

  describe('the Panel list is hidden while its field is scrolled out of sight', () => {
    it.each([
      { situation: 'above the visible part', field: { top: 10, bottom: 40 }, expected: true },
      { situation: 'below the visible part', field: { top: 500, bottom: 530 }, expected: true },
      { situation: 'half inside the visible part', field: { top: 90, bottom: 120 }, expected: false },
      { situation: 'inside the visible part', field: { top: 200, bottom: 230 }, expected: false },
    ])('is $expected when the field is $situation', ({ field, expected }) => {
      expect(isOutside(field, overlap({ top: 100, bottom: 400 }, { top: 0, bottom: 720 }))).toBe(expected);
    });
  });
});
