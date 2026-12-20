import { Fragment, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  conversationOf,
  itemLabel,
  panelIsAWhiteboard,
  panelTakesItems,
  rowRuleOf,
  uuidv7,
  workspaceIsDecided,
  type Item,
  type PanelColumns,
  filingsThatFile,
  stillOpen,
  itemsOnPanel,
  holdsItems,
  childIdsOf,
  parentIdsOf,
  PANEL_COLUMN_WIDTHS,
  endingChoicesOf,
  endingNamed,
  itemStatusLabel,
  stageChoicesOf,
  stageNamed,
  groupedByCategory,
  groupedByDay,
  dayKeyOf,
  dayNameOf,
  newsletterNames,
  storiesByItem,
  categoryKey,
  cardIdFor,
} from '@cockpit/shared';
import type { FiledHow, Filing, FilingSuggestion, FilterGroup, StageGroup } from '@cockpit/shared';
import {
  refusalFrom,
  useCommand,
  useLatestSnapshot,
  useSendCommand,
  whyNotDone,
  type CommandArgs,
} from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { useWorkspaces } from '../api/useWorkspaces';
import { itemsThatMayBeDuplicates, possibleDuplicatesOf } from '../duplicates';
import {
  ITEM_BEING_DRAGGED,
  placeAfterMoving,
  placeAmongDay,
  placeAmongHeld,
  placeSeveralAmongHeld,
  whereItWouldLand,
} from '../dropAt';
import {
  itemInTheAir,
  landItem,
  panelLiftedFrom,
  parentLiftedFrom,
  selectionCarried,
  selectionCarriedAcross,
  type SelectionInTheAir,
} from '../itemInTheAir';
import { columnsThatFit, dealt, landingOnRow, STACK_STYLE, STACKS_STYLE, type RowBox } from '../panelColumns';
import { fetchedChunk, filedOrderOnPanel, howToFileSelected, orderWithItemAt } from '../filing';
import { categoryOfDrop, headingUnder, type Aim } from '../categoryDrop';
import { sendHeadingDrop } from '../categoryDropCommands';
import { useOpenItem } from '../itemForm';
import {
  afterClicking,
  pickAlone,
  useSeveral,
  showsABar,
  dashboardOfScope,
  dashboardScope,
  endSelection,
  inboxScope,
  pickedInTheList,
  pickedNow,
  pickWhereItLands,
  scopeHolding,
  scopeWhereItLands,
  updateSelection,
  useHeldTo,
  useSelection,
  useShowing,
  type Selection,
} from '../selection';
import { askToShow } from '../showItem';
import { useUndo, type Undoable } from '../undo';
import { afterAsking } from '../stageQuestion';
import { keysOf, whatLettingGoDoes, type DropKeys, type LetGoFrom, type LetGoOn } from '../dragKeys';
import { sayWhatLettingGoDoes } from '../dragKeyLabel';
import { andItsStatus, takesStatus } from '../takesStatus';
import type { AlsoChanged, AndThen } from '../filingSeveral';
import { addGreyedFor, andTheirStages, cannotAddOn, leavingWithOtherLists, lossesOf, otherListPanelIds, selectionLosses, stageLossLine } from '../stageLoss';
import { putCardsBackAfter, putCardsBackBefore } from '../cardsPutBack';
import { ItemRow } from './ItemRow';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';
import { SelectionBar } from './SelectionBar';
import { useEditingSeveral } from './useEditingSeveral';
import { useFilingSeveral } from './useFilingSeveral';
import { splitUnavailableFor, useSplitting } from './useSplitting';
import { chipPanelName, suggestedTargetId, suggestionGroupKey, suggestionWorld, topSuggestion } from '../shownSuggestions';
import { VERB } from '../filingWords';
import { useNestingDrop } from './useNestingDrop';
import { useOpenCaptureOn } from '../captureOpener';
import { useCoarsePointer } from '../selection';

/** Move or add, asked of a drop between panels - fetched only once a drop asks it, for the same reason. */
const MoveOrAddQuestion = lazy(() => import('./MoveOrAddQuestion'));
/**
 * A parent's child rows, fetched once a row holding Items is drawn, folded or
 * not, so unfolding one finds them here (issue 1825).
 */
const HeldRows = lazy(() => import('./HeldRows'));
// Out of the initial bundle, as the other windows opened from a row are.
const SendToClaudeWindow = lazy(() => import('./SendToClaudeWindow'));
/** *File…*, *Move to…* and *Also show on…*: a chunk of its own, fetched on first open (issues 2039, 2087). */
const FilingWindow = lazy(() => import('./FilingWindow'));

/** A proposal group's header in the Inbox, and the Other heading after the groups, which must read as the same kind of header. */
const PROPOSAL_HEADER =
  'sticky top-0 z-[1] flex items-baseline gap-2 border-b border-shade/10 bg-surface px-4 pb-1 pt-2.5 text-xs text-ink-faint';
/** What a row offers for Status where it has no stage to: To do, In progress and Done alone. */
const NO_STAGES = { choices: [] as readonly StageGroup[], named: null };

/**
 * What a board's columns and cards take a drop with, handed to `arranged` ("Board view: a card only drags between its own board's columns", issue 1930): the list's own way of filing what is carried, its drop onto a row's middle half, the element its rows are found under, and the scope picks are held in.
 */
export interface ArrangedDrops {
  dropOnto: (
    chosen: readonly Item[],
    target: string | null,
    landing?: Parameters<ReturnType<typeof useFilingSeveral>['dropOnto']>[2] & {
      /** The keys held as it was let go, which answer the move-or-add question where it would be asked (`whatLettingGoDoes`). */
      keys?: DropKeys;
    },
  ) => Promise<boolean>;
  nesting: ReturnType<typeof useNestingDrop>;
  list: (element: HTMLElement | null) => void;
  scope: string;
}

/** What a card's menu list tells the selection it shows: nothing, since it is never on screen. */
const NOTHING_SHOWN: readonly string[] = [];

/**
 * A list of items, in the Inbox or on a panel, and the one way to move one out
 * of it ("Panels hold the items filed into them, and the Inbox holds the rest",
 * issue 36).
 *
 * **One picker per list rather than one per row.** Every row offers *Move to…*,
 * and a dialog mounted under each of them would be twelve dialogs in an Inbox
 * of twelve. Which row asked is state here; the dialog is one.
 *
 * **It reads the snapshot itself** for what the picker offers - the workspace's
 * dashboards, its panels, and what is already on the panel being moved to. That
 * is the same cached read the page around it is already doing (architecture,
 * "The read model: persisted snapshot, revalidate, push"), and asking for it
 * here rather than threading four more props through the board is what keeps a
 * panel able to draw a list without knowing about workspaces.
 *
 * **Where a moved item lands is decided here, not by the server**: at the top
 * of the panel it is moved to. A menu move says which panel and nothing about
 * where in it, and the top is where you can see what you just did. Dropping one
 * at a chosen place is a later gesture, and it is the same command with a
 * different order in it.
 */
