/** Where a ⋮ menu opens ("Item menu: a ⋮ menu halfway down the screen scrolls though it would fit", issue 2014). */
export type MenuPlacement = 'below' | 'above' | 'beside';

/**
 * Below its button when the whole menu fits there, else above, else beside the
 * button, where Radix's shift along the screen moves it up until it fits the
 * window. Only a menu taller than the window still scrolls.
 *
 * A menu marked `long` keeps its cap and scrolls wherever it opens, so it keeps
 * Radix's own below-or-above choice. So does a phone, where the menu fills the
 * width and there is no room beside the button.
 */
export function chooseMenuPlacement({
  menuHeight,
  roomBelow,
  roomAbove,
  long,
  onAPhone,
}: {
  menuHeight: number;
  roomBelow: number;
  roomAbove: number;
  long: boolean;
  onAPhone: boolean;
}): MenuPlacement {
  if (long || onAPhone) return 'below';
  if (menuHeight <= roomBelow) return 'below';
  if (menuHeight <= roomAbove) return 'above';
  return 'beside';
}
