import { useRef, useState, type ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Popover from '@radix-ui/react-popover';
import { prioritySchema, type Priority, type Day, type StageGroup, type StatusPick } from '@cockpit/shared';
import { statusLines, tickedPick } from '../statusChoices';
import { DEADLINE_PILLS, deadlineOf, dueDateLabel } from '../dueDate';
import { dueSevenDaysOut, dueToday, dueTomorrow } from '../dueDateShortcuts';
import { PRIORITY_FLAG_COLOURS, PRIORITY_LABELS } from '../priority';
import { MenuContent, menuItemSplitClass } from './Menu';
import { WaitChip, WaitPopover, type WaitChoice } from './WaitForReply';
import { WaitingPill } from './WaitingPill';
import { CategoryChip, type CategoryChoice } from './CategoryPicker';
import { ColourChip } from './ItemColourChip';
import { RepeatsChip, type RepeatsChoice } from './RepeatsChip';
import type { Swatch } from '@cockpit/shared/board';

/**
 * The Item's fields on a phone's page, as one row of chips that scrolls
 * sideways, *More…* staying at its right (issue 2478), and wrapping once
 * *More…* has shown the rest ("Edit an
 * Item's status, priority and due date from chips on a phone", issue 787,
 * with the type since taken off). Each says what is set and opens a picker for its own field; a pick
 * changes the form's draft and nothing is written until Save, like every other
 * field there. Loaded only where the form is a page, so the desk never pays
 * for it.
 */

const CHIP = 'inline-flex h-9 max-w-full items-center gap-1 rounded-full px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent-soft/60 disabled:opacity-50';
/** On a phone's page the chips and *More…* are drawn tighter, to hold one row (issue 2478). */
const ROW = 'flex items-center gap-[5px]';
const TIGHT = '[&_button]:!px-[9px] [&_button]:!text-[13px]';
/** A field with nothing set: outline only, named for the field. */
const UNSET = 'border border-shade/20 bg-transparent text-ink-faint';
const SET = 'border border-transparent';
/** A button chip with no field behind it: + Attach, *Email…* and *Split…*. */
const OUTLINE_CHIP = `${CHIP} ${UNSET} hover:border-accent hover:text-ink`;

const days: readonly [string, (now: Date) => Day][] = [
  ['Today', dueToday],
  ['Tomorrow', dueTomorrow],
  ['+7d', dueSevenDaysOut],
];

export interface ItemFormChipsProps {
  /** The status picked, a stage's id where it is In progress at one. */
  status: StatusPick;
  /** The stages Status offers and the name of the one it is at, as on the desk's line ("Board view: an Item's step in a process can't be recorded", issue 1895). */
  stages?: readonly StageGroup[];
  /** What the Status chip says: the Item's status as every screen names it (`statusLabel`, issue 2135). */
  statusName: string;
  /** The endings Status offers in place of Done (`endingChoicesOf`, issues 1956 and 2138). */
  endings?: readonly StageGroup[];
  priority: Priority | null;
  dueDate: string | null;
  disabled: boolean;
  /** A phone's Item page: only the four chips show, and the rest wait behind *More…* (issue 2330). */
  foldTheRest?: boolean;
  onStatus: (status: StatusPick) => void;
  onPriority: (priority: Priority | null) => void;
  onDueDate: (dueDate: string | null) => void;
  /** Opens the file picker. */
  onAttach: () => void;
  /** Opens the photo picker, so Android shows its gallery rather than the Camera and Files menu (issue 2011); absent, no + Photo chip. */
  onPhoto?: (() => void) | undefined;
  /** *Wait for reply…* or *Wait again…*, one more chip, and the question of how long ("Set an Item Waiting for reply", issue 1463); absent where the Item cannot wait. */
  wait?: WaitChoice | undefined;
  /** *Stop waiting*, offered where the Item waits; absent otherwise (issue 1893). */
  onStopWaiting?: (() => void) | undefined;
  /** *Email…* or *Reply…* before + Attach, and *Split…* after it, each given the class that draws it as a chip ("Item form: Split… and Email… take a row each under the description, squeezing it — move them onto the fields line beside Wait for reply… and + Attach", issue 1935). */
  email?: ((className: string) => ReactNode) | undefined;
  split?: ((className: string) => ReactNode) | undefined;
  /** The Category chip after Status, as on the desk's line ("Item categories", issue 1997). */
  category?: CategoryChoice | undefined;
  /** The Colour chip right after Category ("Item colour", issue 2152). */
  colour?: { colour: Swatch | null; onColour: (colour: Swatch | null) => void } | undefined;
  /** The Repeats chip after the due date, which opens the same box as the desk's ("Recurring items: there is no way to make an Item repeat from the Item itself", issue 2234); absent where the Item takes no schedule. */
  repeats?: RepeatsChoice | undefined;
}

function Ticked({ on }: { on: boolean }) {
  return on ? <span aria-hidden="true">✓</span> : null;
}

export default function ItemFormChips(props: ItemFormChipsProps) {
  const { status, priority, dueDate, disabled } = props;
  const stages = props.stages ?? [];
  const { statusName } = props;
  const deadline = deadlineOf(dueDate, Date.now());
  const dueText = dueDateLabel(dueDate);
  const [dueOpen, setDueOpen] = useState(false);
  const chooseDue = (next: string | null) => {
    props.onDueDate(next);
    setDueOpen(false);
  };
  const [waitOpen, setWaitOpen] = useState(false);
  /** Status, category, priority and due date are the chips; the rest wait behind *More…* (issue 2330). */
  const [more, setMore] = useState(false);
  /** The pill the question opens beside, once the Item waits. */
  const pill = useRef<HTMLButtonElement>(null);

  const folded = !!props.foldTheRest && !more;

  return (
    <div className={`${folded ? ROW : 'flex flex-wrap items-center gap-2'}${props.foldTheRest ? ` ${TIGHT}` : ''}`} role="group" aria-label="Fields">
      {/* Folded, the four fields are a row of their own that scrolls; the padding keeps a focus ring from being cut off. */}
      <div data-fields-row="" className={folded ? `-m-0.5 ${ROW} min-w-0 overflow-x-auto p-0.5 [scrollbar-width:none] [&>*]:flex-none [&>*]:whitespace-nowrap` : 'contents'}>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger disabled={disabled} className={`${CHIP} ${SET} bg-shade/5 text-ink`}>
          {statusName}
        </DropdownMenu.Trigger>
        <MenuContent align="start" long>
          {statusLines(stages, props.endings ?? []).map((line, _, lines) =>
            'heading' in line ? (
              <div key={`${line.ending ? 'ending-' : ''}heading-${line.heading}`} className="px-2 pt-1.5 pb-0.5 text-xs text-ink-faint">
                {line.heading}
              </div>
            ) : (
              <DropdownMenu.Item
                key={line.pick}
                role="menuitemradio"
                aria-checked={line.pick === tickedPick(status, lines)}
                className={menuItemSplitClass}
                onSelect={() => {
                  if (line.pick !== tickedPick(status, lines)) props.onStatus(line.pick);
                }}
              >
                <span>{line.name}</span>
                <Ticked on={line.pick === tickedPick(status, lines)} />
              </DropdownMenu.Item>
            ),
          )}
        </MenuContent>
      </DropdownMenu.Root>

      {props.category && (
        <CategoryChip
          disabled={disabled}
          arrow={false}
          className={(set) => `${CHIP} ${set ? `${SET} bg-accent-tint text-accent-deep` : UNSET}`}
          {...props.category}
        />
      )}

      {!props.foldTheRest && props.colour && (
        <ColourChip
          disabled={disabled}
          arrow={false}
          className={(set) => `${CHIP} ${set ? `${SET} bg-accent-tint text-accent-deep` : UNSET}`}
          {...props.colour}
        />
      )}

      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          disabled={disabled}
          {...(priority ? { 'aria-label': `${PRIORITY_LABELS[priority]} priority` } : {})}
          className={`${CHIP} ${
            priority ? `${SET} ${PRIORITY_FLAG_COLOURS[priority]} text-white` : UNSET
          }`}
        >
          {priority ? (
            <>
              <span aria-hidden="true">⚑</span>
              <span aria-hidden="true">{PRIORITY_LABELS[priority]}</span>
            </>
          ) : (
            'Priority'
          )}
        </DropdownMenu.Trigger>
        <MenuContent align="start">
          <DropdownMenu.Item
            role="menuitemradio"
            aria-checked={priority === null}
            className={menuItemSplitClass}
            onSelect={() => props.onPriority(null)}
          >
            <span>No priority</span>
            <Ticked on={priority === null} />
          </DropdownMenu.Item>
          {prioritySchema.options.map((level) => (
            <DropdownMenu.Item
              key={level}
              role="menuitemradio"
              aria-checked={level === priority}
              className={menuItemSplitClass}
              onSelect={() => props.onPriority(level)}
            >
              <span>{PRIORITY_LABELS[level]}</span>
              <Ticked on={level === priority} />
            </DropdownMenu.Item>
          ))}
        </MenuContent>
      </DropdownMenu.Root>

      {/* Once the Item repeats its Repeats chip is its only date control ("Repeating Items: the Repeats box shows a due date you can’t set there…", issue 2287). */}
      {!props.repeats?.frequency && (
        <Popover.Root open={dueOpen} onOpenChange={setDueOpen}>
          <Popover.Trigger
            disabled={disabled}
            className={`${CHIP} ${
              dueDate === null
                ? UNSET
                : deadline
                  ? `${DEADLINE_PILLS[deadline.level]} ${deadline.level === 'week' ? '' : 'border border-transparent'}`
                  : `${SET} bg-shade/5 text-ink`
            }`}
          >
            {dueDate === null ? 'Due date' : (deadline?.label ?? `Due ${dueText ?? dueDate}`)}
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={4}
              role="group"
              aria-label="Due date"
              className="z-floating flex w-64 flex-col gap-2 rounded-md border border-shade/10 bg-surface p-3 shadow-lg"
            >
              <div className="flex gap-2">
                {days.map(([name, dayOf]) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => chooseDue(dayOf(new Date()))}
                    className="h-9 flex-1 rounded-md border border-shade/10 text-sm text-ink hover:border-accent hover:bg-accent-tint"
                  >
                    {name}
                  </button>
                ))}
              </div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-ink-faint">
                Pick a date
                <input
                  type="date"
                  value={dueDate ?? ''}
                  // Held, not chosen: a typed date reports a whole value after its first digit, so the popover stays open until it is dismissed.
                  onChange={(e) => {
                    if (e.target.value) props.onDueDate(e.target.value);
                  }}
                  className="mt-1 h-9 w-full rounded-md border border-shade/10 bg-field px-3 text-sm font-normal normal-case tracking-normal text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40"
                />
              </label>
              {dueDate !== null && (
                <button
                  type="button"
                  onClick={() => chooseDue(null)}
                  className="h-9 rounded-md text-sm text-over-ink hover:bg-over/10"
                >
                  Clear
                </button>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      </div>
      {folded && (
        <button type="button" onClick={() => setMore(true)} className={`${OUTLINE_CHIP} flex-none`}>
          More…
        </button>
      )}
      {!folded && (
        <>
          {props.colour && (
            <ColourChip
              disabled={disabled}
              arrow={false}
              className={(set) => `${CHIP} ${set ? `${SET} bg-accent-tint text-accent-deep` : UNSET}`}
              {...props.colour}
            />
          )}

          {props.repeats && (
            <RepeatsChip
              disabled={disabled}
              arrow={false}
              className={(set) => `${CHIP} ${set ? `${SET} bg-accent-tint text-accent-deep` : UNSET}`}
              {...props.repeats}
            />
          )}

          {props.wait?.waitingSince && props.onStopWaiting ? (
            // The pill takes the chip's place while the Item waits, and is the wait's control (issue 1953).
            <>
              <WaitingPill
                ref={pill}
                waitingSince={props.wait.waitingSince}
                disabled={disabled}
                className={`${CHIP} ${SET} bg-shade/5 text-ink`}
                onWaitAgain={() => setWaitOpen(true)}
                onStopWaiting={props.onStopWaiting}
              />
              {waitOpen && <WaitPopover anchor={pill} onClose={() => setWaitOpen(false)} {...props.wait} />}
            </>
          ) : (
            props.wait && (
            <WaitChip
              open={waitOpen}
              onOpenChange={setWaitOpen}
              disabled={disabled}
              className={`${CHIP} ${UNSET} hover:border-accent hover:text-ink`}
              {...props.wait}
            />
            )
          )}

          {props.email?.(OUTLINE_CHIP)}

          <button type="button" disabled={disabled} onClick={props.onAttach} className={OUTLINE_CHIP}>
            + Attach
          </button>
          {props.onPhoto && (
            <button type="button" disabled={disabled} onClick={props.onPhoto} className={OUTLINE_CHIP}>
              + Photo
            </button>
          )}

          {props.split?.(OUTLINE_CHIP)}
        </>
      )}
    </div>
  );
}
