import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { closeQuestion, endingPick, isWaiting, stageNamed, type Item, type Priority, type StageGroup } from '@cockpit/shared';
import { sharedValue, type BulkField, type BulkValue } from '../bulkEdit';
import { pickName, statusLines } from '../statusChoices';
import { dueDateLabel } from '../dueDate';
import { dueSevenDaysOut, dueToday, dueTomorrow } from '../dueDateShortcuts';
import { PRIORITY_LABELS } from '../priority';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { menuItemSplitClass } from './Menu';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';
import { ColourSwatches } from './ItemColour';
import { swatchLabel } from '../panelColour';
import type { Swatch } from '@cockpit/shared/board';

const EndingQuestion = lazy(() => import('./HowDidItEnd').then((loaded) => ({ default: loaded.EndingQuestion })));

/** A submenu's width, which on a phone it also steps back from the menu's edge by. */
const SUBMENU_WIDTH_PX = 176;

/** One choice in a field's submenu: what it is called, and the value it sets; or, with `heading`, the Panel whose stages follow. */
interface Choice {
  name: string;
  value: BulkValue;
  heading?: true;
  /** An ending, listed under Done (issue 1956). */
  ending?: true;
}

/**
 * Edit ▾ on the selection bar: Priority ▸, Due ▸ and Status ▸, each naming the
 * value every picked Item shares - or *Mixed* - with a submenu that ticks it
 * ("Change the priority, due date or status of every selected item from the
 * selection bar", issue 864). The same menu on the Dashboard's bar
 * and the Inbox's.
 *
 * **Submenus open beside the menu and reach up from the trigger's foot**, so
 * the pointer goes sideways into one rather than across the trigger of the next
 * field, which closes the one it is leaving, and so none hangs down over the
 * undo offer drawn over the bar's own foot (`undo.tsx`), which covers whatever
 * is under it.
 *
 * **While it is open the undo offer stands aside** (`data-editing-several` on
 * the root, which `undo.tsx` hides itself by): the offer is drawn above menus,
 * and on a phone it is as wide as the screen, so it would sit over the lowest
 * entries of the very menu the next edit is made from. It comes back when the
 * menu closes, if its ten seconds have not run out by then.
 */
