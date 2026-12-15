import { forwardRef, useRef } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { momentWeekdayDayLabel } from '../dateFormat';
import { MenuContent, menuItemClass } from './Menu';

/**
 * *Waiting since <date>*, the control of the wait ("Waiting for reply: the wait
 * is set and ended from the Status menu though it is not a status", issue 1953):
 * a click opens *Wait again…* and *Stop waiting*. The wait is no status, so
 * Status offers neither; on a row, on the form's line and chips, and on a phone's
 * page whose chips could not load this pill is where they are. What either does is the caller's.
 */
export const WaitingPill = forwardRef<
  HTMLButtonElement,
  {
    waitingSince: string;
    /** The pill's look, which differs between a row, the form's line and a phone's chips. */
    className: string;
    disabled?: boolean;
    /** Held by a caller that has to close the menu from outside; left to the pill otherwise. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onWaitAgain: () => void;
    onStopWaiting: () => void;
  }
>(function WaitingPill({ waitingSince, className, disabled = false, open, onOpenChange, onWaitAgain, onStopWaiting }, ref) {
  /** That the menu is closing to open the question, which takes the focus itself. */
  const asking = useRef(false);
  return (
    <DropdownMenu.Root {...(open === undefined ? {} : { open })} {...(onOpenChange ? { onOpenChange } : {})}>
      <DropdownMenu.Trigger ref={ref} disabled={disabled} className={className}>
        Waiting since {momentWeekdayDayLabel(waitingSince)}
      </DropdownMenu.Trigger>
      <MenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          if (!asking.current) return;
          asking.current = false;
          event.preventDefault();
        }}
      >
        <DropdownMenu.Item
          className={menuItemClass}
          onSelect={() => {
            asking.current = true;
            onWaitAgain();
          }}
        >
          Wait again…
        </DropdownMenu.Item>
        <DropdownMenu.Item className={menuItemClass} onSelect={onStopWaiting}>
          Stop waiting
        </DropdownMenu.Item>
      </MenuContent>
    </DropdownMenu.Root>
  );
});
