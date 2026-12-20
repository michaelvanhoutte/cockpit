import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  PANEL_COLUMN_WIDTHS,
  groupingOf,
  panelGathers,
  panelHoldsRows,
  panelIsAWhiteboard,
  panelIsDueBoard,
  panelTakesItems,
  type Panel,
  type PanelColumns,
  type PanelGrouping,
  type PanelSort,
} from '@cockpit/shared';
import type { Swatch } from '@cockpit/shared/board';
import type { PanelStages, StageList } from '@cockpit/shared/stages';
import { columnsThatFit } from '../panelColumns';
import { PanelColourSection } from './PanelColour';
import { PanelSortSection, sameSort, sortAtOpen, sortOfState, sortProblem } from './PanelSort';
import { afterAsking } from '../stageQuestion';
import { PanelStagesSection, stagesAtOpen, stagesChange, stagesProblem } from './PanelStages';
import '../stagesDrawn';

/** What the form changed, and only that: a field left alone is not in it. */
export interface PanelSettingsChanges {
  name?: string;
  neverPropose?: boolean;
  /** The narrowest a column may be, or null for one list. */
  columns?: PanelColumns | null;
  /** Its stages: none, its own list, or the same as another Panel's ("Board view: a Panel has no stages of its own", issue 1894). Sent as a change of its own. */
  stages?: PanelStages;
  /** How its rows are sorted, or null for Manual. Sent as a change of its own. */
  sort?: PanelSort | null;
  /** Its colour, or null for None. Sent as a change of its own. */
  colour?: Swatch | null;
  /** Where *New section* goes in the description of an Item on it: `top`, or null for the bottom. */
  newSectionsAt?: 'top' | null;
  /** How its rows go under headings: none, per category or per day they were created (issue 2444). */
  groupedBy?: PanelGrouping;
  /** The filings the stages save takes off other Panels, named so the store takes only those ("One flow per Item", issue 1994). Sent with the stages. */
  takesOff?: { itemId: string; panelId: string }[];
}

/** The widths offered, each with the kind of title it suits. */
const COLUMN_CHOICES: readonly { value: PanelColumns; label: string; suits: string }[] = [
  { value: 'narrow', label: 'Narrow', suits: 'short titles' },
  { value: 'medium', label: 'Medium', suits: 'most panels' },
  { value: 'wide', label: 'Wide', suits: 'long titles' },
];

type TabKey = 'look' | 'sort' | 'colour' | 'stages' | 'inbox' | 'notes';

const TAB_LABELS: Record<TabKey, string> = {
  look: 'How it looks',
  sort: 'Sort',
  colour: 'Colour',
  stages: 'Stages',
  inbox: 'Inbox',
  notes: 'Notes',
};

/** The groups this kind of Panel has, in the order the tabs are drawn. */
function tabsOf(panel: Panel): TabKey[] {
  // A whiteboard, or a kind a later release made, has nothing here but its colour.
  if (!panelHoldsRows(panel)) return ['colour'];
  // A Filter panel has no stages: it gathers Items that follow their own Panels' ("One flow per Item", issue 1993).
  return ['look', 'sort', 'colour', ...(panelGathers(panel) ? [] : (['stages'] as const)), ...(panelTakesItems(panel) ? (['inbox', 'notes'] as const) : [])];
}

/** Which kind of Panel this is, said in a line under the title. */
function kindLine(panel: Panel): string {
  if (panelGathers(panel)) {
    return 'A filter panel: it collects items from every panel in this workspace that match its rules.';
  }
  if (panelTakesItems(panel)) return 'A panel of items: it holds what you file onto it.';
  if (panelIsAWhiteboard(panel)) return 'A whiteboard: cards, boxes and lines you draw, opened from the dashboard.';
  // A kind a later release made, which this one draws empty.
  return 'A kind of panel made by a newer version of Cockpit, which this one cannot show.';
}

