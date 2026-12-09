import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { Priority, StageGroup, StatusPick } from '@cockpit/shared';
import { WaitingPill } from './WaitingPill';
import { statusLines, tickedPick } from '../statusChoices';
import { MenuContent, menuItemSplitClass } from './Menu';
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import type { WaitChoice } from './WaitForReply';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';
import { DueChips, PriorityFlags, QUIET_BUTTON, STRIP_BUTTON, categoryChipClass } from './StripChoices';
import type { CategoryChoice } from './CategoryPicker';
import { ColourChip } from './ItemColourChip';
import { RepeatsChip, type RepeatsChoice } from './RepeatsChip';
import type { Swatch } from '@cockpit/shared/board';

/** The *Wait for reply…* chip and its popover, fetched behind the line so the entry does not carry them ("Set an Item Waiting for reply", issue 1463). */
const WaitChip = lazy(() => import('./WaitForReply').then((loaded) => ({ default: loaded.WaitChip })));

/** The same question opened from the *Waiting since* pill, fetched with it. */
const WaitPopover = lazy(() => import('./WaitForReply').then((loaded) => ({ default: loaded.WaitPopover })));

/** The Category chip and its picker, fetched behind the line as *Wait for reply…* is ("Item categories", issue 1997). */
const CategoryChip = lazy(() => import('./CategoryPicker').then((loaded) => ({ default: loaded.CategoryChip })));

/** + Attach's look, shared by *Email…* and *Split…* beside it. */
const LINE_BUTTON = `${STRIP_BUTTON} ${QUIET_BUTTON} text-ink-soft`;

/**
 * The Item form's status, priority and due date on one line at a desk, docked
 * and modal alike ("Set status, priority and due date on one line in the Item
 * form at a desk", issue 1102): a Status chip, the Category chip ("Item
 * categories", issue 1997), then the flags and Due chips as
 * Capture's strip draws them. What a choice does is the form's - written at
 * once when docked, held until Save in the modal - so this only reports it.
 * *Wait for reply…* follows the Due chips, then *Email…* or *Reply…*, then + Attach
 * and last *Split…* ("Move Split… and Email… onto the fields line of an Item's
 * form", issue 1935), the last two in + Attach's own style. **Waiting is no
 * status** ("Board view: setting an Item waiting takes it out of In progress",
 * issue 1893): Status offers statuses only. *Wait for reply…* asks how long, and
 * once the Item waits the *Waiting since* pill takes the chip's place and opens
 * *Wait again…* and *Stop waiting* (issue 1953).
 */
