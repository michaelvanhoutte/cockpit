import type * as DropdownMenu from '@radix-ui/react-dropdown-menu';
// From the main entry point, not `@cockpit/shared/board`: a row's menu is in the first load, and the board's contract is not.
import { SWATCHES, type Swatch } from '@cockpit/shared';
import { swatchInk, swatchLabel } from '../panelColour';
import { menuItemSplitClass } from './Menu';

/**
 * An Item's colour ("Item colour: an Item can't carry a mark of your own",
 * issue 2152): the eight swatches in a grid of four, then *None* with a tick,
 * drawn into whichever menu opens them (a row's, the selection bar's, the form's
 * chip). What a choice does is the caller's, so this only reports it.
 */

/** The dot a colour is shown as beside a menu line or in a chip. */
export function ColourDot({ colour, className = 'size-2.5' }: { colour: Swatch; className?: string }) {
  return <span aria-hidden="true" className={`${className} shrink-0 rounded-full`} style={{ background: swatchInk(colour) }} />;
}

/** The eight swatches and *None*, for the caller's submenu or menu to hold. */
export function ColourSwatches({
  M,
  current,
  mixed = false,
  onPick,
}: {
  M: Pick<typeof DropdownMenu, 'Item'>;
  /** The colour shared by what is being coloured, or `null` for none. */
  current: Swatch | null;
  /** Several Items with different colours: nothing is marked. */
  mixed?: boolean;
  onPick: (colour: Swatch | null) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-4 gap-1 p-1">
        {SWATCHES.map((one) => {
          const ticked = !mixed && current === one;
          return (
            <M.Item
              key={one}
              role="menuitemradio"
              aria-checked={ticked}
              aria-label={swatchLabel(one)}
              title={swatchLabel(one)}
              onSelect={() => onPick(one)}
              className="flex size-9 cursor-pointer items-center justify-center rounded-md outline-none data-[highlighted]:bg-accent-tint"
            >
              <span
                className={`size-5 rounded-full border-2 ${ticked ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''}`}
                style={{ background: swatchInk(one), borderColor: swatchInk(one) }}
              />
            </M.Item>
          );
        })}
      </div>
      <M.Item role="menuitemradio" aria-checked={!mixed && current === null} className={menuItemSplitClass} onSelect={() => onPick(null)}>
        <span>None</span>
        {!mixed && current === null && <span aria-hidden="true">✓</span>}
      </M.Item>
    </>
  );
}