/**
 * A Panel's name and settings, asked in one form ("Change a Panel's name and
 * settings in one Panel settings form", issue 1206), its groups as tabs ("Panel
 * settings: one form for how a Panel looks, sorts, colours and stages", issue
 * 1927) drawn as the design canvas's *C · Tabs*.
 *
 * **Save carries only what this form changed**, in groups: a field another tab
 * changed after this one opened is not written back over, and a group left
 * alone sends nothing. Nothing changed closes the form without sending. Cancel
 * and Escape discard everything, a colour included. Read once when it opens,
 * and keyed on the Panel by the board, for the reasons `FilterQuestion` is.
 *
 * **It opens on its first tab, and is as tall as its tallest**, because every
 * tab is drawn in the same place and the hidden ones only hidden, so Cancel and
 * Save stay where they are. A group that stops Save is marked on its tab, and
 * its reason is said beside Save whichever tab is shown.
 *
 * Lazy-loaded from `PanelBoard.tsx`, for the reason `FilterQuestion` is.
 */
function PanelSettingsQuestion({
  panel,
  open,
  onSave,
  onCancel,
  returnFocusTo,
  drawnWidth = null,
  panelsInWorkspace = [],
  stageLists = [],
  stageLossLine,
  takesOffFor,
}: {
  panel: Panel;
  open: boolean;
  onSave: (changes: PanelSettingsChanges) => void;
  onCancel: () => void;
  returnFocusTo?: HTMLElement | null;
  /** How wide the Panel's list is drawn, in pixels, which is what the columns line is worked out from. */
  drawnWidth?: number | null;
  /** Every Panel of the Workspace, which *Same as* offers and *Also used by* names. */
  panelsInWorkspace?: readonly Panel[];
  /** The Workspace's stage lists. */
  stageLists?: readonly StageList[] | undefined;
  /**
   * What saving these stages would clear, as the line Save asks before it goes on ("One flow per Item", issue 1993); null where it clears none.
   * Asked here rather than after, so *Cancel* keeps the form open.
   */
  stageLossLine?: ((stages: PanelStages) => string | null) | undefined;
  /**
   * The filings these stages would leave an Item on two lists with, which Save asks to take off ("One flow per Item", issue 1994):
   * the question in its own words, and the filings the save then names.
   */
  takesOffFor?: ((stages: PanelStages) => { question: string | null; filings: { itemId: string; panelId: string }[] }) | undefined;
}) {
  // Every field, stages, sort and colour included, is compared with the Panel as
  // the form opened on it, not the Panel now, which the board keeps live: a
  // field another tab changed meanwhile is not sent back over.
  const [opened] = useState(panel);
  const [name, setName] = useState(panel.name);
  const [suggest, setSuggest] = useState(!panel.neverPropose);
  const [split, setSplit] = useState(panel.columns !== null);
  const [columnWidth, setColumnWidth] = useState<PanelColumns>(panel.columns ?? 'medium');
  const [stagesOpened] = useState(() => stagesAtOpen(panel, panelsInWorkspace, stageLists));
  const [stages, setStages] = useState(stagesOpened);
  const [sortOpened] = useState(() => sortAtOpen(panel));
  const [sort, setSort] = useState(sortOpened);
  const [colourOpened] = useState<Swatch | null>(panel.colour ?? null);
  const [colour, setColour] = useState(colourOpened);
  const [newSectionsAtOpened] = useState<'top' | 'bottom'>(panel.newSectionsAt === 'top' ? 'top' : 'bottom');
  const [newSectionsAt, setNewSectionsAt] = useState(newSectionsAtOpened);
  const [groupedOpened] = useState<PanelGrouping>(groupingOf(panel));
  const [grouped, setGrouped] = useState(groupedOpened);
  const tabs = tabsOf(panel);
  const [shown, setShown] = useState<TabKey>(tabs[0]!);
  const tabButtons = useRef(new Map<TabKey, HTMLButtonElement>());
  const ids = useId();

  const items = panelTakesItems(panel);
  /** Whether it can be grouped: a Panel of items that is not a board by due date, which draws no headings. */
  const groups = items && !panelIsDueBoard(panel);
  /** That its sort is Manual as the form stands, which has no order to put category headings in. */
  const manual = sortOfState(sort) === null;
  const gathers = panelGathers(panel);
  /** Whether it has rows to lay out, sort and stage: not a whiteboard, nor one of a kind this release cannot draw. */
  const rows = panelHoldsRows(panel);
  /** Whether Stages was touched: one left alone sends nothing and stops no Save, whatever the list now reads as. */
  const stagesEdited = rows && stages !== stagesOpened;
  const sortEdited = rows && !sameSort(sort, sortOpened);
  const trimmed = name.trim();

  /** What stops Save, by the tab it is on. */
  const problems: { tab: TabKey; reason: string }[] = [];
  const stagesStops = stagesEdited ? stagesProblem(stages, panelsInWorkspace, stageLists) : null;
  if (stagesStops !== null) problems.push({ tab: 'stages', reason: stagesStops });
  const sortStops = rows ? sortProblem(sort) : null;
  if (sortStops !== null) problems.push({ tab: 'sort', reason: sortStops });
  const canSave = trimmed.length > 0 && problems.length === 0;
  const fits = drawnWidth === null ? null : columnsThatFit(drawnWidth, PANEL_COLUMN_WIDTHS[columnWidth]);

  const save = () => {
    if (!canSave) return;
    const changes: PanelSettingsChanges = {};
    if (trimmed !== opened.name) changes.name = trimmed;
    if (items && suggest === opened.neverPropose) changes.neverPropose = !suggest;
    const columns = split ? columnWidth : null;
    if (rows && columns !== opened.columns) changes.columns = columns;
    const stagesNow = stagesEdited ? stagesChange(stages, opened, panelsInWorkspace, stageLists) : undefined;
    const taking = stagesNow ? takesOffFor?.(stagesNow) : undefined;
    if (stagesNow) changes.stages = stagesNow;
    if (taking && taking.filings.length > 0) changes.takesOff = taking.filings;
    if (sortEdited) changes.sort = sortOfState(sort);
    if (colour !== colourOpened) changes.colour = colour;
    if (items && newSectionsAt !== newSectionsAtOpened) changes.newSectionsAt = newSectionsAt === 'top' ? 'top' : null;
    if (groups && grouped !== groupedOpened) changes.groupedBy = grouped;
    if (Object.keys(changes).length === 0) onCancel();
    else afterAsking([taking?.question, stagesNow && stageLossLine?.(stagesNow)].filter(Boolean).join(' ') || null, () => onSave(changes));
  };

  const tabId = (tab: TabKey) => `${ids}-tab-${tab}`;
  const panelId = (tab: TabKey) => `${ids}-panel-${tab}`;
  const goTo = (tab: TabKey, focus = false) => {
    setShown(tab);
    if (focus) tabButtons.current.get(tab)?.focus();
  };
  const onTabKey = (event: KeyboardEvent) => {
    const at = tabs.indexOf(shown);
    const next =
      event.key === 'ArrowRight'
        ? tabs[(at + 1) % tabs.length]
        : event.key === 'ArrowLeft'
          ? tabs[(at - 1 + tabs.length) % tabs.length]
          : event.key === 'Home'
            ? tabs[0]
            : event.key === 'End'
              ? tabs[tabs.length - 1]
              : undefined;
    if (!next) return;
    event.preventDefault();
    goTo(next, true);
  };

  const content: Record<TabKey, ReactNode> = {
    look: (
      <div className="flex flex-col gap-2.5">
        <fieldset className="flex flex-col gap-2.5">
          <legend className="pb-2.5 text-ink-soft">When the panel is wide enough</legend>
          <Choice
            type="radio"
            name={`${ids}-split`}
            checked={!split}
            onChange={() => setSplit(false)}
            label="Keep one list"
            hint="Every item on its own full-width line"
          />
          <Choice
            type="radio"
            name={`${ids}-split`}
            checked={split}
            onChange={() => setSplit(true)}
            label="Split into columns"
            hint="Items read left to right, then down"
          />
        </fieldset>
        {split && (
          <fieldset className="ml-6 flex flex-col gap-1.5">
            <legend className="pb-1.5 text-ink-soft">Make each column at least</legend>
            <div className="grid grid-cols-3 gap-1.5">
              {COLUMN_CHOICES.map((choice) => (
                <label key={choice.value} className="relative cursor-pointer">
                  <input
                    type="radio"
                    name={`${ids}-width`}
                    checked={columnWidth === choice.value}
                    onChange={() => setColumnWidth(choice.value)}
                    aria-labelledby={`${ids}-${choice.value}-label`}
                    aria-describedby={`${ids}-${choice.value}`}
                    className="peer sr-only"
                  />
                  <span className="flex flex-col items-center rounded-md border border-shade/15 px-2 py-1.5 peer-checked:border-accent peer-checked:bg-accent-tint peer-checked:font-medium peer-focus-visible:ring-2 peer-focus-visible:ring-accent-soft/40">
                    <span id={`${ids}-${choice.value}-label`}>{choice.label}</span>
                    <span id={`${ids}-${choice.value}`} className="text-[11px] font-normal text-ink-faint">
                      {choice.suits}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {fits !== null && (
              <p className="text-xs text-ink-faint">
                Here that gives <span className="font-medium text-ink">{fits === 1 ? 'one column' : `${fits} columns`}</span>.
                Fewer on a smaller screen, one on a phone.
              </p>
            )}
          </fieldset>
        )}
        {groups && (
          <fieldset className="flex flex-col gap-2.5">
            <legend className="pb-2.5 text-ink-soft">Group the items</legend>
            <Choice
              type="radio"
              name={`${ids}-grouped`}
              checked={grouped === 'none'}
              onChange={() => setGrouped('none')}
              label="Not grouped"
              hint="One list, in the panel's order"
            />
            <Choice
              type="radio"
              name={`${ids}-grouped`}
              checked={grouped === 'date'}
              onChange={() => setGrouped('date')}
              label="By date"
              hint="A heading for each day an item was created, newest first"
            />
            <Choice
              type="radio"
              name={`${ids}-grouped`}
              checked={grouped === 'category'}
              onChange={() => setGrouped('category')}
              label="By category"
              hint={manual ? 'Needs a sort: choose one under Sort' : 'A heading for each category, in the panel\'s sort'}
              disabled={manual && grouped !== 'category'}
            />
          </fieldset>
        )}
      </div>
    ),
    sort: <PanelSortSection state={sort} canBeManual={!gathers} onChange={setSort} />,
    colour: <PanelColourSection colour={colour} onChange={setColour} />,
    stages: (
      <PanelStagesSection
        panel={panel}
        panels={panelsInWorkspace}
        lists={stageLists}
        state={stages}
        onChange={setStages}
      />
    ),
    inbox: (
      <Choice
        type="checkbox"
        checked={suggest}
        onChange={setSuggest}
        label={`Suggest ${trimmed || panel.name} for new items in the Inbox`}
        hint="Untick for a panel you file into alongside another, like a Next up, so it doesn't attract everything."
      />
    ),
    notes: (
      <fieldset className="flex flex-col gap-2.5">
        <legend className="pb-2.5 text-ink-soft">New sections go</legend>
        <Choice
          type="radio"
          name={`${ids}-new-sections`}
          checked={newSectionsAt === 'top'}
          onChange={() => setNewSectionsAt('top')}
          label="At the top"
          hint="Newest first, as meeting notes are read"
        />
        <Choice
          type="radio"
          name={`${ids}-new-sections`}
          checked={newSectionsAt === 'bottom'}
          onChange={() => setNewSectionsAt('bottom')}
          label="At the bottom"
          hint="Oldest first, the way a page fills"
        />
      </fieldset>
    ),
  };

  return (
    <Dialog.Root open={open} onOpenChange={(nowOpen) => !nowOpen && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          data-sheet=""
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          className="fixed z-floating left-1/2 top-[calc(1rem_+_var(--edge-top))] max-h-[calc(100dvh_-_2rem_-_var(--edge-top))] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 overflow-y-auto rounded-lg border border-shade/10 bg-surface p-6 shadow-lg md:top-1/2 md:-translate-y-1/2"
        >
          <Dialog.Title className="text-base font-semibold">Panel settings</Dialog.Title>
          <Dialog.Description className="pt-1 text-sm text-ink-soft">{kindLine(panel)}</Dialog.Description>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
            className="flex flex-col gap-3.5 pt-3.5 text-sm"
          >
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label="Name"
              maxLength={60}
              autoFocus
              className="rounded-md border border-shade/15 bg-surface px-2.5 py-2 outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40"
            />

            {/* A form with a single group, a whiteboard's or a later kind's, has nothing to switch between, so no bar. */}
            {tabs.length > 1 && (
              <div
                role="tablist"
                aria-label="Panel settings"
                onKeyDown={onTabKey}
                className="flex gap-4.5 overflow-x-auto overflow-y-hidden border-b border-shade/10"
              >
                {tabs.map((tab) => {
                  const selected = tab === shown;
                  const problem = problems.find((one) => one.tab === tab);
                  return (
                    <button
                      key={tab}
                      ref={(button) => {
                        if (button) tabButtons.current.set(tab, button);
                        else tabButtons.current.delete(tab);
                      }}
                      id={tabId(tab)}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={panelId(tab)}
                      aria-describedby={problem ? `${ids}-problem-${tab}` : undefined}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => goTo(tab)}
                      className={`-mb-px flex shrink-0 items-center gap-1 whitespace-nowrap border-b-2 px-0.5 py-2 ${
                        selected ? 'border-accent font-medium text-ink' : 'border-transparent text-ink-soft hover:text-ink'
                      }`}
                    >
                      {TAB_LABELS[tab]}
                      {problem && (
                        <span aria-hidden className="size-1.5 rounded-full bg-over-ink" data-problem-mark />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/*
              Every tab is drawn in this one place and only the shown one seen, so the form
              is as tall as the tallest. Where there are stages the floor is that tab at its
              fullest (a list at its own height, with *Also used by*), since it grows and
              shrinks as the list does and Save must not move with it.
            */}
            <div className={`grid ${tabs.includes('stages') ? 'min-h-[26rem]' : ''}`}>
              {tabs.map((tab) => {
                const selected = tab === shown || tabs.length < 2;
                return (
                  <div
                    key={tab}
                    id={panelId(tab)}
                    role={tabs.length > 1 ? 'tabpanel' : undefined}
                    aria-labelledby={tabs.length > 1 ? tabId(tab) : undefined}
                    aria-hidden={selected ? undefined : true}
                    inert={!selected}
                    style={selected ? undefined : { visibility: 'hidden' }}
                    className="col-start-1 row-start-1"
                  >
                    {content[tab]}
                  </div>
                );
              })}
            </div>

            {/* The problems stay in the form's own row, outside the phone's top bar, which has room for buttons only. */}
            <div className="flex min-h-9 items-center justify-end gap-2">
              <ul role="status" className="mr-auto flex flex-col text-xs text-over-ink">
                {problems.map(({ tab, reason }) => (
                  <li key={tab} id={`${ids}-problem-${tab}`}>
                    {TAB_LABELS[tab]}: {reason}
                  </li>
                ))}
              </ul>
              <div data-sheet-actions="" className="flex shrink-0 items-center gap-2">
                <Dialog.Close className="shrink-0 rounded-md px-3 py-1.5 text-ink-soft hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50">
                  Cancel
                </Dialog.Close>
                <button
                  type="submit"
                  disabled={!canSave}
                  className="milled shrink-0 rounded-md bg-accent px-3.5 py-1.5 font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A radio or checkbox with its label and, under it, fainter, what choosing it means. */
function Choice({
  type,
  name,
  checked,
  onChange,
  label,
  hint,
  disabled = false,
}: {
  type: 'radio' | 'checkbox';
  name?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint: string;
  disabled?: boolean;
}) {
  const labelId = useId();
  const hintId = useId();
  return (
    <label className={`flex items-start gap-2.5 ${disabled ? 'opacity-60' : ''}`}>
      <input
        type={type}
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        // Named by the label alone, the hint describing it: wrapped in one
        // label, both would be read as its name.
        aria-labelledby={labelId}
        aria-describedby={hintId}
        className="mt-1"
      />
      <span>
        <span id={labelId} className={type === 'radio' ? 'block font-medium' : 'block'}>
          {label}
        </span>
        <span id={hintId} className="block text-xs text-ink-faint">
          {hint}
        </span>
      </span>
    </label>
  );
}

export default PanelSettingsQuestion;
