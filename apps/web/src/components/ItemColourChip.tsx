import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { Swatch } from '@cockpit/shared/board';
import { swatchLabel } from '../panelColour';
import { ColourDot, ColourSwatches } from './ItemColour';
import { MenuContent } from './Menu';
import { LIT_BUTTON, QUIET_BUTTON, STRIP_BUTTON } from './StripChoices';

/**
 * The form's Colour chip, right after Category ("Item colour", issue 2152): a
 * dot in the colour with ▾, or *Colour ▾* in grey with none. A choice is
 * reported, never written here.
 *
 * In a file of its own, apart from the swatches a row's menu draws
 * (`ItemColour.tsx`), because it wears the form's strip buttons, which the
 * form's chunks carry and the first load does not.
 */
export function ColourChip({
  colour,
  onColour,
  disabled,
  className,
  arrow = true,
}: {
  colour: Swatch | null;
  onColour: (colour: Swatch | null) => void;
  disabled: boolean;
  /** How the chip is drawn where the line is not the desk's (a phone's chips). */
  className?: ((set: boolean) => string) | undefined;
  arrow?: boolean;
}) {
  const set = colour !== null;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        disabled={disabled}
        title="Colour"
        aria-label={colour ? `Colour: ${swatchLabel(colour)}` : 'Colour'}
        className={className ? className(set) : `${STRIP_BUTTON} gap-1 ${set ? LIT_BUTTON : QUIET_BUTTON}`}
      >
        {colour ? <ColourDot colour={colour} /> : <span>Colour</span>}
        {arrow && <span aria-hidden="true">▾</span>}
      </DropdownMenu.Trigger>
      <MenuContent align="start">
        <ColourSwatches M={DropdownMenu} current={colour} onPick={onColour} />
      </MenuContent>
    </DropdownMenu.Root>
  );
}
