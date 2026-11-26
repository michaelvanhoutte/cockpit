import { describe, expect, it } from 'vitest';
import { chooseMenuPlacement } from '../../src/menuPlacement';

/**
 * F1: where a ⋮ menu opens, from given heights ("Item menu: a ⋮ menu halfway down the screen scrolls though it would
 * fit on the screen", issue 2014). That the menu then really fits the window is measured in a browser, not here.
 */
describe('Menus', () => {
describe('a ⋮ menu opens where all of it fits: below, else above, else beside its button', () => {
  const desk = { long: false, onAPhone: false };

  it.each([
    { case: 'the room below is taller than the menu', menuHeight: 400, roomBelow: 500, roomAbove: 100, expected: 'below' },
    { case: 'the menu is exactly as tall as the room below', menuHeight: 400, roomBelow: 400, roomAbove: 100, expected: 'below' },
    { case: 'the room below is too short and the room above is tall enough', menuHeight: 400, roomBelow: 300, roomAbove: 450, expected: 'above' },
    { case: 'neither side is tall enough but the screen is', menuHeight: 400, roomBelow: 300, roomAbove: 350, expected: 'beside' },
    { case: 'the menu is taller than the whole screen', menuHeight: 2000, roomBelow: 300, roomAbove: 350, expected: 'beside' },
  ])('$case: $expected', ({ expected, ...heights }) => {
    expect(chooseMenuPlacement({ ...heights, ...desk })).toBe(expected);
  });

  it('keeps the below-or-above choice of a long list, which keeps its cap, wherever the room is', () => {
    expect(chooseMenuPlacement({ menuHeight: 400, roomBelow: 300, roomAbove: 350, long: true, onAPhone: false })).toBe('below');
  });

  it('keeps the below-or-above choice on a phone, where the menu fills the width and nothing is beside the button', () => {
    expect(chooseMenuPlacement({ menuHeight: 400, roomBelow: 300, roomAbove: 350, long: false, onAPhone: true })).toBe('below');
  });
});
});
