import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { dayOf, nextRepeatDay, recurringTitle, type RepeatFrequency } from '@cockpit/shared';
import { weekdayDayLabel } from '../dateFormat';
import { LIT_BUTTON, QUIET_BUTTON, STRIP_BUTTON } from './StripChoices';

/**
 * The Repeats chip on the Item form's line, after the due date ("Recurring
 * items: there is no way to make an Item repeat from the Item itself", issue
 * 2234). Its box asks only how often: the schedule counts from the Item's own
 * due date, which the form already holds, and finishing or dismissing the Item
 * makes the next one. A choice is reported, never written here: the form writes
 * it by its usual rule, at once docked and on Save otherwise.
 */

const FREQUENCIES: readonly [RepeatFrequency, string][] = [
  ['daily', 'Daily'],
  ['weekly', 'Weekly'],
  ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'],
  ['yearly', 'Yearly'],
];

const POPOVER =
  'z-floating w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-shade/10 bg-surface p-3 text-sm text-ink shadow-lg';

export interface RepeatsChoice {
  /** How often the Item repeats as the form holds it, or null for an Item that does not. */
  frequency: RepeatFrequency | null;
  /** The Item's due date as the form holds it. */
  dueDate: string | null;
  /** The day the schedule counts from where it has one (a repeating Item's), which the sentence counts on from. */
  anchorOn: string | null;
  /** Repeats it this often, or stops it with null. */
  onRepeat: (frequency: RepeatFrequency | null) => void;
}

export function RepeatsChip({
  frequency: held,
  dueDate,
  anchorOn,
  onRepeat,
  disabled,
  className,
  arrow = true,
}: RepeatsChoice & {
  disabled: boolean;
  /** How the chip is drawn where the line is not the desk's (a phone's chips). */
  className?: ((set: boolean) => string) | undefined;
  arrow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [frequency, setFrequency] = useState<RepeatFrequency>('weekly');
  const running = held !== null;
  const today = dayOf(new Date());
  // The day the next one is due: a period after this one's due date, or after the day it was made to repeat where it has
  // none, and never before today. The same sum the store makes when the Item is finished.
  const nextDue = nextRepeatDay({ frequency, anchorOn: anchorOn ?? dueDate ?? today }, dueDate, today);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        // Opened on what the Item holds: the schedule it is on, or weekly.
        if (next) setFrequency(held ?? 'weekly');
        setOpen(next);
      }}
    >
      <Popover.Trigger
        disabled={disabled}
        title={running ? recurringTitle({ frequency: held, nextOn: anchorOn ?? dueDate ?? today }) : 'Repeats'}
        className={className ? className(running) : `${STRIP_BUTTON} gap-1 ${running ? LIT_BUTTON : QUIET_BUTTON}`}
      >
        <span aria-hidden="true">↻</span>
        {running ? FREQUENCIES.find(([value]) => value === held)?.[1] : 'Repeats'}
        {arrow && <span aria-hidden="true">▾</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className={POPOVER}>
          <div role="radiogroup" aria-label="How often" className="flex flex-col">
            {FREQUENCIES.map(([value, name]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={frequency === value}
                onClick={() => setFrequency(value)}
                className={`flex items-center justify-between rounded-md px-2 py-1 text-left hover:bg-accent-tint ${frequency === value ? 'text-accent-deep' : 'text-ink-soft'}`}
              >
                <span>{name}</span>
                {frequency === value && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
          <p className="mt-2 border-t border-shade/10 px-2 pt-3 text-ink-soft">
            {dueDate
              ? `This one is due ${weekdayDayLabel(dueDate)}. When you finish it, the next is due ${weekdayDayLabel(nextDue)}.`
              : `This one has no due date. When you finish it, the next is due ${weekdayDayLabel(nextDue)}.`}
          </p>
          <div className="mt-3 flex items-center gap-2 px-2">
            {running && (
              <button
                type="button"
                onClick={() => {
                  onRepeat(null);
                  setOpen(false);
                }}
                className="text-over-ink underline-offset-2 hover:underline"
              >
                Stop repeating
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onRepeat(frequency);
                setOpen(false);
              }}
              className="milled ml-auto rounded-md bg-accent px-3 py-1 font-medium text-on-accent hover:bg-accent-hover"
            >
              {running ? 'Save' : 'Repeat'}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