export function ItemFormLine({
  status,
  stages = [],
  statusName,
  endings = [],
  priority,
  dueDate,
  disabled,
  onStatus,
  onPriority,
  onDueDate,
  wait,
  onStopWaiting,
  onAttach,
  email,
  split,
  category,
  colour,
  repeats,
}: {
  /** The Repeats chip right after the due date, and what its box reports ("Recurring items: there is no way to make an Item repeat from the Item itself", issue 2234); absent where the Item takes no schedule. */
  repeats?: RepeatsChoice | undefined;
  /** The Category chip right after Status, and what its picker reports ("Item categories", issue 1997); absent where the form has no Item to suggest from. */
  category?: CategoryChoice | undefined;
  /** The Colour chip right after Category, and what it reports ("Item colour", issue 2152). */
  colour?: { colour: Swatch | null; onColour: (colour: Swatch | null) => void } | undefined;
  /** The status picked, a stage's id where it is In progress at one. */
  status: StatusPick;
  /** The stages of the Panels the Item is filed on (`stageChoicesOf`), and the name of the one it is at, offered and said as the row's Status does ("Board view: an Item's step in a process can't be recorded", issue 1895). */
  stages?: readonly StageGroup[];
  /** What the Status chip says: the Item's status as every screen names it (`statusLabel`, issue 2135). */
  statusName: string;
  /** The endings Status offers in place of Done (`endingChoicesOf`, issues 1956 and 2138). */
  endings?: readonly StageGroup[];
  priority: Priority | null;
  dueDate: string | null;
  disabled: boolean;
  onStatus: (status: StatusPick) => void;
  onPriority: (priority: Priority | null) => void;
  onDueDate: (dueDate: string | null) => void;
  /** *Wait for reply…* or *Wait again…*; absent where the Item cannot wait. */
  wait?: WaitChoice | undefined;
  /** *Stop waiting*, offered where the Item waits; absent otherwise. */
  onStopWaiting?: (() => void) | undefined;
  /** Opens the file picker: attaching is on the line whichever tab is open ("Give an Item's attachments a tab of their own", issue 1410). */
  onAttach: () => void;
  /** *Email…* or *Reply…* before + Attach, and *Split…* after it, each given the class that draws it as + Attach is drawn; absent where the Item has neither. */
  email?: ((className: string) => ReactNode) | undefined;
  split?: ((className: string) => ReactNode) | undefined;
}) {
  const [waitFailed, setWaitFailed] = useState(false);
  const [categoryFailed, setCategoryFailed] = useState(false);
  const [waitOpen, setWaitOpen] = useState(false);
  /** The pill the question opens beside, once the Item waits. */
  const pill = useRef<HTMLButtonElement>(null);
  // A failure belongs to the control that met it: the chip or the pill, so it goes when the wait flips between them.
  const waits = Boolean(wait?.waitingSince);
  useEffect(() => {
    setWaitFailed(false);
    setWaitOpen(false);
  }, [waits]);

  return (
    <div role="group" aria-label="Fields" className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          disabled={disabled}
          title="Status"
          className={`${STRIP_BUTTON} ${QUIET_BUTTON} gap-1 text-ink`}
        >
          {statusName}
          <span aria-hidden="true">▾</span>
        </DropdownMenu.Trigger>
        <MenuContent align="start" long>
          {statusLines(stages, endings).map((line, _, lines) =>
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
                if (line.pick !== tickedPick(status, lines)) onStatus(line.pick);
              }}
            >
              <span>{line.name}</span>
              {line.pick === tickedPick(status, lines) && <span aria-hidden="true">✓</span>}
            </DropdownMenu.Item>
            ),
          )}
        </MenuContent>
      </DropdownMenu.Root>
      {category &&
        (categoryFailed ? (
          <span role="alert" className="text-sm text-over-ink">
            Category could not load. Reload Cockpit to try again.
          </span>
        ) : (
          <WhateverTheQuestionDoes onFailure={() => setCategoryFailed(true)}>
            {/* Its own look while it loads, so the line does not jump. */}
            <Suspense
              fallback={
                <span className={categoryChipClass(category.category !== null)}>
                  {category.category ?? 'Category'} <span aria-hidden="true">▾</span>
                </span>
              }
            >
              <CategoryChip disabled={disabled} {...category} />
            </Suspense>
          </WhateverTheQuestionDoes>
        ))}
      {colour && <ColourChip disabled={disabled} {...colour} />}
      <PriorityFlags priority={priority} onPriority={onPriority} disabled={disabled} />
      {/* Once the Item repeats its Repeats chip is its only date control: the date is worked out from the schedule ("Repeating Items: the Repeats box shows a due date you can’t set there…", issue 2287). */}
      {!repeats?.frequency && <DueChips due={dueDate} onDue={onDueDate} disabled={disabled} />}
      {/* Repeats, right after the due date ("Recurring items: there is no way to make an Item repeat from the Item itself", issue 2234). */}
      {repeats && <RepeatsChip disabled={disabled} {...repeats} />}
      {wait?.waitingSince && onStopWaiting ? (
        // The pill takes the chip's place while the Item waits, and is the wait's control (issue 1953).
        <>
          <WaitingPill
            ref={pill}
            waitingSince={wait.waitingSince}
            disabled={disabled}
            className={`${STRIP_BUTTON} ${QUIET_BUTTON} text-ink-soft`}
            onWaitAgain={() => setWaitOpen(true)}
            onStopWaiting={onStopWaiting}
          />
          {waitFailed && (
            <span role="alert" className="text-sm text-over-ink">
              Wait for reply could not load. Reload Cockpit to try again.
            </span>
          )}
          {waitOpen && (
            <WhateverTheQuestionDoes
              onFailure={() => {
                setWaitOpen(false);
                setWaitFailed(true);
              }}
            >
              <Suspense fallback={null}>
                <WaitPopover anchor={pill} onClose={() => setWaitOpen(false)} {...wait} />
              </Suspense>
            </WhateverTheQuestionDoes>
          )}
        </>
      ) : (
        wait &&
        (waitFailed ? (
          // A chunk that never arrives leaves the rest of the form as it was, and says so where the chip would be.
          <span role="alert" className="text-sm text-over-ink">
            Wait for reply could not load. Reload Cockpit to try again.
          </span>
        ) : (
          <WhateverTheQuestionDoes onFailure={() => setWaitFailed(true)}>
            <Suspense fallback={null}>
              <WaitChip open={waitOpen} onOpenChange={setWaitOpen} disabled={disabled} {...wait} />
            </Suspense>
          </WhateverTheQuestionDoes>
        ))
      )}
      {email?.(LINE_BUTTON)}
      <button type="button" disabled={disabled} onClick={onAttach} className={LINE_BUTTON}>
        + Attach
      </button>
      {split?.(LINE_BUTTON)}
    </div>
  );
}