export function EditSeveralMenu({
  picked,
  disabled,
  onSet,
  onPickDate,
  endRuns,
  onEndRuns,
  onStopWaiting,
  stages = [],
  endings = [],
  stageLists,
}: {
  /** The Workspace's stage lists, which name a stage the picked Items share where Status does not offer it. */
  stageLists?: Parameters<typeof stageNamed>[1];
  /** The stage choices every picked Item shares, offered in Status; none where any two differ ("The selection bar offers stages only when every picked Item has the same stage choices", a decision of "Dashboards: a Panel can't show which step each Item is at", issue 1891). */
  stages?: readonly StageGroup[];
  /** The endings every picked Item shares, listed under Done and asked about when Done is chosen; none where any two differ, so the bar closes them plain ("Endings: closing an Item records nothing about how it ended", issue 1956). */
  endings?: readonly StageGroup[];
  picked: readonly Item[];
  /** *End Claude run*: on offer where a picked row has an open run, and saying so where none does. */
  endRuns: { available: boolean; why: string | null };
  onEndRuns: () => void;
  /** *Stop waiting*, an entry of its own beside Status, ending the wait on the picked Items that have one (issue 1893). */
  onStopWaiting: () => void;
  /** Unavailable while a run is going or a filing is. */
  disabled: boolean;
  /** `name` is what the choice is called, or null for the due date being cleared. */
  onSet: (field: BulkField, value: BulkValue, name: string | null) => void;
  onPickDate: () => void;
}) {
  /** That the menu closed to hand the focus to the date field, which the menu's own return of it would take back. */
  const handingOnFocus = useRef(false);
  const [open, setOpen] = useState(false);
  /** Whether *How did it end?* is open beside Edit ▾, asked when Done is chosen for Items that share endings. */
  const [endingAsked, setEndingAsked] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.setAttribute('data-editing-several', '');
    return () => root.removeAttribute('data-editing-several');
  }, [open]);
  const now = new Date();
  /** Whether this is a desk-width screen, where a submenu has room beside the menu. */
  const roomBesideTheMenu = useRoomForTheInbox();

  const fields: { field: BulkField; name: string; choices: Choice[] }[] = [
    {
      field: 'priority',
      name: 'Priority',
      choices: [
        ...(['high', 'normal', 'low'] as const).map((level: Priority) => ({
          name: PRIORITY_LABELS[level],
          value: level,
        })),
        { name: 'None', value: null },
      ],
    },
    {
      field: 'dueDate',
      name: 'Due',
      choices: [
        { name: 'Today', value: dueToday(now) },
        { name: 'Tomorrow', value: dueTomorrow(now) },
        { name: 'In a week', value: dueSevenDaysOut(now) },
        { name: 'No due date', value: null },
      ],
    },
    {
      field: 'status',
      name: 'Status',
      choices: statusLines(stages, endings).map((line) =>
        'heading' in line
          ? { name: line.heading, value: null, heading: true as const, ...(line.ending && { ending: true as const }) }
          : { name: line.name, value: line.pick, ...(line.ending && { ending: true as const }) },
      ),
    },
  ];

  /** What the picked Items share, in words - the value's own name, or Mixed. */
  const reading = (field: BulkField, choices: readonly Choice[]): string => {
    const shared = sharedValue(picked, field);
    if (shared.mixed) return 'Mixed';
    const named = choices.find((choice) => !choice.heading && choice.value === shared.value)?.name;
    if (named) return named;
    // A stage shared but not offered here: one of other Panels' lists.
    if (field === 'status') return pickName(shared.value as string, stageLists);
    if (shared.value === null) return 'None';
    // A due date that is not one of the shortcuts' days.
    return dueDateLabel(shared.value) ?? 'None';
  };

  return (
    <>
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          className="rounded-sm border border-accent/40 bg-surface px-2 py-1 text-sm hover:border-accent disabled:opacity-50"
          disabled={disabled}
        >
          Edit ▾
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          side="top"
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            if (!handingOnFocus.current) return;
            handingOnFocus.current = false;
            event.preventDefault();
          }}
          className="z-floating min-w-56 rounded-md border border-shade/10 bg-surface p-1 shadow-lg"
        >
          {fields.map(({ field, name, choices }) => {
            const shared = sharedValue(picked, field);
            return (
              <DropdownMenu.Sub key={field}>
                <DropdownMenu.SubTrigger
                  className={`${menuItemSplitClass} data-[state=open]:bg-accent-tint`}
                >
                  <span>{name}</span>{' '}
                  <span className="text-xs text-ink-faint">
                    {reading(field, choices)}
                    <span aria-hidden="true"> ▸</span>
                  </span>
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent
                    // On a phone the menu has no room beside it: the options are laid
                    // over its right-hand end instead, as a row's Status does.
                    sideOffset={roomBesideTheMenu ? 0 : -SUBMENU_WIDTH_PX}
                    align="end"
                    alignOffset={-4}
                    collisionPadding={8}
                    style={{ width: SUBMENU_WIDTH_PX }}
                    className="z-floating max-h-[60vh] overflow-y-auto rounded-md border border-shade/10 bg-surface p-1 shadow-lg"
                  >
                    {choices.map((choice) => {
                      if (choice.heading) {
                        return (
                          <div key={`${choice.ending ? 'ending-' : ''}heading-${choice.name}`} className="px-2 pt-1.5 pb-0.5 text-xs text-ink-faint">
                            {choice.name}
                          </div>
                        );
                      }
                      const ticked = !shared.mixed && shared.value === choice.value;
                      return (
                        <DropdownMenu.Item
                          key={`${choice.name}-${String(choice.value)}`}
                          role="menuitemradio"
                          aria-checked={ticked}
                          className={`${menuItemSplitClass}${choice.ending ? ' pl-5' : ''}`}
                          onSelect={() => {
                            // Done asks how it ended where every picked Item shares endings; *Done › Rejected* has answered it.
                            if (field === 'status' && closeQuestion(String(choice.value), endings)) {
                              // The question takes the focus itself, which the menu's own return of it would take back.
                              handingOnFocus.current = true;
                              setEndingAsked(true);
                              return;
                            }
                            onSet(field, choice.value, field === 'dueDate' && choice.value === null ? null : choice.name);
                          }}
                        >
                          <span>{choice.name}</span>
                          {ticked && <span aria-hidden="true">✓</span>}
                        </DropdownMenu.Item>
                      );
                    })}
                    {field === 'dueDate' && (
                      <DropdownMenu.Item
                        className={menuItemSplitClass}
                        onSelect={() => {
                          handingOnFocus.current = true;
                          onPickDate();
                        }}
                      >
                        <span>Pick a date…</span>
                      </DropdownMenu.Item>
                    )}
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            );
          })}
          {/* Colour ▸ ("Item colour", issue 2152): the eight swatches and None, naming the colour the picked Items share or Mixed. */}
          {(() => {
            const shared = sharedValue(picked, 'colour');
            return (
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger className={`${menuItemSplitClass} data-[state=open]:bg-accent-tint`}>
                  <span>Colour</span>{' '}
                  <span className="text-xs text-ink-faint">
                    {shared.mixed ? 'Mixed' : shared.value === null ? 'None' : swatchLabel(shared.value as Swatch)}
                    <span aria-hidden="true"> ▸</span>
                  </span>
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent
                    sideOffset={roomBesideTheMenu ? 0 : -SUBMENU_WIDTH_PX}
                    align="end"
                    alignOffset={-4}
                    collisionPadding={8}
                    style={{ width: SUBMENU_WIDTH_PX }}
                    className="z-floating rounded-md border border-shade/10 bg-surface p-1 shadow-lg"
                  >
                    <ColourSwatches
                      M={DropdownMenu}
                      current={shared.mixed ? null : (shared.value as Swatch | null)}
                      mixed={shared.mixed}
                      onPick={(colour) => onSet('colour', colour, colour === null ? 'None' : swatchLabel(colour))}
                    />
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            );
          })()}
          {/* The wait is no status: its own entry beside Status, while a picked Item waits. */}
          {picked.some(isWaiting) && (
            <DropdownMenu.Item className={menuItemSplitClass} onSelect={onStopWaiting}>
              <span>Stop waiting</span>
            </DropdownMenu.Item>
          )}
          {/* Kept visible where no picked row has a run, saying why it is off, so the entry is never hunted for (issue 1770). */}
          <DropdownMenu.Separator className="my-1 h-px bg-shade/10" />
          <DropdownMenu.Item
            className={menuItemSplitClass}
            disabled={!endRuns.available}
            onSelect={onEndRuns}
          >
            <span>End Claude run</span>
            {endRuns.why && <span className="text-xs text-ink-faint">{endRuns.why}</span>}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    {endingAsked && (
      // A chunk that never arrives closes the question, leaving the Items as they were.
      <WhateverTheQuestionDoes onFailure={() => setEndingAsked(false)}>
        <Suspense fallback={null}>
          <EndingQuestion
            anchor={trigger}
            subtitle={picked.length === 1 ? 'The picked item' : `${picked.length} items`}
            groups={endings}
            onCancel={() => setEndingAsked(false)}
            onChoose={(endingId) => {
              setEndingAsked(false);
              if (endingId === null) onSet('status', 'done', 'Done');
              else onSet('status', endingPick(endingId), endings.flatMap((group) => group.stages).find((ending) => ending.id === endingId)?.name ?? 'Done');
            }}
          />
        </Suspense>
      </WhateverTheQuestionDoes>
    )}
    </>
  );
}