export function ItemList({
  workspaceId,
  items,
  openDashboardId,
  panelId = null,
  gathered = false,
  onTakeOffTheWhiteboard,
  itsCard,
  asACardMenu = false,
  hidden = false,
  sorted = false,
  categoryHeaded = false,
  dateHeaded = false,
  endingHeaded = false,
  groups,
  /** What the list says when it holds nothing. */
  emptyMessage,
  fillsTheRestOfItsColumn = false,
  groupByProposal = false,
  columns = null,
  heldBy,
  onTakeOut,
  takenOutInto,
  arranged,
  boardStages,
  alsoRead,
}: {
  /** What a board's cards' Status offers instead of the stages of the Panels an Item is filed on: the board's own columns, which a Filter panel's are not among those (`arranged`). */
  boardStages?: readonly StageGroup[] | undefined;
  /**
   * Draws the rows as a board's cards instead of as the list ("Board view: a card hides the row's flag, next action, source and age", issue 1928): handed `rowFor`, which draws one Item's row with everything a list's row has, its children under it, it returns the board that places them. `items` is then the cards that can be picked, in the order the board shows them; a card of an Item that is finished is drawn the same and picked by nothing. The list's own drop targets are not drawn - the board's columns are its own (`StageBoard`) - while the menu's pickers, the selection and its keys are the list's.
   */
  arranged?: ((rowFor: (item: Item, headed?: boolean) => React.ReactNode, drops: ArrangedDrops) => React.ReactNode) | undefined;
  /**
   * The parent these rows are drawn under, unfolded from its row ("Brainstorming:
   * an Item can't hold other Items", issue 1825): each row can be taken out of
   * it, and the list is the parent's: a row let go between them is put at that
   * place among them, or arrives there, and none is dropped onto the Panel it is
   * unfolded in ("Drag to nest: drag children to reorder them", issue 1858). It draws
   * no selection bar of its own. Under a sorted Panel they follow its sort (`sorted`)
   * and take no reorder, though a row from elsewhere is still taken.
   */
  heldBy?: Item | undefined;
  /** Takes one of those rows out of `heldBy`, and that one alone (`HeldRows`). */
  onTakeOut?: ((item: Item) => void) | undefined;
  /** The Item holding `heldBy`, where it is itself a child: taking a row out puts it inside that one, which its *Out of* group names (`HeldRows`). */
  takenOutInto?: Item | undefined;
  /**
   * That the rows are drawn in columns of at least this width, when the Panel
   * is wide enough ("Split a wide Panel's rows into columns, at a minimum width
   * set in its settings", issue 1207). Rows still fill across, then down, in
   * the order given; a drop lands by the half of the row under the pointer, and
   * is shown as an edge on that row rather than a line between two.
   */
  columns?: PanelColumns | null;
  /**
   * Draws the rows under a header per Panel proposed for two or more of them
   * ("Group the Inbox's rows under a header per proposed Panel", issue 1166).
   * The Inbox's alone: it is the only list whose rows are proposals.
   */
  groupByProposal?: boolean;
  workspaceId: string;
  items: readonly Item[];
  /** The dashboard being looked at, which the picker offers first. Null in the Inbox. */
  openDashboardId: string | null;
  /**
   * The panel this list is the contents of, or null for the Inbox.
   *
   * It is what a row dropped here is filed onto, and what says whether the list
   * has an order at all: the Inbox is by age, so a drop there is a move with no
   * place in it.
   */
  panelId?: string | null;
  /**
   * That these rows were gathered by a rule rather than filed here, which is
   * what a Filter's list is ("Add a Filter panel that shows every filed item
   * due in a window", issue 463).
   *
   * Three things follow, and all three are about the rows not being this
   * panel's to arrange: nothing may be dropped here, no row is reordered, and
   * none offers *Remove from this panel* - a row's place on a Filter is a
   * consequence of the Item, not a filing anybody made.
   */
  gathered?: boolean;
  /** Draws *Remove from this panel* on each row's menu: the list is a card's menu on a whiteboard (issue 1830). */
  onTakeOffTheWhiteboard?: (() => void) | undefined;
  /**
   * The card this list is the menu of, to take off and put back where it stood: *Move to…* ▸ *Child of an Item* takes it off, as a
   * card dropped on another card does, since the parent's unfolded card draws the Item now.
   */
  itsCard?: { takeOff: () => Promise<unknown>; putBack: () => Promise<unknown> } | undefined;
  /** That the list is only the menu of one card, kept out of sight: it reports nothing as shown to its Dashboard's selection, which it would hold on to after the menu closed. */
  asACardMenu?: boolean;
  /**
   * That the list is mounted but not on screen - a Panel collapsed on a phone.
   * Its rows stay known to the selection, which keeps what was picked, but
   * *Select all items* does not pick them: the rows shown are what it picks.
   */
  hidden?: boolean;
  /**
   * That the Panel draws these rows by a sort rather than in the order you set
   * ("Sort a panel of items by the fields you choose", issue 526). A row of its
   * own cannot be dragged to a new place in it - the pointer says no and no
   * line is drawn - while an Item from elsewhere is still filed onto it, at the
   * top of the order you set, and drawn where the sort puts it.
   */
  sorted?: boolean;
  /**
   * That categories are shown ("Item categories: showing them is a Sort criterion you have to edit the sort
   * for…", issue 2017): the rows are drawn under a heading per category, and a row says nothing of its own
   * category. `items` are already in that order. Only with `sorted`, and then a row of its own is let go under
   * another heading to take that category, with one Undo, the sort deciding where under it (issue 2018).
   */
  categoryHeaded?: boolean;
  /**
   * That the Panel is grouped by date ("Reading digest: a Panel can't show which day its Items came in…", issue 2444): the rows are drawn under a
   * heading per day they were created, newest day first, in the order `items` has them inside a day. Under Manual a row is let go within its day, which
   * sends the new order, and never on another day, where it goes back. A row from elsewhere arrives at the top, as on a sorted Panel.
   */
  dateHeaded?: boolean;
  /** A board whose closed cards each sit under the row of their ending (its Closed column), so a card does not name it again. */
  endingHeaded?: boolean;
  /**
   * A gathered list's rows under a heading each, in the order given ("Group a
   * Filter panel's items by the Dashboard or Panel they are filed on", issue
   * 805). `items` is still the one distinct list - what is picked, counted and
   * kept in step with the snapshot - and this is only how it is drawn, so an
   * Item under two headings is one row picked in both.
   */
  groups?: readonly FilterGroup[] | undefined;
  emptyMessage: React.ReactNode;
  /**
   * Items this list draws that the Workspace's read lacks, with their filings: the closings a board's Closed rows read
   * in pages (issue 1958). Only what a row's menu says of them - the Panels each is also on, the stages and endings it
   * can be given - is read from them, so such a row's menu says what any other's does.
   */
  alsoRead?: { items: readonly Item[]; filings: readonly Filing[] } | undefined;
  /**
   * That this list sits under other things in a column, and is to be as tall as
   * what they leave rather than as the whole column - the Inbox, under its
   * capture form. A list that is a Panel's whole contents keeps the default,
   * which is the whole of the box it is in.
   */
  fillsTheRestOfItsColumn?: boolean;
}) {
  const { data } = useSnapshot(workspaceId);
  const openItem = useOpenItem();
  // Every workspace, for the Inboxes the picker offers an item that belongs to
  // none of them. The same cached read the tabs above are already doing.
  const { data: allWorkspaces } = useWorkspaces();
  /**
   * The filings that file - the one reading this list asks whenever it needs to
   * know whether an Item is in the Inbox, so the four places below cannot come
   * to different answers about the same row ("Add a Filter panel that shows
   * every filed item due in a window", issue 463).
   */
  const filed = useMemo(
    () => filingsThatFile(data?.filings ?? [], data?.panels ?? [], data?.whiteboards?.cards),
    [data?.filings, data?.panels, data?.whiteboards?.cards],
  );
  /** What `alsoRead` holds that the Workspace's read does not: an Item both hold is the Workspace's. */
  const beyond = useMemo(() => {
    const held = new Set((data?.items ?? []).map((one) => one.id));
    const items = (alsoRead?.items ?? []).filter((one) => !held.has(one.id));
    const ids = new Set(items.map((one) => one.id));
    return { items, filings: (alsoRead?.filings ?? []).filter((filing) => ids.has(filing.itemId)) };
  }, [data?.items, alsoRead]);
  /** The Items that are inside another, whose status is their own. */
  const insideAParent = useMemo(() => new Set((data?.children ?? []).map((row) => row.childId)), [data?.children]);
  /** Each Item's filings, grouped once for the list so a row's stage choices ("Board view: an Item's step in a process can't be recorded", issue 1895) scan its own, not the Workspace's. */
  const filingsByItem = useMemo(() => {
    const by = new Map<string, Filing[]>();
    for (const filing of [...(data?.filings ?? []), ...beyond.filings]) {
      const held = by.get(filing.itemId);
      if (held) held.push(filing);
      else by.set(filing.itemId, [filing]);
    }
    return by;
  }, [data?.filings, beyond]);
  /** Each Item's open run, looked up once for the list rather than searched per row. */
  const runsByItem = useMemo(
    () => new Map((data?.agentRuns ?? []).map((run) => [run.itemId, run])),
    [data?.agentRuns],
  );
  const command = useCommand();
  /**
   * Why the last filing from this list was refused, said above the rows once the
   * row is back where it was.
   *
   * **Held here rather than read off the mutation**, which keeps only the latest
   * change: with a second filing made while the first waited, the first's refusal
   * would go unsaid and its row would come back with no reason.
   *
   * **Kept with the Item it was about**, so a question open for another Item when
   * the answer arrives does not say it as its own.
   */
  const [failure, setFailure] = useState<{ itemId: string; why: string } | null>(null);
  /**
   * Hands a filing to the tab's queue (`changeQueue.ts`): drawn at once, sent
   * when those made before it have been answered. Answers with the server's
   * answer, which a refusal turns into `failure`.
   */
  const file = (
    args: Extract<CommandArgs, { name: 'move_item_to_panel' | 'add_item_to_panel' | 'remove_item_from_panel' }>,
  ): Promise<unknown> => {
    setFailure(null);
    const answer = command.mutateAsync(args);
    answer.catch((error: unknown) => {
      // Nothing to say for a filing sent back with a Panel that was not made: the Panel said so.
      const why = refusalFrom({ error });
      if (why) setFailure({ itemId: args.payload.itemId, why });
    });
    return answer;
  };
  const send = useSendCommand();
  const latestSnapshot = useLatestSnapshot();
  const queryClient = useQueryClient();
  const offerToUndo = useUndo();
  const navigate = useNavigate();
  const [moving, setMoving] = useState<Item | null>(null);
  /** The Inbox row whose *File…* window is open (issue 2039). */
  const [filing, setFiling] = useState<Item | null>(null);
  /** The item being added to a second panel from its menu, if any. */
  const [adding, setAdding] = useState<Item | null>(null);
  /** The Item whose "Send to Claude…" window is open (issue 1159). */
  const [sendingToClaude, setSendingToClaude] = useState<Item | null>(null);
  const openedFrom = useRef<HTMLElement | null>(null);

  /**
   * The rows picked out of this list's scope ("Select several items…", issue
   * 169; "Select across every panel of a dashboard", issue 863): every Panel of
   * a Dashboard shares one, and the Inbox has one of its own.
   */
  const scope =
    panelId !== null && openDashboardId !== null
      ? dashboardScope(openDashboardId)
      : inboxScope(workspaceId);
  const onDashboard = panelId !== null && openDashboardId !== null;
  /** The Panel the rows here are filed on, which a move from one of them leaves: none in the Inbox or on a Filter. */
  const rowPanel = panelId !== null && !gathered ? panelId : null;
  const selection = useSelection(scope);
  /** How many picked rows make a selection several: one on a touch device, two with a pointer. */
  const several = useSeveral();
  const setSelection = (update: Selection | ((was: Selection) => Selection)) =>
    updateSelection(scope, typeof update === 'function' ? update : () => update);
  /** What a Filter panel's heading is going to, as its tooltip says. */
  const goingTo = (group: FilterGroup) =>
    group.panelId !== null && group.dashboardName !== null ? `${group.name} · ${group.dashboardName}` : group.name;
  /**
   * A grouped Filter panel's heading goes to what it names: a Panel, by the
   * landing Show asks for with no Items (the board of its Dashboard clears a
   * hiding filter, scrolls and outlines), or a Dashboard, at its top. Asking
   * comes before switching, so the board finds the request when it draws.
   */
  const goToGroup = (group: FilterGroup) => {
    if (group.panelId !== null) askToShow({ dashboardId: group.dashboardId, panelId: group.panelId, itemIds: [] });
    if (group.dashboardId === openDashboardId) return;
    void navigate({
      to: '/w/$workspaceId/d/$dashboardId',
      params: { workspaceId, dashboardId: group.dashboardId },
    });
  };
  /** Everything a selection put on screen, gone together. */
  const stopSelecting = () => endSelection(scope);

  // A Workspace holding Items in Items draws their changes ahead with code of
  // its own, fetched here on its first draw (`ChildrenDrawn`, drawnAhead.ts).
  const holdsAny = (data?.children?.length ?? 0) > 0 || items.some(holdsItems);
  useEffect(() => {
    if (holdsAny) void import('../childrenDrawnAhead').catch(() => {});
  }, [holdsAny]);
  /**
   * The picked rows this list shows, in the order it shows them. The Inbox's
   * bar also carries the child rows ticked under its parents, which are lists
   * of their own (issue 1825); a Dashboard's bar reads every pick already.
   */
  const pickedHere = pickedInTheList(selection, items);
  const held = onDashboard || heldBy ? null : new Set((data?.children ?? []).map((row) => row.childId));
  const picked =
    !held || held.size === 0
      ? pickedHere
      : [
          ...pickedHere,
          ...(data?.items ?? []).filter(
            (item) => stillOpen(item) && held.has(item.id) && selection.picked.has(item.id) && !pickedHere.includes(item),
          ),
        ];

  // Says what this list shows, so the scope can drop what none of its lists
  // show any more - **dropped, not merely hidden**, or a row moved out from its
  // own menu and put back by an undo would return already ticked, with the next
  // Move to… quietly carrying an item nobody had picked. A Dashboard's own bar
  // does the dropping across all its Panels; the Inbox's list is the only one
  // there is, so it does its own.
  const shownIds = useMemo(() => items.map((item) => item.id), [items]);
  useShowing(scope, asACardMenu ? NOTHING_SHOWN : shownIds, hidden);
  useHeldTo(onDashboard || heldBy || asACardMenu ? null : scope);

  const filingSeveral = useFilingSeveral({ workspaceId, openDashboardId, scope, picked, alsoFiled: beyond.filings });
  const splitting = useSplitting(workspaceId);
  // *Add a child item…* on a row and a named category heading's +: Capture opened for the Panel of items this list is
  // ("Panels: a new Item can't be added straight inside another Item or under a category heading", issue 2088). None on a
  // Filter, the Inbox or All items, and no + under a finger, which has no hover to show it.
  const openCaptureOn = useOpenCaptureOn();
  const coarse = useCoarsePointer();
  const capturePanel = onDashboard ? data?.panels.find((one) => one.id === panelId) : undefined;
  const capturesHere = openCaptureOn && capturePanel && panelTakesItems(capturePanel) ? openCaptureOn : null;
  // A whiteboard card's menu is the menu of a row of its Panel, whose Items take a child as any Panel's do.
  const addAChildTo = openCaptureOn && capturePanel && (panelTakesItems(capturePanel) || panelIsAWhiteboard(capturePanel))
    ? (parent: Item) => openCaptureOn({ workspaceId, dashboardId: openDashboardId!, parent: { id: parent.id, name: itemLabel(parent) } })
    : undefined;
  const addUnder = capturesHere && capturePanel && !coarse
    ? (category: string) => capturesHere({ panelId: capturePanel.id, name: capturePanel.name, workspaceId, dashboardId: openDashboardId!, category })
    : undefined;
  const editing = useEditingSeveral({
    workspaceId,
    picked,
    filing: filingSeveral.filing,
    scope,
  });
  const { whereItIs, showOnItsPanel, nameOf } = filingSeveral;
  /** The whiteboards the Item has a card on: a card files it there, though no filing says so. */
  const boardsWithACardOf = (item: Item): string[] => (data?.whiteboards?.cards ?? []).filter((card) => card.itemId === item.id).map((card) => card.panelId);
  /** Puts Items inside the Item chosen in *Move to…*'s window, each leaving what it leaves when put there from the row it was picked on. */
  const putInsideFromHere = (chosen: readonly Item[], target: Item) =>
    void (async () => {
      const snapshot = await latestSnapshot(workspaceId);
      const { addAsChildren } = await import('./addAsChildren');
      const gestures = itsCard ? await import('../whiteboard/gestures') : null;
      addAsChildren(
        { workspaceId, send, latest: latestSnapshot, offerToUndo: gestures && itsCard ? gestures.offeredWithItsCard(offerToUndo, itsCard) : offerToUndo, data: snapshot, where: gestures && openDashboardId ? gestures.pickedOnTheBoard(openDashboardId, null) : { panelId, heldBy: heldBy?.id ?? null, dashboardId: onDashboard ? openDashboardId : null, selection: false } },
        chosen,
        target,
        'chosen',
      );
    })();

  /**
   * Enter with a selection held in the Inbox: each picked Item to its own
   * proposed Panel ("Accept the proposals of a selection with Enter", issue
   * 1112). Fetched on the first press, so none of it is in the initial bundle.
   */
  const acceptSelection = () => acceptEach(picked);
  const filingOnTop = useRef(false);

  /**
   * Files each of `chosen` on its own proposed Panel, with one Undo: Enter on a
   * selection, and a proposal group's File all and Shift+Enter ("File a
   * proposal group in one action", issue 1167), which is the group taken as the
   * selection. Where everything went to one Panel the bar offers Show and Also
   * show on… as well.
   */
  const acceptEach = (chosen: readonly Item[]) => {
    if (filingSeveral.filing || filingOnTop.current) return;
    const toPanels = (notes: readonly Item[], offer: (change: Undoable) => void) =>
      import('../inboxTriage').then((follow) =>
        follow.acceptSelection({
          picked: notes,
          // The same reading the chip is drawn from, so a suggestion that is not drawn is not taken.
          panelFor: (item) => {
            const top = topFor(item);
            return top?.kind === 'panel' ? top.panelId : undefined;
          },
          categoryFor: (item) => {
            const top = topFor(item);
            return top?.kind === 'panel' ? top.category : null;
          },
          categoryRefused: (item, category, failure) =>
            setFailure({
              itemId: item.id,
              why: `It did not become ${category}. ${failure === undefined ? 'It was changed elsewhere first.' : whyNotDone(failure)}`,
            }),
          filings: data?.filings ?? [],
          workspaceId,
          scope,
          send,
          whereItIs,
          nameOf,
          putSeveralBack: filingSeveral.putSeveralBack,
          offerToUndo: offer,
          nextSteps: filingSeveral.nextSteps,
        }),
      );
    // Only Panels to file on: today's filing, with its Show and Also show on… offered after.
    if (chosen.every((item) => (topFor(item)?.kind ?? 'panel') === 'panel')) {
      filingOnTop.current = true;
      void toPanels(chosen, offerToUndo).finally(() => {
        filingOnTop.current = false;
      });
      return;
    }
    // A sub-task group is put inside its Item and an extra-info group is merged into it: fetched on the first press.
    if (!data) return;
    // Pressed again while the first press is still being filed, it sends nothing more.
    filingOnTop.current = true;
    void import('../topFiling')
      .then((follow) =>
      follow.fileOnTop({
        notes: chosen,
        topOf: topFor,
        items: filingWorld.open,
        workspaceId,
        send,
        latest: latestSnapshot,
        offerToUndo,
        data,
        readEveryInboxAgain: () => void queryClient.invalidateQueries({ queryKey: ['snapshot'] }),
        onPanels: toPanels,
      }),
      )
      .finally(() => {
        filingOnTop.current = false;
      });
  };

  /**
   * Puts an item back on every panel it was on, in the order each was in
   * (`puttingBack.ts`, fetched when Undo is pressed).
   */
  const putItBackOn = async (item: Item, panels: { panelId: string; order: string[] }[]) =>
    (await fetchedChunk(() => import('../puttingBack'))).putItBackOn({ workspaceId, send, latest: latestSnapshot }, item, panels);

  /** The stages a move of `item` onto `panelId` (null: the Inbox) takes off, from the Panel it leaves or, naming none, every one it is on. */
  const movingLoses = (item: Item, panelId: string | null, leaving?: string) =>
    lossesOf(data, [item.id], {
      kind: 'filing',
      leaves: leavingWithOtherLists(data, item.id, panelId, leaving ? [leaving] : undefined) ?? 'every',
      arrives: panelId === null ? [] : [panelId],
    });
  /** Files an item as `moveNow` does, first asking where that takes its stage off the last Panel of its list ("One flow per Item", issue 1993). */
  const move: typeof moveNow = (item, panelId, atAmongDrawn, intoWorkspace, leaving, outOf, landed, how) =>
    afterAsking(stageLossLine(movingLoses(item, panelId, leaving), { kind: 'leaves' }), () =>
      moveNow(item, panelId, atAmongDrawn, intoWorkspace, leaving, outOf, landed, how),
    );
  /**
   * Files an item, at a place counted among the rows the target panel *draws*.
   *
   * Drawn rather than held, because that is what every caller has: a menu move
   * knows which row it is, and a drop knows which gap it was let go over. The
   * mapping to the order the panel holds is `placeAmongHeld`, and it is not the
   * same list - a filing outlives its item being finished.
   */
  const moveNow = (
    item: Item,
    panelId: string | null,
    atAmongDrawn = 0,
    intoWorkspace?: string,
    /**
     * The Panel it is moved from, the only one it comes off. Absent takes it off
     * every Panel, which is what a move from the Inbox and an undo mean
     * (issue 923).
     */
    leaving?: string,
    /**
     * The parents it is dragged out of, which the same change takes it out of ("Drag to nest in Panels and the
     * Inbox", issue 1859); it then comes off no Panel but `leaving`.
     */
    outOf: readonly string[] = [],
    /** Where the row dragged was picked, when this is the drop of one: it is picked where it lands (`pickWhereItLands`). */
    landed?: { wasIn: string | null },
    /** How a first filing out of the Inbox was made ("Inbox filing suggestions: a match can't tell a taken suggestion from your own choice", issue 2108): by hand unless the caller took a suggestion. */
    how: FiledHow = 'chosen',
  ) => {
    const before = whereItIs(item);
    // The stage it takes off its Panel, which an Undo sets again once it is back ("One flow per Item", issue 1993).
    const lost = movingLoses(item, panelId, leaving);
    // Which workspace the move is made in - this one, unless the picker chose
    // another workspace's Inbox for an item that belongs to none ("Capture
    // something before you know which workspace it belongs to", issue 165).
    const inWorkspace = intoWorkspace ?? workspaceId;
    /**
     * That this move is also what decides where the item belongs, which is what
     * makes it irreversible: an item belonging to no workspace is a question,
     * and once answered there is no putting the question back.
     *
     * **So no way back is offered for it**, rather than one that would quietly
     * do less than it says. Undoing the filing would take the item off the
     * panel and leave it in this workspace's Inbox alone, not back in every
     * workspace's - and an offer that restores something other than what was
     * there is worse than no offer ("Undo what just happened", issue 144).
     */
    const decides = !workspaceIsDecided(item);
    // The order the target panel is in afterwards, which is what the command
    // carries: a whole arrangement rather than a position, so two moves
    // arriving out of turn cannot compose into an order nobody asked for. The
    // Inbox has no order - it is by age - so moving there sends none.
    //
    // Built from what the panel *holds* rather than from what it draws: a
    // filing outlives its item being finished, and an order that left those out
    // would be refused by a panel that has ever held one.
    const order =
      panelId === null
        ? []
        : (() => {
            const held = filedOrderOnPanel(data?.filings ?? [], panelId);
            const drawn = itemsOnPanel(data?.items ?? [], data?.filings ?? [], panelId).map((i) => i.id);
            return orderWithItemAt(held, item.id, placeAmongHeld(held, drawn, item.id, atAmongDrawn));
          })();

    // Whatever asked for it closes at the click: the row is already where it was
    // sent, and a refusal is said above the rows once it is back.
    setMoving(null);
    setAsking(null);
    // The places inside the parents it leaves, as they stand now: what Undo puts it back into.
    const rows = data?.children ?? [];
    // Only parents this copy still shows it inside are named: one gone from here would refuse the whole filing.
    const leftInside =
      panelId === null
        ? []
        : outOf.filter((parentId) => data?.items.some((one) => one.id === parentId) && rows.some((row) => row.parentId === parentId && row.childId === item.id));
    const wasInside = leftInside.map((parentId) => ({ parentId, was: childIdsOf(rows, parentId) }));
    // Whenever it is dragged out, the Panels it comes off are named, even if its row has since gone from this copy.
    const commandId = uuidv7();
    const answer = file({
      name: 'move_item_to_panel',
      payload: {
        commandId,
        issuedAt: new Date().toISOString(),
        workspaceId: inWorkspace,
        itemId: item.id,
        panelId,
        order,
        // Only a filing onto a Panel is ever a first filing out of the Inbox.
        ...(panelId === null ? {} : { how }),
        ...(panelId === null
          ? {}
          : outOf.length > 0
            ? { fromPanelIds: leavingWithOtherLists(data, item.id, panelId, [leaving ?? panelId])!, fromParentIds: leftInside }
            : leaving
              ? { fromPanelIds: leavingWithOtherLists(data, item.id, panelId, [leaving])! }
              : {}),
      },
    });
    // Leaving Panels of another stage list it takes To do, drawn ahead and put back by the same Undo ("One flow per Item", issue 1994).
    const toDo =
      panelId !== null && otherListPanelIds(data, item.id, panelId).length > 0
        ? takesStatus({ send, workspaceId: inWorkspace, offerToUndo }, 'to_do', 'To do')(item, answer)
        : null;
    // To the Inbox is out of every Item holding it as well, which the move does
    // itself ("Brainstorming: an Item can't hold other Items", issue 1825):
    // each parent with its whole order as it stands now, for Undo to put it back where it was.
    const leftParents =
      panelId === null
        ? parentIdsOf(data?.children ?? [], item.id).map((parentId) => ({ parentId, was: childIdsOf(data?.children ?? [], parentId) }))
        : [];
    // Onto a whiteboard it files by a card the move wrote, named by the move's command, which Undo takes off again: one the Item
    // already had there is another card, so it stays (issue 2283).
    const onABoard = panelId !== null && (data?.panels ?? []).some((one) => one.id === panelId && panelIsAWhiteboard(one));
    // A move that leaves a whiteboard takes its card off, which Undo puts back before anything else, so the Item is never in the Inbox between.
    const leavesABoard = (leavingWithOtherLists(data, item.id, panelId, leaving ? [leaving] : undefined) ?? []).some((left) =>
      (data?.panels ?? []).some((one) => one.id === left && panelIsAWhiteboard(one)),
    );
    const putTheCardsBack = leavesABoard ? putCardsBackBefore : putCardsBackAfter;
    const takeTheCardOff = () =>
      send({
        name: 'remove_item_from_panel',
        payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: inWorkspace, itemId: item.id, panelId: panelId!, cardId: cardIdFor(commandId, panelId!) },
      });
    if (landed) pickWhereItLands(item.id, landed.wasIn, scopeWhereItLands(data?.panels ?? [], panelId, workspaceId), answer);
    // An undecided item moved to a workspace's Inbox has nothing to
    // offer: nothing to put back, and nowhere to show.
    if (decides && panelId === null) return;
    // Offered at the click rather than once the server has answered, and taken
    // back if it refuses: Undo waits its turn behind the move it reverses. Its
    // code is fetched now, so pressing it puts the item back at once.
    if (!decides) void import('../puttingBack').catch(() => {});
    offerToUndo({
      what: `“${itemLabel(item)}” moved to ${nameOf(panelId)}`,
      unlessRefused: answer,
      // The title is what the bar shortens, never where it went.
      split: { title: `“${itemLabel(item)}”`, rest: ` moved to ${nameOf(panelId)}` },
      // Every panel it was on, not the first of them: the move above may
      // have taken it off one, and the undo sends no Panel to leave, which
      // takes it off everything before putting it back on each (issue
      // 142, issue 923). **Withheld for
      // an undecided item**, whose move decides its workspace and cannot
      // be put back (`decides` above); it still gets the two below.
      ...(decides
        ? {}
        : {
            // And the cards the move took off (to the Inbox, or off a whiteboard), behind the move back, or before it where a whiteboard was left (`putCardsBackBefore`).
            undo: andItsStatus(andTheirStages(putTheCardsBack(send, inWorkspace, [answer], () =>
              wasInside.length > 0
                ? // Inside its parents first, then off only the Panel it landed on: never through the Inbox.
                  fetchedChunk(() => import('../puttingBack')).then((loaded) =>
                    loaded.putBackAfterDragOut({ workspaceId, send, latest: latestSnapshot }, item.id, {
                      parents: wasInside,
                      panelId: panelId!,
                      before,
                    }),
                  )
                : (async () => {
                    // Back where it was first, so it is never in the Inbox between, then the card it was filed by off.
                    await Promise.all([
                      // On no Panel before a move to the Inbox is on none now: only the parents to go back into.
                      (before.length > 0 || leftParents.length === 0) &&
                        // Its card was its only place: the cards are back already, so it comes off the Panel it went to and is not sent to the Inbox.
                        (leavesABoard && before.length === 0
                          ? !onABoard &&
                            send({
                              name: 'remove_item_from_panel',
                              payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: inWorkspace, itemId: item.id, panelId: panelId! },
                            })
                          : putItBackOn(item, before)),
                      leftParents.length > 0 &&
                        fetchedChunk(() => import('../puttingBack')).then((loaded) =>
                          loaded.putBackInParents({ workspaceId, send, latest: latestSnapshot }, item.id, leftParents),
                        ),
                    ]);
                    if (onABoard) await takeTheCardOff();
                  })(),
            ), send, inWorkspace, lost), toDo),
          }),
      // Onto a panel only: a move to the Inbox has nowhere to show and
      // nothing to also show on ("Show and Also show on… in the undo
      // bar after moving an Item", issue 849).
      ...(panelId
        ? {
            show: () => void showOnItsPanel([item.id], panelId),
            alsoShowOn: () => {
              openedFrom.current = null;
              setFailure(null);
              setAdding(item);
            },
          }
        : {}),
    });
  };

  /**
   * Which of this workspace's Items may be saying what another one already
   * said ("Flag a captured note that says what another one already said", issue
   * 407; extended in issue 410 to include filed Items). Every Panel's list needs
   * this now, not just the Inbox's, so it is memoized on the snapshot rather
   * than recomputed on every one of a dashboard's several `ItemList`s on every
   * render.
   */
  const flagged = useMemo(
    // Which items are in the Inbox is half of the rule a pair is offered by,
    // and a filing onto a Filter leaves an item there (`filed` above).
    () => itemsThatMayBeDuplicates(data?.items ?? [], filed, data?.duplicates ?? [], data?.children),
    [data?.items, filed, data?.duplicates, data?.children],
  );

  /**
   * What the held copy lets a suggestion name now, read once per snapshot rather than for each row ("Inbox filing
   * suggestions: the row's chip, groups, Enter and File all only know a Panel", issue 2040).
   */
  const filingWorld = useMemo(() => suggestionWorld(data), [data]);
  /** The first of an Item's suggestions still possible: a Panel that takes tasks, or an Item still open. */
  const topFor = (item: Item): FilingSuggestion | undefined => topSuggestion(item, { ...filingWorld, note: item });

  /**
   * The top suggestion an Item's row draws as a chip, resolved to the live name of what it names: a Panel, or an Item,
   * whichever kind it is, coloured by how sure it is - the display half of "Propose where a captured note belongs,
   * without filing it there" (issue 298).
   *
   * **One function, not two kept in step by convention.** `acceptRoutingFor`, the groups and what Enter takes read
   * this, so exactly one place decides a suggestion is still good - a chip that would not be drawn can never be taken
   * either. A target that finished, went, or is a Panel flagged Never propose reads as no suggestion, and the next one
   * is the top: a stale list draws fewer chips, never a wrong one.
   */
  const routingProposalFor = (
    item: Item,
  ):
    | {
        suggestion: FilingSuggestion;
        key: string;
        kind: FilingSuggestion['kind'];
        target: string;
        /** What the chip reads: the target, led by its Dashboard where another Panel of the Workspace shares the name. */
        chipTarget: string;
        place: string;
        reason: string;
        sureness: FilingSuggestion['sureness'];
        /** A Panel suggestion's Dashboard, for its group's header. */
        dashboardName: string | null;
      }
    | undefined => {
    const top = topFor(item);
    if (!top) return undefined;
    const base = { suggestion: top, key: suggestionGroupKey(top), kind: top.kind, reason: top.reason, sureness: top.sureness };
    if (top.kind === 'panel') {
      const panel = filingWorld.panels.get(top.panelId)!;
      const dashboard = data?.dashboards.find((d) => d.id === panel.dashboardId);
      const chipTarget = chipPanelName(panel, data?.panels ?? [], data?.dashboards ?? []);
      return { ...base, target: panel.name, chipTarget, place: dashboard ? `${dashboard.name} ▸ ${panel.name}` : '', dashboardName: dashboard?.name ?? null };
    }
    const target = itemLabel(filingWorld.open.get(top.itemId)!);
    return { ...base, target, chipTarget: target, place: '', dashboardName: null };
  };

  /** Files `item` as a task on `panelId`, under `category` where one was named: the picker's own move, and so a chip's and Enter's. */
  const fileOnPanel = (item: Item, panelId: string, category: string | null, how: FiledHow) => {
    move(item, panelId, 0, undefined, undefined, undefined, undefined, how);
    if (!category) return;
    // A refusal is said above the rows, which leaves the move's Undo in the bar; Undo leaves the category as it is.
    const refused = (failure?: unknown) =>
      setFailure({
        itemId: item.id,
        why: `It did not become ${category}. ${failure === undefined ? 'It was changed elsewhere first.' : whyNotDone(failure)}`,
      });
    send({
      name: 'set_item_category',
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, category },
    }).then(
      (answer) => {
        if ((answer as { applied?: boolean } | undefined)?.applied === false) refused();
      },
      (failure: unknown) => refused(failure ?? 'It was refused.'),
    );
  };

  /**
   * Taking the top suggestion - the same filing the picker makes for a Panel, a sub-task or extra info, by being the
   * same call, so accepting a chip and picking the same target by hand land the Item the same way.
   */
  const acceptRoutingFor = (item: Item): (() => void) | undefined => {
    const top = topFor(item);
    if (!top) return undefined;
    return top.kind === 'panel' ? () => fileOnPanel(item, top.panelId, top.category, 'suggestion') : () => acceptEach([item]);
  };

  /** The note(s) a flagged row may repeat, named for the chip's hover. */
  const duplicateNamesOf = (item: Item): string =>
    possibleDuplicatesOf(item.id, data?.items ?? [], filed, data?.duplicates ?? [], data?.children)
      .map((other) => `“${itemLabel(other)}”`)
      .join(', ');

  /**
   * Settles every pair this row is currently flagged in as not a duplicate,
   * in one go ("Say a flagged pair is not a duplicate", issue 408).
   *
   * **The row asks for all of it at once because it knows none of it** - which
   * pair, or how many, waits until the form is opened, exactly as the mark
   * itself does (`mayBeADuplicate`, ItemRow.tsx). The common case is one pair,
   * so this is ordinarily indistinguishable from settling the one; where there
   * is more than one, this is the quick way to clear the row, and the form is
   * still where a single pair among several is settled on its own.
   *
   * **`possibleDuplicatesOf`, not the raw pairs `data.duplicates` carries.**
   * The mark this menu entry is offered from is `mayBeADuplicate`, which comes
   * from `itemsThatMayBeDuplicates` - the same asymmetric rule, so this only
   * ever settles a pair the row actually showed. Settling one it never drew
   * would be settling something nobody was ever asked about.
   */
  const settleNotADuplicateFor = (item: Item): (() => void) | undefined => {
    const others = possibleDuplicatesOf(
      item.id,
      data?.items ?? [],
      // The same reading `flagged` above is built from, so this settles only
      // what that mark actually offered.
      filed,
      data?.duplicates ?? [],
      data?.children,
    ).map((other) => other.id);
    if (others.length === 0) return undefined;
    return () => {
      const envelopeWith = (otherItemId: string, settled: boolean) => ({
        name: 'set_duplicate_settled' as const,
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          itemId: item.id,
          otherItemId,
          settled,
        },
      });
      // Every pair is drawn settled at the click and the way back is offered
      // there, as if all of them will land. Each is answered on its own: one
      // being refused (the other note dismissed a moment earlier) must not cost
      // the offer to undo the ones that landed, nor put back the one that did not.
      const refused = new Map<string, unknown>();
      const answers = Promise.all(
        others.map((otherId) => send(envelopeWith(otherId, true)).catch((error: unknown) => void refused.set(otherId, error))),
      );
      offerToUndo({
        what:
          others.length === 1
            ? `"${itemLabel(item)}" is not a duplicate`
            : `"${itemLabel(item)}" is not a duplicate of ${others.length} notes`,
        undo: () => Promise.all(others.filter((otherId) => !refused.has(otherId)).map((otherId) => send(envelopeWith(otherId, false)))),
        saidAfter: answers.then(() =>
          refused.size === 0
            ? undefined
            : {
                what: `"${itemLabel(item)}" is still marked as a possible duplicate. ${whyNotDone([...refused.values()][0])}`,
                ...(refused.size === others.length ? { nothingLanded: true as const } : {}),
              },
        ),
      });
    };
  };

  /** The order this panel would be in with the item at this place among its rows. */
  const orderFor = (panelId: string, item: Item, atAmongDrawn: number) => {
    const held = filedOrderOnPanel(data?.filings ?? [], panelId);
    const drawn = itemsOnPanel(data?.items ?? [], data?.filings ?? [], panelId).map((i) => i.id);
    return orderWithItemAt(held, item.id, placeAmongHeld(held, drawn, item.id, atAmongDrawn));
  };

  /**
   * Somewhere else in the same panel.
   *
   * **`add_item_to_panel`, not `move_item_to_panel`, and that is the fix rather
   * than a preference.** A move takes the item off every panel before writing
   * the target's order, which is what a move means — so sending one to reorder
   * a row inside *this* panel silently took it off every other panel showing
   * it. Adding it to a panel it is already on writes that panel's order and
   * touches nothing else, which is exactly what a reorder is.
   */
  const reorder = (item: Item, panelId: string, atAmongDrawn: number, orderGiven?: string[]) => {
    const before = filedOrderOnPanel(data?.filings ?? [], panelId);
    const order = orderGiven ?? orderFor(panelId, item, atAmongDrawn);
    if (order.join() === before.join()) return;

    const answer = file({
      name: 'add_item_to_panel',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        itemId: item.id,
        panelId,
        order,
      },
    });
    offerToUndo({
      what: `“${itemLabel(item)}” moved in ${nameOf(panelId)}`,
      unlessRefused: answer,
      undo: () =>
        send({
          name: 'add_item_to_panel',
          payload: {
            commandId: uuidv7(),
            issuedAt: new Date().toISOString(),
            workspaceId,
            itemId: item.id,
            panelId,
            order: before,
          },
        }),
    });
  };

  /**
   * The same item on one more panel, leaving the panels it is on alone.
   *
   * Everything except the command is what a move does, including the undo -
   * whose inverse is simply taking it off again, since nothing else changed.
   */
  const add = (item: Item, panelId: string, atAmongDrawn: number, landed?: { wasIn: string | null }) => {
    // Another list's Panel is no place to add it: said, with nothing sent, and a question about it stays open ("One flow per Item", issue 1994).
    const notHere = addGreyedFor(data, [item], panelId);
    if (notHere) {
      setFailure({ itemId: item.id, why: notHere });
      return;
    }
    // Adding it where it already is changes nothing — and the undo would take
    // it off a panel it was legitimately on, which is worse than doing nothing.
    if ([...(data?.filings ?? []), ...beyond.filings].some((f) => f.itemId === item.id && f.panelId === panelId) || boardsWithACardOf(item).includes(panelId)) {
      setAdding(null);
      setAsking(null);
      return;
    }
    const order = orderFor(panelId, item, atAmongDrawn);

    setAsking(null);
    setAdding(null);
    const answer = file({
      name: 'add_item_to_panel',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        itemId: item.id,
        panelId,
        order,
      },
    });
    if (landed) pickWhereItLands(item.id, landed.wasIn, scopeWhereItLands(data?.panels ?? [], panelId, workspaceId), answer);
    offerToUndo({
      what: `“${itemLabel(item)}” added to ${nameOf(panelId)}`,
      unlessRefused: answer,
      undo: () =>
        send({
          name: 'remove_item_from_panel',
          payload: {
            commandId: uuidv7(),
            issuedAt: new Date().toISOString(),
            workspaceId,
            itemId: item.id,
            panelId,
          },
        }),
    });
  };

  /**
   * This panel stops showing the item; every other panel holding it carries on,
   * and one that was its only place, a whiteboard's card included, leaves it back in the Inbox.
   */
  const removeFromHere = (item: Item, panelId: string) =>
    afterAsking(stageLossLine(lossesOf(data, [item.id], { kind: 'filing', leaves: [panelId] }), { kind: 'leaves' }), () => removeNow(item, panelId));
  const removeNow = (item: Item, panelId: string) => {
    const before = filedOrderOnPanel(data?.filings ?? [], panelId);
    // The stage it leaves with the Panel, which an Undo sets again once it is back.
    const lost = lossesOf(data, [item.id], { kind: 'filing', leaves: [panelId] });
    const answer = file({
      name: 'remove_item_from_panel',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        itemId: item.id,
        panelId,
      },
    });
    offerToUndo({
      what: `“${itemLabel(item)}” removed from ${nameOf(panelId)}`,
      unlessRefused: answer,
      // Back on, in the order the panel was in - which still names it,
      // because that order was read before it was taken off; then any cards
      // the move to the Inbox took with it.
      undo: andTheirStages(
        putCardsBackAfter(send, workspaceId, [answer], () =>
          send({
            name: 'add_item_to_panel',
            payload: {
              commandId: uuidv7(),
              issuedAt: new Date().toISOString(),
              workspaceId,
              itemId: item.id,
              panelId,
              order: before,
            },
          }),
        ),
        send,
        workspaceId,
        lost,
      ),
    });
  };

  /** A tick clicked, which is a row picked or a span reached across. */
  const pick = (item: Item, withShift: boolean) => {
    setSelection((was) =>
      afterClicking(
        // In the order drawn, so a shift-click reaches across what is between
        // the two rows on the screen, groups included.
        drawnItems.map((row) => row.id),
        was,
        item.id,
        withShift,
      ),
    );
  };

  /**
   * Which gap a dragged row is currently over, or null when nothing is being
   * dragged across this list. Drawn as a line between two rows.
   */
  const [landingAt, setLandingAt] = useState<number | null>(null);
  /** In columns: that the gap is drawn as the trailing edge of the row before it, the one under the pointer at the end of a line. */
  const [landingAfter, setLandingAfter] = useState(false);
  /** That letting go now files the row in this list itself, not inside a row: drawn as the list outlined and labelled ("Drag to nest: nothing shows that a drop between rows files an Item on the Panel", issue 1982). */
  const [filingHere, setFilingHere] = useState(false);
  useEffect(() => {
    if (!filingHere) return;
    // A drop clears it where it is let go, which stops the event short of the document; a drag that ends elsewhere does not.
    const clear = () => setFilingHere(false);
    document.addEventListener('dragend', clear);
    return () => document.removeEventListener('dragend', clear);
  }, [filingHere]);
  /**
   * A row let go over this panel that is on a panel already, waiting for the
   * answer to which of the two was meant ("Ask whether to move an item to a
   * panel or add it to one", issue 142).
   */
  const [asking, setAsking] = useState<{ item: Item; at: number; from: string | null; outOf?: string; wasIn?: string | null } | null>(null);
  /**
   * A selection let go over this Panel with rows on other Panels, waiting for
   * the one answer for all of them (issue 1217). `at` is where they land among
   * what the Panel holds without them; `scope` is where they were picked.
   */
  const [askingSeveral, setAskingSeveral] = useState<{
    items: Item[];
    at: number;
    scope: string;
    /** That the drag switched Dashboard on the way, so the selection ends with the answer. */
    across: boolean;
    /** A card let go on a board's column, which takes the column's stage once moved (`andThen`) and is asked as one Item. */
    board?: { andThen?: AndThen; also?: AlsoChanged; outOf?: ReadonlyMap<string, readonly string[]>; landed?: { wasIn: string | null } };
  } | null>(null);
  /** The element holding every row of the list, which in columns is the one the columns are measured on and the rows are found under. */
  const rows = useRef<HTMLElement | null>(null);
  const holdRows = useCallback((element: HTMLElement | null) => {
    rows.current = element;
  }, []);
  /** How many columns the list is drawn in: what its width holds at the minimum chosen, or one before it is measured. */
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const columnCount = columns === null || measuredWidth === null ? 1 : columnsThatFit(measuredWidth, PANEL_COLUMN_WIDTHS[columns]);
  /** The rows under a heading per category, where categories are shown and any row has one. */
  const byCategory = categoryHeaded && !gathered && !heldBy && !arranged ? groupedByCategory(items) : null;
  /** The rows under a heading per day, where the Panel is grouped by date. */
  const byDay = dateHeaded && !gathered && !heldBy && !arranged ? groupedByDay(items, new Date()) : null;
  /** That a row of its own can be let go within its day: grouped by date and in the Panel's hand-set order. */
  const dayReorder = byDay !== null && !sorted && panelId !== null;
  /** That no place among the rows is aimed at: a sort decides it, or the days do, so a row from elsewhere arrives at the top. */
  const unplaced = sorted || byDay !== null;
  /** The day a row in the air is over, which is drawn with the line it would land at. */
  const [landingDay, setLandingDay] = useState<string | null>(null);
  /** Whether a row of its own can be let go under a heading to take its category: categories shown on a sorted Panel, in one column. */
  const headingsDraggable = categoryHeaded && sorted && byCategory !== null && columnCount === 1 && panelId !== null;
  /** The heading a row dragged over the headings would take the category of, which is drawn highlighted. */
  const [landingIn, setLandingIn] = useState<Aim | null>(null);
  // A drop on the middle half of a row puts the row in the air inside it (issue 1857).
  const nesting = useNestingDrop({ workspaceId, panelId, heldBy, gathered, inColumns: columns !== null, list: rows });
  /**
   * That a sorted Panel already holds the row in the air, from whichever list
   * it was picked up in - which it takes no drop of, having no new place to
   * put it. An Item from elsewhere is still filed onto it.
   */
  /** That everything in the air is a row of this list already. */
  const carriedFromHere = () => {
    const selection = selectionCarried();
    const carried = selection ? selection.ids : [itemInTheAir()];
    return carried.every((id) => id !== null && items.some((item) => item.id === id));
  };

  /** The key an Item's category is a heading by, null where it has none. */
  const headingKeyOf = (item: Item) => (item.category?.trim() ? categoryKey(item.category) : null);

  /** The Items in the air still open: the one row, or what a selection carries and still has picked. */
  const carriedItems = (): Item[] => {
    const carried = itemInTheAir();
    if (carried === null) return [];
    const selection = selectionCarried();
    const stillPicked = selection ? pickedNow(selection.scope) : null;
    const ids = selection ? selection.ids.filter((id) => stillPicked!.has(id)) : [carried];
    return ids.flatMap((id) => (data?.items ?? []).find((one) => one.id === id && stillOpen(one)) ?? []);
  };

  /**
   * Whether what is in the air comes from elsewhere than where it is let go, which is what asks Move or Add on a Panel
   * and what a move to the Inbox is of: a row on another Panel than this one (or on one at all, from a Filter or a
   * parent's rows), or in the Inbox an Item that is on a Panel. A selection arrives when any of its rows does.
   * **The one reading the drop and the label at the pointer share** (`whatLettingGoDoes`).
   */
  const arrivesHere = (): boolean => {
    const carried = itemInTheAir();
    if (carried === null) return false;
    const onAPanel = (id: string) => filed.some((filing) => filing.itemId === id);
    const selection = selectionCarried();
    if (selection) {
      const stillPicked = pickedNow(selection.scope);
      const ids = selection.ids.filter((id) => stillPicked.has(id));
      if (panelId === null) return ids.some(onAPanel);
      const heldHere = filedOrderOnPanel(data?.filings ?? [], panelId);
      return ids.some((id) => !heldHere.includes(id) && onAPanel(id));
    }
    if (panelId === null) return onAPanel(carried);
    const cameFrom = panelLiftedFrom(carried);
    const inThisList = items.some((item) => item.id === carried);
    return (!inThisList || (cameFrom !== null && cameFrom !== panelId)) && onAPanel(carried);
  };

  /**
   * What letting go here would do, and so what the label at the pointer says: this list's Panel (or the Inbox), or the row
   * the pointer is resting on to go inside it. Null while nothing is in the air.
   */
  const lettingGoHere = (event: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean }, on: 'list' | 'row') => {
    const carried = itemInTheAir();
    if (carried === null) return null;
    const from: LetGoFrom = { panelId: panelLiftedFrom(carried), arriving: on === 'row' ? true : arrivesHere() };
    const where: LetGoOn =
      on === 'row'
        ? { kind: 'row' }
        : panelId === null
          ? { kind: 'inbox' }
          : { kind: 'panel', panelId, addRefused: addGreyedFor(data, carriedItems(), panelId) !== null };
    return whatLettingGoDoes(from, where, keysOf(event));
  };

  /**
   * The row of this list in the air where it is one row, not a selection, lifted from here or from no Panel in
   * particular: what a drop under a heading acts on. One lifted from another Panel is asked, move or add, so it is not.
   */
  const rowOfHereInTheAir = (): Item | null => {
    const carried = itemInTheAir();
    if (carried === null || selectionCarried() !== null) return null;
    const from = panelLiftedFrom(carried);
    return from === null || from === panelId ? (items.find((item) => item.id === carried) ?? null) : null;
  };

  /**
   * The heading the pointer is over, among this list's category headings (`headingUnder`), read off the screen as
   * `landingUnder` reads the rows: each group's room runs from its heading to the bottom of its last row.
   */
  const aimUnder = (y: number): Aim | null => {
    const list = rows.current;
    if (!list) return null;
    const headings = [...list.querySelectorAll<HTMLElement>('[data-category-group]')].map((group) => ({
      key: group.dataset.categoryGroup || null,
      top: (group.querySelector<HTMLElement>('[data-category-heading]') ?? group).getBoundingClientRect().top,
      bottom: group.getBoundingClientRect().bottom,
    }));
    return headingUnder(headings, y);
  };

  /** The day the pointer is over, among this list's day headings (`headingUnder`), read off the screen as `aimUnder` reads categories. */
  const dayUnder = (y: number): string | null => {
    const list = rows.current;
    if (!list) return null;
    const days = [...list.querySelectorAll<HTMLElement>('[data-day-group]')].map((group) => ({
      key: group.dataset.dayGroup ?? '',
      top: (group.querySelector<HTMLElement>('[data-day-heading]') ?? group).getBoundingClientRect().top,
      bottom: group.getBoundingClientRect().bottom,
    }));
    return headingUnder(days, y)?.key ?? null;
  };

  /** Whether this list says no to what is carried: a row it holds under a sort, or under day headings anywhere but its own day. */
  const alreadyHeldWhileSorted = (y?: number) => {
    // A selection is held when it holds every one of its rows already.
    const selection = selectionCarried();
    if (unplaced && selection) return selection.ids.every((id) => items.some((item) => item.id === id));
    // Under day headings a row of its own goes only to a place in its own day: elsewhere the list says no.
    const inDays = byDay !== null ? rowOfHereInTheAir() : null;
    if (inDays !== null) return !dayReorder || y === undefined || dayUnder(y) !== (dayKeyOf(inDays.createdAt) ?? '');
    const carried = itemInTheAir();
    if (!sorted || carried === null || !items.some((item) => item.id === carried)) return false;
    // One lifted from another Panel is asked, move or add, so it is taken.
    const from = panelLiftedFrom(carried);
    const here = from === null || from === panelId;
    if (!here) return false;
    // With categories shown, a row of its own is taken only over another heading than its own, which gives it that category.
    const own = headingsDraggable && y !== undefined ? rowOfHereInTheAir() : null;
    if (own === null) return true;
    const aim = aimUnder(y!);
    return aim === null || aim.key === headingKeyOf(own);
  };

  /**
   * A row of this Panel let go over a category heading: it takes that heading's category, with one Undo
   * (`sendHeadingDrop`). No order is sent: the Panel is sorted, so the sort decides the place under the heading, and
   * under its own heading nothing changes.
   */
  const dropAmongHeadings = (item: Item, y: number) => {
    const aim = byCategory ? aimUnder(y) : null;
    if (!byCategory || !aim) return;
    const category = categoryOfDrop(byCategory, headingKeyOf(item), aim);
    if (category === undefined) return;
    const named = byCategory.find((group) => group.key === aim.key)?.name ?? 'No category';
    sendHeadingDrop({ send, offerToUndo, workspaceId, item, category, what: `“${itemLabel(item)}” moved under ${named}` });
  };

  /**
   * A row of this Panel let go under its day headings: within its own day it takes the place aimed at, as the new order
   * with one Undo (`reorder`); on another day, or off the days, nothing is sent and it goes back. The other days' rows keep
   * their places (`placeAmongDay`).
   */
  const dropWithinDay = (item: Item, event: React.DragEvent) => {
    if (!byDay || !panelId) return;
    const day = dayKeyOf(item.createdAt) ?? '';
    if (dayUnder(event.clientY) !== day) return;
    const group = byDay.find((one) => one.key === day);
    if (!group) return;
    const wasIn = group.items.findIndex((one) => one.id === item.id);
    const gapInDay = Math.max(0, Math.min(landingInDay(group, event.clientX, event.clientY).gap, group.items.length));
    const held = filedOrderOnPanel(data?.filings ?? [], panelId);
    const at = placeAmongDay(held, group.items.map((one) => one.id), item.id, placeAfterMoving(gapInDay, wasIn === -1 ? null : wasIn));
    reorder(item, panelId, 0, orderWithItemAt(held, item.id, at));
  };

  /**
   * The gap under the pointer, measured from the rows as they are drawn.
   *
   * Measured here rather than from the item list, because what a person is
   * aiming at is a place on the screen: a row that has scrolled, or one drawn
   * shorter than its neighbours, is where it looks like it is and not where an
   * index would put it.
   */
  const landingUnder = (x: number, y: number): { gap: number; after: boolean } => {
    // The rows themselves, not the line drawn between them: a landing line is
    // a child of the same list, and counting it would move the midpoints under
    // the pointer as the line follows it about.
    // Nor a parent's child rows unfolded under it, which are its list's and
    // not this one's (issue 1825).
    const drawn = [...(rows.current?.querySelectorAll<HTMLElement>('[data-item-row]') ?? [])].filter((row) => {
      const under = row.closest('[data-child-rows]');
      return under === null || !rows.current!.contains(under);
    });
    // In columns the rows are drawn a column at a time, so they are put back in
    // the order of the list, which is the order a gap is counted in.
    if (columns !== null && columnCount > 1) {
      const boxOf = new Map(drawn.map((row) => [row.dataset.itemId, row.getBoundingClientRect()]));
      const inOrder = items.flatMap((item) => boxOf.get(item.id) ?? []) as RowBox[];
      return landingOnRow(inOrder, columnCount, x, y);
    }
    const boxes = drawn.map((row) => row.getBoundingClientRect());
    if (columns !== null) return landingOnRow(boxes, 1, x, y);
    return {
      gap: whereItWouldLand(
        boxes.map((box) => box.top + box.height / 2),
        y,
      ),
      after: false,
    };
  };
  const gapUnder = (x: number, y: number): number => landingUnder(x, y).gap;

  /**
   * The gap among the rows of one day only, as they are drawn: a day's rows are dealt across the columns on their own, so the
   * rows of the other days are left out of the count ("Reading digest: a Panel can't show which day its Items came in…", issue 2444).
   */
  const landingInDay = (group: { items: readonly Item[] }, x: number, y: number): { gap: number; after: boolean } => {
    const boxes = group.items.flatMap((item) => {
      const row = rows.current?.querySelector<HTMLElement>('[data-item-row][data-item-id="' + item.id + '"]');
      return row ? [row.getBoundingClientRect()] : [];
    });
    if (columnCount > 1) return landingOnRow(boxes, columnCount, x, y);
    return { gap: whereItWouldLand(boxes.map((box) => box.top + box.height / 2), y), after: false };
  };

  /**
   * A selection let go over this list ("Drag a selection, and drop it on the
   * Dashboard it was picked on", issue 1217): the bar's Move to…, onto the gap
   * the pointer is over.
   *
   * **It files what is still picked, not what was picked up**: a row filed
   * elsewhere meanwhile has left the selection (another tab files it, the lists
   * stop showing it), and is not dropped. Read from the snapshot at the moment
   * of the drop, for the same reason.
   */
  const dropSelection = (carrying: SelectionInTheAir, x: number, y: number, keys: DropKeys) => {
    // Read before the drop ends the drag. A selection that crossed to this
    // Dashboard is over once the drop is answered: it is on a Dashboard it was
    // not picked on, where nothing shows what is left of it (issue 1218).
    const across = selectionCarriedAcross() !== null;
    const leave = () => {
      if (across) endSelection(carrying.scope);
    };
    // The drop is the end of the drag, and the source row may be gone by now -
    // filed off the screen - so its `dragend` cannot be counted on to say so.
    landItem();
    const stillPicked = pickedNow(carrying.scope);
    const byId = new Map((data?.items ?? []).filter(stillOpen).map((item) => [item.id, item]));
    let chosen = carrying.ids.filter((id) => stillPicked.has(id)).flatMap((id) => byId.get(id) ?? []);
    const panelsOf = new Map<string, string[]>();
    for (const filing of filed) panelsOf.set(filing.itemId, [...(panelsOf.get(filing.itemId) ?? []), filing.panelId]);
    const filedOn = (item: Item) => panelsOf.get(item.id) ?? [];

    if (panelId === null) {
      // Off every Panel; one already in the Inbox has nothing to leave.
      void filingSeveral
        .dropOnto(
          chosen.filter((item) => filedOn(item).length > 0),
          null,
          { at: 0, scope: carrying.scope },
        )
        .finally(leave);
      return;
    }
    // A sorted Panel keeps what it holds where the sort puts it, and takes the
    // rest at the top of the order you set.
    if (unplaced) chosen = chosen.filter((item) => !items.some((row) => row.id === item.id));
    if (chosen.length === 0) return leave();

    const ids = chosen.map((item) => item.id);
    const held = filedOrderOnPanel(data?.filings ?? [], panelId);
    const drawn = items.map((item) => item.id);
    const at = unplaced ? 0 : placeSeveralAmongHeld(held, drawn, ids, gapUnder(x, y));
    // Asked only of rows with a Panel to leave that this one does not hold: an
    // Inbox row has no answer that leaves it there, and a row already here is
    // being reordered.
    const arriving = (item: Item) => !held.includes(item.id) && filedOn(item).length > 0;
    if (chosen.some(arriving)) {
      // Shift moves and Ctrl (Option on a Mac) also adds, either one answering the question already ("Brainstorming: cards on the whiteboard can't be nested, combined or moved between boxes", issue 1830). Read as the label at the pointer reads it (`whatLettingGoDoes`); an add that is refused says why and sends nothing.
      const goes = whatLettingGoDoes(
        { panelId: null, arriving: true },
        { kind: 'panel', panelId, addRefused: addGreyedFor(data, chosen, panelId) !== null },
        keys,
      ).does;
      if (goes !== 'ask') {
        void filingSeveral
          .dropOnto(chosen, panelId, { at, scope: carrying.scope, ...(goes === 'move' ? {} : { alsoShow: true }) })
          .finally(leave);
        return;
      }
      setFailure(null);
      setAskingSeveral({ items: chosen, at, scope: carrying.scope, across });
      return;
    }
    void filingSeveral.dropOnto(chosen, panelId, { at, scope: carrying.scope }).finally(leave);
  };

  /**
   * What a board's column takes a drop with, as a list takes one (`whatLettingGoDoes`): an Item that is on another Panel asks
   * the move-or-add question, with *Add* greyed where it follows another stage list ("One flow per Item", issue 1994);
   * Shift moves it and Ctrl (Option on a Mac) adds it, asking nothing; and either answer takes the column's stage
   * (`andThen`) under the one Undo. An Item on no Panel is filed without a question.
   */
  const dropOntoBoard: ArrangedDrops['dropOnto'] = (chosen, target, landing) => {
    if (!target || !landing) return filingSeveral.dropOnto(chosen, target, landing);
    const { keys, ...filing } = landing;
    if (landing.alsoShow) return filingSeveral.dropOnto(chosen, target, filing);
    const arriving = chosen.some((item) => !filedOrderOnPanel(data?.filings ?? [], target).includes(item.id) && filed.some((one) => one.itemId === item.id));
    const goes = whatLettingGoDoes(
      { panelId: null, arriving },
      { kind: 'panel', panelId: target, addRefused: addGreyedFor(data, chosen, target) !== null },
      keys ?? { move: false, add: false },
    ).does;
    // A refused add is sent as an add, which says why and sends nothing.
    if (goes !== 'ask') return filingSeveral.dropOnto(chosen, target, goes === 'add' || goes === 'refused' ? { ...filing, alsoShow: true } : filing);
    setFailure(null);
    setAskingSeveral({
      items: [...chosen],
      at: landing.at,
      scope: landing.scope ?? scope,
      across: false,
      board: {
        ...(landing.andThen ? { andThen: landing.andThen } : {}),
        ...(landing.also ? { also: landing.also } : {}),
        ...(landing.outOf ? { outOf: landing.outOf } : {}),
        ...(landing.landed ? { landed: landing.landed } : {}),
      },
    });
    return Promise.resolve(false);
  };

  /** The Panels moving a card let go on `target` takes it off: those of the Dashboard it was picked on, and those of another stage list. */
  const panelsLeftBy = (item: Item, target: string, pickedOn: string | null): string[] => {
    const how = howToFileSelected(data?.filings ?? [], data?.panels ?? [], pickedOn, target, item.id, otherListPanelIds(data, item.id, target));
    return how.how === 'move' ? (how.fromPanelIds ?? []) : [];
  };

  /** The end of a selection that crossed to this Dashboard, once its question is answered or dismissed. */
  const leaveAfterAsking = (asked: { scope: string; across: boolean }) => {
    if (asked.across) endSelection(asked.scope);
  };

  /** What of a question's rows is still picked and open when it is answered, not when it was asked. */
  const stillPickedOf = (asked: { items: Item[]; scope: string; board?: object }) => {
    // A card let go on a column was carried by hand, not picked: it is asked about as it was dropped.
    const stillPicked = asked.board ? null : pickedNow(asked.scope);
    const open = new Set((data?.items ?? []).filter(stillOpen).map((item) => item.id));
    return asked.items.filter((item) => (!stillPicked || stillPicked.has(item.id)) && open.has(item.id));
  };

  /** A child let go among this list's rows, out of the parent it was picked up in (issue 1859): `droppedOutOf`. */
  const dragOut = (child: Item, parentId: string, keys: DropKeys, gap: number) =>
    void fetchedChunk(() => import('../draggingOut'))
      .then((loaded) =>
        loaded.droppedOutOf({ panelId, workspaceId, send, offerToUndo, rows: items, held: data, add, move, ask: setAsking, failed: setFailure }, child, parentId, keys, gap),
      )
      .catch((error: unknown) => {
        const why = refusalFrom({ error });
        if (why !== null) setFailure({ itemId: child.id, why });
      });

  /**
   * A row let go over this list.
   *
   * The order sent is the panel's whole arrangement with the item put in the
   * gap it was dropped in - and `placeAfterMoving` is what makes a row dragged
   * *downwards* land where it was let go rather than one short, because taking
   * it out of its old place shifts every gap below that place up by one.
   */
  const drop = (event: React.DragEvent) => {
    const itemId = event.dataTransfer.getData(ITEM_BEING_DRAGGED);
    setLandingAt(null);
    setLandingIn(null);
    if (!itemId) return;
    const carrying = selectionCarried();
    const keys = keysOf(event);
    // Where the row dragged is picked, which it is again where it lands (`pickWhereItLands`).
    const landed = { wasIn: scopeHolding(itemId) };
    if (carrying?.ids.includes(itemId)) {
      dropSelection(carrying, event.clientX, event.clientY, keys);
      return;
    }

    // Counted among the rows on the screen, which is where the pointer was, and
    // compared against the row's place among those same rows. The mapping into
    // the order the panel *holds* happens inside `move`.
    const drawn = items.map((item) => item.id);
    const wasAt = drawn.indexOf(itemId);
    // A child dragged out of its parent onto this list's own rows leaves that parent (issue 1859).
    const outOf = heldBy ? null : parentLiftedFrom(itemId);
    if (outOf !== null) {
      const child = data?.items.find((one) => one.id === itemId);
      if (child) dragOut(child, outOf, keys, unplaced ? 0 : placeAfterMoving(gapUnder(event.clientX, event.clientY), wasAt === -1 ? null : wasAt));
      return;
    }
    // A sorted Panel has no place to aim at: a row already on it stays where
    // the sort puts it, and one arriving goes to the top of the order you set,
    // where a menu filing puts it too.
    // The Panel it was picked up from, when that is another one than this: a
    // row dropped on a Panel it is already on, from a different Panel, is not a
    // reorder but a move or an add, so it is asked (issue 923).
    const cameFrom = panelLiftedFrom(itemId);
    const fromAnotherPanel = panelId !== null && cameFrom !== null && cameFrom !== panelId;
    if (headingsDraggable && wasAt !== -1 && !fromAnotherPanel) {
      setLandingIn(null);
      dropAmongHeadings(items[wasAt]!, event.clientY);
      return;
    }
    // Grouped by date, a row of its own is let go within its day or goes back with nothing sent (issue 2444).
    if (byDay !== null && wasAt !== -1 && !fromAnotherPanel) {
      setLandingDay(null);
      if (dayReorder) dropWithinDay(items[wasAt]!, event);
      return;
    }
    if (sorted && wasAt !== -1 && !fromAnotherPanel) return;
    const gap = unplaced ? 0 : placeAfterMoving(gapUnder(event.clientX, event.clientY), wasAt === -1 ? null : wasAt);

    // Dropped exactly where it started changes nothing, and sending it would
    // put a change in the undo bar that undoes to the same place.
    if (panelId && wasAt !== -1 && !fromAnotherPanel && gap === wasAt) return;
    // The same, in the Inbox: a row dragged about inside it is already filed
    // nowhere, so moving it to the Inbox is a change that changes nothing -
    // and it would still offer to be undone, which is worse than doing nothing
    // at all.
    if (!panelId && !filed.some((filing) => filing.itemId === itemId)) return;


    const moving = items.find((item) => item.id === itemId) ?? data?.items.find((i) => i.id === itemId);
    if (!moving) return;

    // **Asked only when both answers are possible.** A row already on this
    // panel is being reordered; a row that is on no panel at all came from the
    // Inbox, and there is no answer that leaves it there - the Inbox is what is
    // filed nowhere. What is left is a row arriving from another panel, where
    // moving it and adding it are two different things somebody has to mean.
    // `filed` rather than every filing: a row the Inbox is drawing came from
    // the Inbox, whatever a filing onto a Filter says about it, and there is no
    // answer to "move or add" that would leave it there.
    const onAPanelAlready = filed.some((filing) => filing.itemId === itemId);
    if (panelId && (wasAt === -1 || fromAnotherPanel) && onAPanelAlready) {
      // Shift moves and Ctrl (Option on a Mac) also adds, without asking (issue 1830): what the label at the pointer said (`whatLettingGoDoes`).
      const goes = whatLettingGoDoes({ panelId: cameFrom, arriving: true }, { kind: 'panel', panelId, addRefused: addGreyedFor(data, [moving], panelId) !== null }, keys).does;
      if (goes === 'move') return move(moving, panelId, gap, undefined, cameFrom ?? undefined, undefined, landed);
      // A refused add says why and sends nothing (`add`).
      if (goes === 'add' || goes === 'refused') return add(moving, panelId, gap, landed);
      setFailure(null);
      setAsking({ item: moving, at: gap, from: cameFrom, ...landed });
      return;
    }
    // Already on this panel: somewhere else in it, which is a reorder and must
    // leave the panels it is also on alone.
    if (panelId && wasAt !== -1) {
      reorder(moving, panelId, gap);
      return;
    }
    move(moving, panelId, gap, undefined, undefined, undefined, landed);
  };

  /** Why the last filing of `item` did not happen, for a question open about that Item and no other. */
  const refusalFor = (item: Item | null) => (item && failure?.itemId === item.id ? failure.why : null);
  /** Why the last filing this list made did not happen, said above the rows unless a question about that Item says it. */
  const refusal = failure && failure.itemId !== (moving ?? adding ?? asking?.item)?.id ? failure.why : null;

  /** The digest's stories by Item, which only the digest's own Panel draws a row for (issue 2447). */
  const storiesHere = useMemo(() => (panelId !== null && data?.digestPanelId === panelId ? storiesByItem(data.stories) : null), [panelId, data?.digestPanelId, data?.stories]);
  /** What a story's row says under its title: its newsletters, then its category where the Panel is grouped by date, else the day it came in. */
  const storyOfRow = (item: Item, headed: boolean) => {
    const story = storiesHere?.get(item.id);
    if (!story) return undefined;
    const names = newsletterNames(story);
    const under = dateHeaded && !headed && !endingHeaded ? (item.category ?? '') : dayNameOf(item.createdAt);
    return { story, line: [names, under].filter((part) => part !== '').join(' · ') };
  };

  /** One row of the list. */
  const rowFor = (
    item: Item,
    group?: readonly Item[],
    landing?: 'before' | 'after',
    /** Drawn under a heading of its category, which then says it, so the row does not. */
    headed = false,
  ) => {
    const row = (
    <>
    <ItemRow
      item={item}
      card={arranged !== undefined}
      {...(landing ? { landing } : {})}
      inProposalGroup={group !== undefined}
      underCategoryHeading={headed}
      underEndingHeading={endingHeaded}
      story={storyOfRow(item, headed)}
      {...(group ? { onFileGroup: () => acceptEach(group) } : {})}
      sourceNames={data?.sourceNames}
      messageLinks={data?.messageLinks}
      phoneLinks={data?.phoneLinks}
      recurring={rowRuleOf(item)}
      workspaceId={workspaceId}
      // A child row under an Inbox parent is not in the Inbox (issue 1825).
      inInbox={panelId === null && !heldBy}
      {...(rowPanel ? { liftedFrom: rowPanel } : {})}
      {...(heldBy ? { liftedFromParent: heldBy.id } : {})}
      receiving={nesting.into === item.id}
      // A finished Item, which only a board's Done draws, is picked by nothing: the bar acts on open ones.
      selecting={
        stillOpen(item)
          ? {
              picked: selection.picked.has(item.id),
              revealed: selection.picked.size >= several,
              held: selection.picked.size > 0,
              onPickAlone: () => pickAlone(scope, item.id),
              scope,
              onPick: (withShift) => pick(item, withShift),
              onEndSelection: stopSelecting,
            }
          : undefined
      }
      // Not on a Filter panel's row: its place is a consequence of the Item, so
      // there is no Panel to move it from (it keeps Also show on…). A child's
      // row moves it as an Inbox row does, off every Panel.
      {...(gathered && !heldBy
        ? {}
        : panelId === null && !heldBy
          ? {
              // An Inbox row has one way to file: *File…*, which holds On a Panel, Child of an Item and Merge into an
              // Item for it, and which M, the chip and the swipe open as well (issue 2039).
              asksToFile: true,
              onMoveTo: (from: HTMLElement | null) => {
                openedFrom.current = from;
                setFailure(null);
                setFiling(item);
              },
            }
          : {
              onMoveTo: (from: HTMLElement | null) => {
                openedFrom.current = from;
                setFailure(null);
                setMoving(item);
              },
            })}
      onOpen={() => openItem(item.id)}
      openRun={runsByItem.get(item.id)}
      conversation={conversationOf(data?.conversations, item.id)}
      mailboxes={data?.mailboxes}
      onSendToClaude={(from: HTMLElement | null) => {
        openedFrom.current = from;
        setSendingToClaude(item);
      }}
      // The one you are looking at, which is the same move the
      // picker makes with this workspace's Inbox chosen - the row
      // decides whether to offer it at all.
      onMoveHere={() => move(item, null, 0, workspaceId)}
      // From the Panels it is filed on, wherever it is drawn (issue 1895).
      // An Item inside another shows its own status and offers no stage, on whichever board it is drawn ("One flow per Item", issue 1993).
      stages={
        heldBy || insideAParent.has(item.id)
          ? NO_STAGES
          : {
              choices: boardStages ?? stageChoicesOf(item.id, filingsByItem.get(item.id) ?? [], data?.panels ?? [], data?.stageLists ?? []),
              named: stageNamed(item.stageId, data?.stageLists),
            }
      }
      // The endings closing it asks about, from the same Panels (issue 1956); none for an Item inside another, which closes plain (issue 2138).
      endings={{
        choices: heldBy || insideAParent.has(item.id) ? [] : endingChoicesOf(item.id, filingsByItem.get(item.id) ?? [], data?.panels ?? [], data?.stageLists ?? []),
        named: endingNamed(item.endingId, data?.stageLists),
      }}
      statusName={itemStatusLabel(heldBy || insideAParent.has(item.id) ? { ...item, stageId: null } : item, data?.stageLists)}
      mayBeADuplicate={flagged.has(item.id)}
      duplicateOf={flagged.has(item.id) ? duplicateNamesOf(item) : undefined}
      onSettleNotADuplicate={flagged.has(item.id)
        ? settleNotADuplicateFor(item)
        : undefined}
      {...(panelId
        ? {
            onAddTo: (from: HTMLElement | null) => {
              openedFrom.current = from;
              setFailure(null);
              setAdding(item);
            },
            // Nothing to remove from a panel the row was never
            // filed onto: what would take it off a Filter is the
            // Item ceasing to match, or leaving the panel it
            // really is filed on.
            // A card's own menu takes the card off alone instead (`onTakeOffTheWhiteboard`), so the row's entry would be a second one.
            ...(gathered || onTakeOffTheWhiteboard ? {} : { onRemoveFromHere: () => removeFromHere(item, panelId) }),
          }
        : {
            // A proposal is only ever drawn in the Inbox: it is what a
            // filed Item's routing already answered, and there is
            // nothing left here for one to be a proposal *for*.
            routingProposal: routingProposalFor(item),
            onAcceptRouting: acceptRoutingFor(item),
            onAcceptSelection: acceptSelection,
          })}
      // *Split…* from a row's menu: the Item as blocks to take apart (issue 1828).
      onSplit={(from: HTMLElement | null) => splitting.split(item.id, from)}
      splitUnavailable={splitUnavailableFor(data, item)}
      {...(addAChildTo ? { onAddChild: () => addAChildTo(item) } : {})}
      onTakeOffTheWhiteboard={onTakeOffTheWhiteboard}
    />
    {holdsItems(item) && (
      <Suspense fallback={null}>
      <HeldRows
        workspaceId={workspaceId}
        parent={item}
        panelId={panelId}
        openDashboardId={openDashboardId}
        hidden={hidden}
        sorted={sorted}
        inside={heldBy}
      />
      </Suspense>
    )}
    </>
    );
    return row;
  };

  /**
   * The Panels proposed for two or more of the rows, in the order of the
   * Dashboards and then of their Panels (the order the picker lists them in),
   * whatever their counts, and every other row after them in the list's own
   * order. A view over what is already read: a proposal that reads as none
   * (`routingProposalFor`) joins no group.
   */
  const proposalGroups = groupByProposal && panelId === null ? groupedByProposal() : null;
  const drawnItems = proposalGroups
    ? [...proposalGroups.groups.flatMap((group) => group.items), ...proposalGroups.rest]
    : items;
  const orientation = useOrientation(
    groupByProposal && panelId === null,
    // The rows and where the headers fall among them: a header arriving above
    // the keyboard's row moves it without reordering anything.
    proposalGroups
      ? [
          ...proposalGroups.groups.map((group) => [group.key, ...group.items.map((item) => item.id)].join()),
          proposalGroups.rest.map((item) => item.id).join(),
        ].join('|')
      : drawnItems.map((item) => item.id).join(),
    picked.map((item) => item.id),
  );
  // Measured on whichever element holds the rows, which is another element in
  // each shape the list is drawn in (and whether it is in columns), so it is
  // measured again as the shape changes, and as the Panel is resized.
  const shape = `${columns === null}|${items.length === 0 ? 'empty' : proposalGroups ? 'proposals' : byCategory || byDay ? 'headings' : groups && groups.length > 0 ? 'groups' : 'plain'}`;
  useLayoutEffect(() => {
    const list = rows.current;
    if (columns === null || !list) {
      setMeasuredWidth(null);
      return;
    }
    const measure = () => setMeasuredWidth(list.clientWidth > 0 ? list.clientWidth : null);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watching = new ResizeObserver(measure);
    watching.observe(list);
    return () => watching.disconnect();
  }, [columns, shape]);
  /**
   * The rows of `list` as one list, or as the stacks the Panel's width holds,
   * each its own column that grows with its own rows alone (issue 1892).
   */
  const drawnInColumns = (list: readonly Item[], draw: (item: Item, at: number) => React.ReactNode) =>
    columnCount > 1 ? (
      <div style={STACKS_STYLE} data-column-stacks="">
        {dealt(list, columnCount).map((stack, column) =>
          stack.length === 0 ? (
            <div key={column} aria-hidden style={STACK_STYLE} />
          ) : (
            <ul key={column} role="list" style={STACK_STYLE} data-column-stack="">
              {stack.map(({ row: item, at }) => (
                <Fragment key={item.id}>{draw(item, at)}</Fragment>
              ))}
            </ul>
          ),
        )}
      </div>
    ) : (
      <ul role="list">
        {list.map((item, at) => (
          <Fragment key={item.id}>{draw(item, at)}</Fragment>
        ))}
      </ul>
    );
  function groupedByProposal() {
    const held = new Map<string, { top: NonNullable<ReturnType<typeof routingProposalFor>>; rows: Item[] }>();
    for (const item of items) {
      const top = routingProposalFor(item);
      if (!top) continue;
      const group = held.get(top.key);
      if (group) group.rows.push(item);
      else held.set(top.key, { top, rows: [item] });
    }
    const dashboards = data?.dashboards ?? [];
    const panels = data?.panels ?? [];
    // Panels first, in the order of their Dashboards and then of their Panels (the order the picker lists them in);
    // then the Items, in the order of the first row that names each.
    const place = (id: string) => {
      const panel = panels.find((p) => p.id === id)!;
      return [dashboards.findIndex((d) => d.id === panel.dashboardId), panels.indexOf(panel)] as const;
    };
    const wide = [...held.values()].filter(({ rows }) => rows.length >= 2);
    const groups = [
      ...wide
        .filter(({ top }) => top.kind === 'panel')
        .sort((a, b) => {
          const [x, y] = [place(suggestedTargetId(a.top.suggestion)), place(suggestedTargetId(b.top.suggestion))];
          return x[0] - y[0] || x[1] - y[1];
        }),
      ...wide.filter(({ top }) => top.kind !== 'panel'),
    ].map(({ top, rows }) => ({
      key: top.key,
      kind: top.kind,
      dashboardName: top.dashboardName,
      name: top.target,
      items: rows,
    }));
    const grouped = new Set(groups.flatMap((group) => group.items.map((item) => item.id)));
    return groups.length === 0 ? null : { groups, rest: items.filter((item) => !grouped.has(item.id)) };
  }

  return (
    <>
      {/* A refusal from a gesture that opened nothing: a drop, or a step move.
          The picker says its own, so this is only for the changes made without
          one - which used to fail in silence. */}
      {/* Where a drop of a selection was refused part way: the bar that would
          say so is the Dashboard's, or another list's. */}
      {filingSeveral.refusal && (onDashboard || picked.length === 0) && (
        <p role="alert" className="px-4 py-2 text-sm text-over-ink">
          {filingSeveral.refusal}
        </p>
      )}
      {refusal && (
        <p role="alert" className="px-4 py-2 text-sm text-over-ink">
          {refusal}
        </p>
      )}
      {nesting.outcome}

      {arranged ? (
        arranged((item, headed) => rowFor(item, undefined, undefined, headed === true), {
          dropOnto: dropOntoBoard,
          nesting,
          list: holdRows,
          scope,
        })
      ) : (
      <div
        // Tall enough to be dropped on. Without this the box is only as tall as
        // what is in it, so an empty panel's drop target was the one line of
        // text saying it is empty - and letting go anywhere in the space below
        // did nothing, which is most of the panel.
        ref={orientation}
        // Where the focus goes once the bar's Dismiss has run and the bar has left (`useEditingSeveral`); a Panel on a Dashboard has the board's.
        {...(onDashboard ? {} : { tabIndex: -1, 'data-selection-home': scope })}
        className={`${fillsTheRestOfItsColumn ? 'flex-1' : 'min-h-full'} relative outline-none ${panelId ? 'pb-2' : ''} ${filingHere ? 'ring-2 ring-inset ring-accent bg-accent/5' : ''}`}
        {...(filingHere ? { 'data-filing-here': '' } : {})}
        onDragOver={(event) => {
          // Only a row of ours. A panel dragged by its header crosses lists on
          // its way to another panel, and a list that offered it a place would
          // file a panel into itself.
          if (!event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) return;
          // The middle half of a row is a place to go inside it, with no line (issue 1857).
          if (nesting.over(event)) {
            setLandingAt(null);
            setFilingHere(false);
            // Letting go there asks Child of or Merge into whatever key is held, so no key label is said (`whatLettingGoDoes`).
            sayWhatLettingGoDoes(lettingGoHere(event, 'row')?.label ?? null, event);
            return;
          }
          // A parent's children take a drop between them and answer for themselves: the Panel they are
          // unfolded in is not offered it. What may not go in, and a child among its own siblings under a
          // sorted Panel, is said no to by leaving the default alone (issue 1858).
          if (heldBy) {
            event.stopPropagation();
            if (nesting.refuses() || alreadyHeldWhileSorted()) {
              setLandingAt(null);
              setFilingHere(false);
              return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setFilingHere(true);
            // None on a sorted Panel, where a row arriving is put where the sort puts it.
            setLandingAt(unplaced ? null : landingUnder(event.clientX, event.clientY).gap);
            return;
          }
          // A gathered list takes no drop, so it must not say it would: no
          // `preventDefault` here is what makes the pointer read "no" over it
          // rather than promising a filing the drop would decline. A sorted
          // list says the same to a row it holds, which has nowhere new to go,
          // except over another category's heading than its own, where it takes that category.
          if (gathered || alreadyHeldWhileSorted(event.clientY)) {
            setFilingHere(false);
            setLandingIn(null);
            // Moving off the row's own day takes the line it drew there away.
            setLandingAt(null);
            setLandingDay(null);
            return;
          }
          // What a held key makes letting go here do, said at the pointer; a browser repeats this event while the pointer is still.
          sayWhatLettingGoDoes(lettingGoHere(event, 'list')?.label ?? null, event);
          // The Inbox has no order, so a row of its own let go in it goes nowhere new and is not promised a place.
          setFilingHere(panelId !== null || !carriedFromHere());
          // Both, and both are load-bearing: preventing the default is what
          // makes this a place a drop can happen at all, and stopping the
          // propagation is what keeps the panel underneath from taking the drop
          // as a panel being reordered.
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'move';
          // **No line in the Inbox.** It is by age and has no order, so there
          // is no gap to land in - drawing one would promise a reorder that
          // cannot happen. A drop is still accepted here, because arriving
          // from a panel means being taken off it. None on a sorted Panel
          // either, for the same reason.
          if (dayReorder && rowOfHereInTheAir() !== null) {
            // Only within the row's own day is there a place (`alreadyHeldWhileSorted` has said no to the rest).
            const day = dayKeyOf(rowOfHereInTheAir()!.createdAt) ?? '';
            const group = byDay!.find((one) => one.key === day);
            if (group) {
              const start = byDay!.slice(0, byDay!.indexOf(group)).reduce((count, earlier) => count + earlier.items.length, 0);
              const over = landingInDay(group, event.clientX, event.clientY);
              setLandingDay(day);
              setLandingAt(start + over.gap);
              setLandingAfter(over.after);
            }
            setFilingHere(false);
          } else if (panelId && !unplaced) {
            const over = landingUnder(event.clientX, event.clientY);
            setLandingAt(over.gap);
            setLandingAfter(over.after);
          } else if (headingsDraggable) {
            // Only a row of this Panel's own is aimed at a heading, as drop takes it; one from elsewhere is filed as any is.
            const own = rowOfHereInTheAir();
            setLandingIn(own ? aimUnder(event.clientY) : null);
            if (own) setFilingHere(false);
          }
        }}
        onDragOverCapture={(event) => {
          // A parent's children unfolded in this list answer for themselves, so a line of this list's own is
          // not left drawn behind them.
          const under = (event.target as Element).closest?.('[data-child-rows]');
          if (under && rows.current?.contains(under)) {
            setLandingAt(null);
            setFilingHere(false);
          }
        }}
        // Only when the pointer has left this list rather than moved onto a row
        // inside it, which fires the same event.
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setLandingAt(null);
            setLandingDay(null);
            setLandingIn(null);
            setFilingHere(false);
            nesting.leave();
          }
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) return;
          setFilingHere(false);
          if (nesting.drop(event)) {
            event.preventDefault();
            event.stopPropagation();
            setLandingAt(null);
            return;
          }
          if (heldBy) {
            // The parent's list takes every drop in it, so the Panel it is unfolded in files nothing.
            event.preventDefault();
            event.stopPropagation();
            setLandingAt(null);
            if (nesting.refuses() || alreadyHeldWhileSorted()) return;
            nesting.dropAmong(event, { drawn: items.map((item) => item.id), gap: gapUnder(event.clientX, event.clientY), sorted });
            return;
          }
          if (gathered || alreadyHeldWhileSorted(event.clientY)) return;
          event.preventDefault();
          event.stopPropagation();
          drop(event);
        }}
      >
        {filingHere && (
          <span className="pointer-events-none absolute right-2 top-1 z-20 rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-white shadow">
            {heldBy
              ? `Inside ${itemLabel(heldBy)}`
              : panelId
                ? `File on ${data?.panels.find((one) => one.id === panelId)?.name ?? 'this panel'}`
                : 'Put in the Inbox'}
          </span>
        )}
        {items.length === 0 ? (
          // The line is a row, so an empty list still needs a list to put it
          // in: an `li` inside the `p` is markup the browser rewrites, closing
          // the paragraph before it and drawing the line somewhere else.
          <>
            <p className="px-4 py-4 text-sm text-ink-faint">{emptyMessage}</p>
            {landingAt !== null && (
              <ul>
                <Landing />
              </ul>
            )}
          </>
        ) : proposalGroups ? (
          <ul ref={holdRows}>
            {proposalGroups.groups.map((group) => (
              <li key={group.key}>
                {/* Sticks like a Filter panel's heading. The name is cut and
                    the count never: it is what the header is for. */}
                <h4 className={PROPOSAL_HEADER}>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-baseline text-left hover:text-ink"
                    title="Select this group"
                    onClick={() =>
                      setSelection({ picked: new Set(group.items.map((item) => item.id)), reachingFrom: null })
                    }
                  >
                    <span className="min-w-0 truncate">
                      {group.kind === 'panel' ? (
                        <span className="text-accent-deep">→ {group.dashboardName} ▸ </span>
                      ) : (
                        <span className="text-accent-deep">{VERB[group.kind]} </span>
                      )}
                      <span className="font-semibold text-accent-deep">{group.name}</span>
                    </span>
                    <span className="shrink-0 whitespace-pre tabular-nums">{` · ${group.items.length}`}</span>
                  </button>
                  {/* Every Item of the group filed the way its header says, with one Undo - Enter on a selection of the group. */}
                  <button
                    type="button"
                    className="shrink-0 rounded-full bg-accent-tint px-2 py-0.5 font-medium text-accent-deep hover:bg-accent hover:text-on-accent disabled:opacity-50"
                    title={`File all ${group.items.length} as ${VERB[group.kind]} ${group.name}`}
                    disabled={filingSeveral.filing}
                    onClick={() => acceptEach(group.items)}
                  >
                    File all
                  </button>
                </h4>
                <ul data-proposal-group={group.key}>
                  {group.items.map((item) => (
                    <Fragment key={item.id}>{rowFor(item, group.items)}</Fragment>
                  ))}
                </ul>
              </li>
            ))}
            {proposalGroups.rest.length > 0 && (
              <li>
                {/* The rows after the groups, so the last group's sticky header
                    does not read as theirs once the list scrolls past it. Dressed
                    like a group header but nothing to select or file as one, so
                    the name is plain text. It is no row (`data-item-row`), so the
                    keys and the regroup slide pass over it. */}
                <h4 className={PROPOSAL_HEADER}>
                  <span className="min-w-0 truncate font-semibold text-accent-deep">Other</span>
                  <span className="shrink-0 whitespace-pre tabular-nums">{` · ${proposalGroups.rest.length}`}</span>
                </h4>
                <ul>
                  {proposalGroups.rest.map((item) => (
                    <Fragment key={item.id}>{rowFor(item)}</Fragment>
                  ))}
                </ul>
              </li>
            )}
          </ul>
        ) : byDay ? (
          // One heading per day the Items were created, newest first, each Item under the day it was created (issue 2444). A row says nothing of its own day.
          <ul ref={holdRows}>
            {byDay.map((group, groupAt) => {
              const first = byDay.slice(0, groupAt).reduce((count, earlier) => count + earlier.items.length, 0);
              return (
                <li key={group.key} data-day-group={group.key}>
                  <h4
                    data-day-heading={group.key}
                    className="sticky top-0 z-[1] flex items-baseline gap-1.5 border-b border-shade/8 bg-card px-4 pb-[3px] pt-3 text-[12.5px] text-ink-faint"
                  >
                    <span className="min-w-0 truncate font-semibold text-ink-soft">{group.heading}</span>
                    <span className="shrink-0 tabular-nums">{group.items.length}</span>
                  </h4>
                  {columnCount > 1 ? (
                    // A line takes a place of its own in a column, so the row it lands before or after wears an edge instead.
                    drawnInColumns(group.items, (item, at) => {
                      const here = landingDay === group.key && landingAt !== null ? landingAt - first : null;
                      return rowFor(
                        item,
                        undefined,
                        here === null
                          ? undefined
                          : landingAfter && here === at + 1
                            ? 'after'
                            : here === at && !landingAfter
                              ? 'before'
                              : here === group.items.length && at === group.items.length - 1
                                ? 'after'
                                : undefined,
                      );
                    })
                  ) : (
                    <ul role="list">
                      {group.items.map((item, at) => (
                        <Fragment key={item.id}>
                          {landingDay === group.key && landingAt === first + at && <Landing />}
                          {rowFor(item)}
                        </Fragment>
                      ))}
                      {landingDay === group.key && landingAt === first + group.items.length && <Landing />}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        ) : byCategory ? (
          // One heading per category, in the order the sort gave them, *No category* last and grey. The heading sits inside
          // its group so it is bounded by it as a Filter's is, and a row is drawn as it is anywhere, less its own label.
          <ul ref={holdRows}>
            {byCategory.map((group) => {
              const key = group.key ?? '';
              /** The heading a row in the air would take the category of, which is where the pointer is. */
              const aimed = landingIn !== null && landingIn.key === group.key;
              return (
                <li key={key} data-category-group={key}>
                  <h4
                    data-category-heading={key}
                    className={`group/heading sticky top-0 z-[1] flex items-baseline gap-1.5 border-b px-4 pb-[3px] pt-3 text-[12.5px] text-ink-faint border-shade/8 ${
                      aimed ? 'bg-accent-tint' : 'bg-card'
                    }`}
                  >
                    <span className="min-w-0 truncate font-semibold text-ink-soft">
                      {group.name ?? 'No category'}
                    </span>
                    <span className="shrink-0 tabular-nums">{group.items.length}</span>
                    {group.key !== null && group.name && addUnder && (
                      // Shown while the heading is hovered, or focused from the keyboard.
                      <button
                        type="button"
                        aria-label={`Add an item under ${group.name}`}
                        title={`Add an item under ${group.name}`}
                        className="ml-auto self-center rounded px-1 text-sm leading-none text-ink-soft opacity-0 hover:bg-shade/10 hover:text-ink focus-visible:opacity-100 group-hover/heading:opacity-100"
                        onClick={() => addUnder(group.name!)}
                      >
                        +
                      </button>
                    )}
                  </h4>
                  {drawnInColumns(group.items, (item) => rowFor(item, undefined, undefined, true))}
                </li>
              );
            })}
          </ul>
        ) : groups && groups.length > 0 ? (
          // Rows that land under no heading still draw, flat, rather than
          // leaving a well empty under a count saying there are some.
          <ul ref={holdRows}>
            {groups.map((group) => (
              <li key={group.key}>
                {/* Sticks to the top of the Panel while its own rows scroll under
                    it, and goes when the next heading arrives: the heading is
                    inside the group it belongs to, so it is bounded by it. */}
                <h4 className="sticky top-0 z-[1] flex items-baseline justify-between gap-2 border-b border-accent-deep/55 bg-card px-4 pb-1 pt-2.5 text-xs font-medium tracking-wide text-ink-faint">
                  {/* The name goes to what it names; the count stays outside. */}
                  <button
                    type="button"
                    className="min-w-0 truncate text-left hover:underline"
                    title={`Go to ${goingTo(group)}`}
                    aria-label={`Go to ${goingTo(group)}`}
                    onClick={() => goToGroup(group)}
                  >
                    <span className="font-semibold uppercase text-accent-deep">{group.name}</span>
                    {group.dashboardName !== null && <span> · {group.dashboardName}</span>}
                  </button>
                  <span className="shrink-0 tabular-nums">{group.items.length}</span>
                </h4>
                {drawnInColumns(group.items, (item) => rowFor(item))}
              </li>
            ))}
          </ul>
        ) : columns === null ? (
          <ul ref={holdRows} role="list">
            {items.map((item, at) => (
              <Fragment key={item.id}>
                {landingAt === at && <Landing />}
                {rowFor(item)}
              </Fragment>
            ))}
            {landingAt === items.length && <Landing />}
          </ul>
        ) : (
          // A line takes a place of its own in a column, so there the row it
          // lands before or after wears an edge instead.
          <div ref={holdRows}>
            {drawnInColumns(items, (item, at) =>
              rowFor(
                item,
                undefined,
                landingAfter && landingAt === at + 1
                  ? 'after'
                  : landingAt === at && !landingAfter
                    ? 'before'
                    : landingAt === items.length && at === items.length - 1
                      ? 'after'
                      : undefined,
              ),
            )}
          </div>
        )}
      </div>
      )}

      {/* A Dashboard's selection has one bar, drawn by its board
          (`DashboardSelection`), so a Panel draws none. */}
      {!onDashboard && !heldBy && showsABar(picked.length, [filingSeveral.refusal, editing.refusal], several, editing.saving !== null) && (
        <SelectionBar
          count={picked.length}
          filing={filingSeveral.filing}
          refusal={[filingSeveral.refusal, editing.refusal].filter(Boolean).join(' ') || null}
          saving={editing.saving}
          editMenu={editing.menu}
          dateField={editing.dateField}
          onMoveTo={filingSeveral.ask}
          onDismiss={editing.askToDismiss}
          onClear={stopSelecting}
        />
      )}
      {splitting.dialog}

      {filingSeveral.pickers}

      {!onDashboard && editing.dismissQuestion}

      {askingSeveral && panelId && (
        <WhateverTheQuestionDoes onFailure={() => setAskingSeveral(null)}>
          <Suspense fallback={null}>
            <MoveOrAddQuestion
              open
              // A card let go on a column is one Item asked as one, and the column's stage replaces the stage it leaves.
              {...(askingSeveral.board && askingSeveral.items.length === 1 ? {} : { several: askingSeveral.items.length })}
              addBlocked={addGreyedFor(data, stillPickedOf(askingSeveral), panelId)}
              // A selection that crossed leaves the Panels of the Dashboard it was
              // picked on, which is not the one on screen.
              leaves={
                askingSeveral.across
                  ? data?.dashboards.find((d) => d.id === dashboardOfScope(askingSeveral.scope))?.name
                  : askingSeveral.board && askingSeveral.items.length === 1
                    ? panelsLeftBy(askingSeveral.items[0]!, panelId, dashboardOfScope(askingSeveral.scope) ?? openDashboardId).map(nameOf).join(', ') || undefined
                    : undefined
              }
              itemTitle={askingSeveral.items.length === 1 ? itemLabel(askingSeveral.items[0]!) : ''}
              panelName={nameOf(panelId)}
              loses={
                askingSeveral.board
                  ? null
                  : stageLossLine(selectionLosses(data, stillPickedOf(askingSeveral), panelId, dashboardOfScope(askingSeveral.scope) ?? openDashboardId), { kind: 'leaves' })
              }
              // Closed on the press: the filing says why it stopped in its own
              // line above the rows that are still picked.
              onMove={() => {
                void filingSeveral
                  .dropOnto(stillPickedOf(askingSeveral), panelId, {
                    ...askingSeveral,
                    ...askingSeveral.board,
                    // The line the question showed; the filing asks again if its own differs.
                    confirmed: askingSeveral.board
                      ? null
                      : stageLossLine(selectionLosses(data, stillPickedOf(askingSeveral), panelId, dashboardOfScope(askingSeveral.scope) ?? openDashboardId), { kind: 'leaves' }),
                  })
                  .finally(() => leaveAfterAsking(askingSeveral));
                setAskingSeveral(null);
              }}
              onAdd={() => {
                void filingSeveral
                  // The board's stage change goes with the add as it does with the move: the column let go on is taken either way.
                  .dropOnto(stillPickedOf(askingSeveral), panelId, { ...askingSeveral, ...askingSeveral.board, alsoShow: true })
                  .finally(() => leaveAfterAsking(askingSeveral));
                setAskingSeveral(null);
              }}
              onCancel={() => {
                leaveAfterAsking(askingSeveral);
                setAskingSeveral(null);
              }}
            />
          </Suspense>
        </WhateverTheQuestionDoes>
      )}

      {asking && panelId && (
        <WhateverTheQuestionDoes onFailure={() => setAsking(null)}>
          <Suspense fallback={null}>
            <MoveOrAddQuestion
              open
              itemTitle={itemLabel(asking.item)}
              panelName={nameOf(panelId)}
              loses={stageLossLine(movingLoses(asking.item, panelId, asking.from ?? undefined), { kind: 'leaves' })}
              addBlocked={addGreyedFor(data, [asking.item], panelId)}
              // Closed by the press, like the picker: the filing is drawn at once, and
              // a refusal is said above the rows once it is back.
              onMove={() => moveNow(asking.item, panelId, asking.at, undefined, asking.from ?? undefined, asking.outOf ? [asking.outOf] : [], asking.wasIn !== undefined ? { wasIn: asking.wasIn } : undefined)}
              {...(asking.outOf
                ? (() => {
                    // Read each render, so a parent renamed or gone while it asks is said as it is now.
                    const parent = data?.items.find((one) => one.id === asking.outOf);
                    return parent ? { leaves: itemLabel(parent) } : {};
                  })()
                : asking.from
                  ? { leaves: (leavingWithOtherLists(data, asking.item.id, panelId, [asking.from]) ?? [asking.from]).map(nameOf).join(', ') }
                  : otherListPanelIds(data, asking.item.id, panelId).length > 0
                    ? { leaves: otherListPanelIds(data, asking.item.id, panelId).map(nameOf).join(', ') }
                    : {})}
              onAdd={() => add(asking.item, panelId, asking.at, asking.wasIn !== undefined ? { wasIn: asking.wasIn } : undefined)}
              onCancel={() => {
                // Reset as well as close, for the reason the picker below does: a
                // refusal outlives the dialog it was shown in, and the list says
                // one of its own.
                setFailure(null);
                setAsking(null);
              }}
              refusal={refusalFor(asking.item)}
            />
          </Suspense>
        </WhateverTheQuestionDoes>
      )}

      {filing && (
        <WhateverTheQuestionDoes onFailure={() => setFiling(null)}>
          <Suspense fallback={null}>
            <FilingWindow
              workspaceId={workspaceId}
              item={filing}
              onClose={() => setFiling(null)}
              returnFocusTo={openedFrom.current}
              onPanel={(target, category, how) => fileOnPanel(filing, target, category, how)}
            />
          </Suspense>
        </WhateverTheQuestionDoes>
      )}

      {sendingToClaude && (
        <Suspense fallback={null}>
          <SendToClaudeWindow
            item={sendingToClaude}
            workspaceId={workspaceId}
            attachments={(data?.attachments ?? []).filter((one) => one.itemId === sendingToClaude.id)}
            onClose={() => setSendingToClaude(null)}
            returnFocusTo={openedFrom.current}
            sourceNames={data?.sourceNames}
          />
        </Suspense>
      )}

      {adding && (
        <WhateverTheQuestionDoes onFailure={() => setAdding(null)}>
          <Suspense fallback={null}>
            <FilingWindow
              workspaceId={workspaceId}
              item={adding}
              onClose={() => {
                setFailure(null);
                setAdding(null);
              }}
              returnFocusTo={openedFrom.current}
              onPanel={(target) => add(adding, target, 0)}
              asAlso={{
                // Nothing is offered that would change nothing: the Panels it is on already, and those of another stage list.
                alreadyOn: [...whereItIs(adding).map((at) => at.panelId), ...boardsWithACardOf(adding)],
                cannotTake: cannotAddOn(data, adding.id),
                onChildOf: (target: Item) =>
                  void import('../topFiling').then(({ alsoChildOf }) => data && alsoChildOf({ workspaceId, send, offerToUndo, data }, target, [adding])),
              }}
            />
          </Suspense>
        </WhateverTheQuestionDoes>
      )}

      {moving && (
        <WhateverTheQuestionDoes onFailure={() => setMoving(null)}>
          <Suspense fallback={null}>
            <FilingWindow
              workspaceId={workspaceId}
              item={moving}
              // Reset as well as closed: a refusal outlives the window it was asked in, and the list says one of its own.
              onClose={() => {
                setFailure(null);
                setMoving(null);
              }}
              returnFocusTo={openedFrom.current}
              onPanel={(target) => move(moving, target, 0, undefined, rowPanel ?? undefined)}
              asMove={{
                from: rowPanel,
                // A move onto a whiteboard the Item already has a card on changes nothing, so it is not offered.
                cardsOn: boardsWithACardOf(moving),
                // A child whose parent is drawn in the Inbox is out of it by being taken out, which is that place's own entry; one whose parent is itself a child is taken out into the grandparent, so the Inbox is a place of its own.
                inbox: !(heldBy && panelId === null && !takenOutInto),
                onInbox: () => move(moving, null, 0),
                onInside: (target: Item) => putInsideFromHere([moving], target),
                // On a child, its parent's place first: the child becomes a row right under the parent's row there.
                ...(heldBy && onTakeOut
                  ? {
                      outOf: {
                        parent: itemLabel(heldBy),
                        place: takenOutInto ? itemLabel(takenOutInto) : (data?.panels.find((one) => one.id === panelId)?.name ?? 'Inbox'),
                        onTakeOut: () => onTakeOut(moving),
                      },
                    }
                  : {}),
              }}
            />
          </Suspense>
        </WhateverTheQuestionDoes>
      )}    </>
  );
}

/**
 * The line showing where a dragged row would land.
 *
 * A row of the same list rather than something laid over it, because a list
 * holds rows - and `aria-hidden` because it says nothing a pointer user
 * cannot already see, and there is no drag for anyone else to see it with.
 */
function Landing() {
  return <li aria-hidden="true" className="h-0.5 list-none bg-accent" />;
}

/**
 * Keeps your place when the Inbox's rows rearrange (`inboxOrientation`, issue
 * 1168). The chunk is fetched in an effect, so after the first paint; a
 * rearrangement before it has arrived just jumps. Returns the ref for the box
 * holding the rows.
 *
 * Rows are read while rendering a change to their order, before it lands in the
 * page, and again in the layout effect after it has - the one point where both
 * are in hand, so nothing is stored.
 */
function useOrientation(on: boolean, order: string, picked: readonly string[]) {
  const box = useRef<HTMLDivElement>(null);
  const [chunk, setChunk] = useState<typeof import('../inboxOrientation') | null>(null);
  const orienter = useRef<ReturnType<(typeof import('../inboxOrientation'))['orient']> | null>(null);
  const drawn = useRef(order);

  useEffect(() => {
    if (!on) return;
    let live = true;
    // A chunk that will not load (a deploy replaced it under an open tab) leaves
    // the list jumping, as before it existed.
    import('../inboxOrientation').then(
      (loaded) => live && setChunk(loaded),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [on]);

  useLayoutEffect(() => {
    if (!chunk || !box.current) return;
    const oriented = chunk.orient(box.current);
    orienter.current = oriented;
    return () => {
      oriented.detach();
      orienter.current = null;
    };
  }, [chunk]);

  if (order !== drawn.current) orienter.current?.read();
  useLayoutEffect(() => {
    if (order === drawn.current) return;
    drawn.current = order;
    orienter.current?.settle(picked);
  });
  return box;
}
