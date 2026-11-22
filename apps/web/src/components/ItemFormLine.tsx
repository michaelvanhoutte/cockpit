import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { Priority, StageGroup, StatusPick } from '@cockpit/shared';
import { momentWeekdayDayLabel } from '../dateFormat';
import { pickName, statusLines, tickedPick } from '../statusChoices';
import { MenuContent, menuItemSplitClass } from './Menu';
import { Suspense, lazy, useRef, useState, type ReactNode } from 'react';
import type { WaitChoice } from './WaitForReply';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';
import { DueChips, PriorityFlags, QUIET_BUTTON, STRIP_BUTTON } from './StripChoices';

/** The *Wait for reply…* chip and its popover, fetched behind the line so the entry does not carry them ("Set an Item Waiting for reply", issue 1463). */
const WaitChip = lazy(() => import('./WaitForReply').then((loaded) => ({ default: loaded.WaitChip })));

/** + Attach's look, shared by *Email…* and *Split…* beside it. */
const LINE_BUTTON = `${STRIP_BUTTON} ${QUIET_BUTTON} text-ink-soft`;

/**
 * The Item form's status, priority and due date on one line at a desk, docked
 * and modal alike ("Set status, priority and due date on one line in the Item
 * form at a desk", issue 1102): a Status chip, then the flags and Due chips as
 * Capture's strip draws them. What a choice does is the form's - written at
 * once when docked, held until Save in the modal - so this only reports it.
 * *Wait for reply…* follows the Due chips, then *Email…* or *Reply…*, then + Attach
 * and last *Split…* ("Move Split… and Email… onto the fields line of an Item's
 * form", issue 1935), the last two in + Attach's own style. **Waiting is no
 * status** ("Board view: setting an Item waiting takes it out of In progress",
 * issue 1893): *Wait for reply…* or *Wait again…* on Status asks how long, in the
 * same popover, and *Stop waiting* ends it; *Waiting since* stands beside the
 * chip.
 */
export function ItemFormLine({
  status,
  stages = [],
  stageName = null,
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
}: {
  /** The status picked, a stage's id where it is In progress at one. */
  status: StatusPick;
  /** The stages of the Panels the Item is filed on (`stageChoicesOf`), and the name of the one it is at, offered and said as the row's Status does ("Board view: an Item's step in a process can't be recorded", issue 1895). */
  stages?: readonly StageGroup[];
  stageName?: string | null;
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
  const [waitOpen, setWaitOpen] = useState(false);
  /** That the Status menu is closing to open the wait's question, which takes the focus itself. */
  const askingToWait = useRef(false);
  const statusName = pickName(status, stages, stageName);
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
        <MenuContent
          align="start"
          long
          onCloseAutoFocus={(event) => {
            if (!askingToWait.current) return;
            askingToWait.current = false;
            event.preventDefault();
          }}
        >
          {statusLines(stages).map((line, _, lines) =>
            'heading' in line ? (
              <div key={`heading-${line.heading}`} className="px-2 pt-1.5 pb-0.5 text-xs text-ink-faint">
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
          {wait && !waitFailed && (
            <DropdownMenu.Item
              className={menuItemSplitClass}
              onSelect={() => {
                askingToWait.current = true;
                setWaitOpen(true);
              }}
            >
              {wait.waitingSince ? 'Wait again…' : 'Wait for reply…'}
            </DropdownMenu.Item>
          )}
          {wait?.waitingSince && onStopWaiting && (
            <DropdownMenu.Item className={menuItemSplitClass} onSelect={onStopWaiting}>
              Stop waiting
            </DropdownMenu.Item>
          )}
        </MenuContent>
      </DropdownMenu.Root>
      {wait?.waitingSince && (
        <span className="text-sm text-ink-soft">Waiting since {momentWeekdayDayLabel(wait.waitingSince)}</span>
      )}
      <PriorityFlags priority={priority} onPriority={onPriority} disabled={disabled} />
      <DueChips due={dueDate} onDue={onDueDate} disabled={disabled} />
      {wait &&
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
        ))}
      {email?.(LINE_BUTTON)}
      <button type="button" disabled={disabled} onClick={onAttach} className={LINE_BUTTON}>
        + Attach
      </button>
      {split?.(LINE_BUTTON)}
    </div>
  );
}
