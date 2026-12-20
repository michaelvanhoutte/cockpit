import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DONE_COLUMN_MS,
  ancestorIdsOf,
  boardColumns,
  endingOfPick,
  finishedRows,
  filingsThatFile,
  groupedByCategory,
  groupedByDay,
  isFiltering,
  categoryKey,
  itemLabel,
  itemStatus,
  orderAfterColumnDrop,
  panelGathers,
  parentIdsOf,
  pickForColumn,
  pickOf,
  stillOpen,
  uuidv7,
} from '@cockpit/shared';
import type { BoardColumn, Item, Panel, PanelContents, StageGroup, StatusPick, StatusState } from '@cockpit/shared';
import { closedRowEnding, useClosedRows } from '../api/closedItems';
import { snapshotQuery, useLatestSnapshot, useSendCommand, whyNotDone } from '../api/queries';
import { useDrawnSelect, useSnapshot } from '../api/useSnapshot';
import { withFinishedItems } from '../finishedItems';
import { readBoardTab, writeBoardTab } from '../boardTab';
import { deviceTimeZone } from '../deviceTimeZone';
import { filedOrderOnPanel, orderWithItemAt } from '../filing';
import { categoryOfDrop, headingUnder, type Aim } from '../categoryDrop';
import { sendHeadingDrop } from '../categoryDropCommands';
import { fieldWrites } from '../itemFieldCommands';
import { startWentStale, takesStatus } from '../takesStatus';
import { CHANGED_ELSEWHERE } from '../bulkEdit';
import { ROOM_FOR_THE_INBOX_PX } from '../roomForTheInbox';
import { browserStore } from '../lastVisited';
import { useMeasuredWidth, useScreenWidth } from '../panels/useScreenWidth';
import { useCoarsePointer } from '../selection';
import { ITEM_BEING_DRAGGED, placeAmongDay } from '../dropAt';
import { countedItems, type AndThen } from '../filingSeveral';
import { itemInTheAir, landItem, panelLiftedFrom, parentLiftedFrom, selectionCarried, selectionCarriedAcross } from '../itemInTheAir';
import { endSelection, pickedNow, scopeHolding } from '../selection';
import { keysOf, whatLettingGoDoes } from '../dragKeys';
import { sayWhatLettingGoDoes } from '../dragKeyLabel';
import { addGreyedFor } from '../stageLoss';
import { ItemList, type ArrangedDrops } from './ItemList';
import { useUndo } from '../undo';
import { useOpenCaptureOn } from '../captureOpener';

/**
 * A Panel drawn as a board ("Board view: a Panel can only be a list", issue
 * 1896), laid out as the design canvas's *Wide · a board Panel on a row of its
 * own*: a column per step, a card per Item, grouped on the device from what the
 * Workspace's read holds (`boardColumns`).
 *
 * **Fetched only for a Panel that has been switched to a board**, so a list's
 * first paint never carries it; the list stands in while it loads.
 *
 * **A card is the list's row** ("Board view: a card hides the row's flag, next
 * action, source and age", issue 1928): `ItemList` draws each Item's own
 * `ItemRow` in the board's frame (`arranged`), so its menu, picking, swipe and
 * keys are the row's, and the board adds the columns and its own drag.
 *
 * **A card is dragged as a row is, and the columns are where it can also land**
 * ("Board view: a card only drags between its own board's columns", issue
 * 1930): onto another Panel or a Dashboard's tab it is moved, onto another card
 * or row it goes inside that Item, and a picked card carries the selection. Onto
 * a column of its own board it sends the change that column means -
 * `set_started` with or without a stage, `set_started` off, or `set_done` - the
 * commands every other Status choice sends (`fieldWrites`), drawn at once. Onto
 * a column of another board, or from a list's row, it is moved here by the
 * list's own filing and then takes the column's change, each queued behind its
 * move, with one Undo for both. A card dropped among its own column's cards
 * reorders the Panel, as a row dragged in a list does, and only where the Panel
 * is in manual order.
 *
 * **A board with no room for its columns is drawn one column at a time**
 * ("Board view: a board in a narrow Panel or on a phone has no room for its
 * columns", issue 1897), as the canvas's *Narrow B* and *Phone* artboards: the
 * columns as tabs with their counts, the chosen tab's cards under them. That is
 * every board on a screen under 768 px and any whose Panel is under the width
 * its columns need - a column is never drawn under about 160 px. At a desk a
 * card is dragged onto a tab; on a phone or any touch screen, which has no drag, it is moved with
 * *Status* in the row's menu. The tab chosen is remembered for the
 * Panel on this device (`boardTab.ts`).
 */

/**
 * The least a column is drawn at, in pixels: the canvas's wide artboard draws
 * its seven columns 150 to 180 wide across 1280, so it is under the issue's
 * "about 200" so that the board is drawn on a Panel of that width, not only on
 * a screen wide enough for seven columns at 200.
 */
export const BOARD_COLUMN_MIN_WIDTH = 160;
/** The Closed column's width: its rows hold a card each, and are narrower than a step would be drawn if it took its share. */
const CLOSED_COLUMN_WIDTH = 224;
const BOARD_GAP = 12;
const BOARD_PADDING = 12;

/** The Items a drag in the air carries: the selection it is the grabbed one of, or the one. */
function carriedNow(): string[] {
  const one = itemInTheAir();
  const selection = selectionCarried();
  return one === null ? [] : selection?.ids.includes(one) ? [...selection.ids] : [one];
}

/** That a drag is of rows, which is what a card is. */
const isRows = (event: React.DragEvent<HTMLElement>) => event.dataTransfer.types.includes(ITEM_BEING_DRAGGED);

const COLUMN_HEAD =
  'flex items-baseline gap-1.5 border-b-2 border-accent/25 px-1 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-accent-deep';

export default function StageBoard({
  panel,
  workspaceId,
  rows,
  sorted,
  categoryHeaded = false,
  dateHeaded = false,
  gathered,
  contents,
  hidden = false,
}: {
  /** That the Panel is collapsed, on a phone: its cards are mounted and not on screen (`ItemList`). */
  hidden?: boolean;
  panel: Panel;
  workspaceId: string;
  /** What the Panel shows that is open, in its order. */
  rows: readonly Item[];
  /** That the Panel goes by a sort, so a card is not dragged to a new place among its column's, and a card let go under another heading takes that heading's category. */
  sorted: boolean;
  /** That categories are shown (issue 2017): each column draws a heading per category it holds, and a card says nothing of its own. A card let go under another heading takes its category (issue 2018). */
  categoryHeaded?: boolean;
  /**
   * That the Panel is grouped by date (issue 2444): each column draws a heading per day its cards were created, newest first, as it draws
   * categories. `rows` are already in that order. No card is let go to a new place within its column, since where it lands is its day's.
   */
  dateHeaded?: boolean;
  /** That the Panel gathers what is filed elsewhere (a Filter), where nothing is reordered. */
  gathered: boolean;
  /**
   * What the Panel's contents are worked out from, which Done is read from
   * (`finishedRows`) here rather than by the Dashboard, so that the Dashboard's
   * own code never carries what only a board needs.
   */
  contents: PanelContents;
}) {
  const { data } = useSnapshot(workspaceId);
  const [measure, width] = useMeasuredWidth();
  const send = useSendCommand();
  const latest = useLatestSnapshot();
  const offerToUndo = useUndo();
  /** `out` is the line a child's drop is labelled with, where what is held is taken out of its parent ("One flow per Item", issue 1995). */
  const [over, setOver] = useState<{ key: string; at: number | null; aim?: Aim | null; out?: string; day?: string } | null>(null);
  /** What the list hands its board to take a drop with (`arranged`), read by the drops below. */
  const drops = useRef<ArrangedDrops | null>(null);
  // The drag ends with no drop, or with one the source row is not there to hear of: no column stays outlined.
  useEffect(() => {
    const clear = () => setOver(null);
    document.addEventListener('dragend', clear);
    return () => document.removeEventListener('dragend', clear);
  }, []);
  const now = Date.now();
  /** The Panel's list, which says whether the board has a Closed column: it has endings. */
  const list = panel.stageListId && !panelGathers(panel) ? data?.stageLists?.find((one) => one.id === panel.stageListId) : undefined;
  const hasEndings = (list?.endings ?? []).some((ending) => !ending.deleted);
  /** Only the last day's closings, and the board says so: a Filter's, whose Items conditions pick on the device, and one a Dashboard filter narrows. */
  const today = gathered || isFiltering(contents.filter);
  /** What was finished in the last day that the Panel would show, narrowed as `rows` is. A Closed column holds every closing the tab has. */
  const finished = finishedRows(panel, contents, now, hasEndings && !today ? Infinity : DONE_COLUMN_MS);

  /** The rows of the Closed column opened, which is what shows their closings; and those asked for, whose pages are read. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [asked, setAsked] = useState<ReadonlySet<string | null>>(() => new Set());
  const { rows: pages, readMore, tryAgain } = useClosedRows(workspaceId, panel.id, [...asked]);
  const workspace = useQuery(snapshotQuery(workspaceId));
  const drawn = useDrawnSelect();
  const readByRows = useMemo(() => {
    const reads = [...pages.values()].flatMap((row) => (row.read ? [row.read] : []));
    if (reads.length === 0) return undefined;
    return {
      items: reads.flatMap((read) => read.items),
      filings: reads.flatMap((read) => read.filings),
      attachments: reads.flatMap((read) => read.attachments),
      additions: reads.flatMap((read) => read.additions ?? []),
      children: reads.flatMap((read) => read.children ?? []),
    };
  }, [pages]);
  /** The Workspace with the pages of the rows opened merged in, the later change winning, and this tab's unanswered changes drawn over both. */
  const withPages = useMemo(
    () => (workspace.data && readByRows ? drawn(withFinishedItems(workspace.data, readByRows)) : data),
    [workspace.data, readByRows, drawn, data],
  );
  /** What the Closed column draws its rows from: what the Workspace's read holds, and the pages, each Item once as the merge has it. */
  const closed = (() => {
    if (!hasEndings) return undefined;
    const held = new Set(finished.map((item) => item.id));
    const byId = new Map((withPages?.items ?? []).map((item) => [item.id, item]));
    // Pages hold closings of any age, which a last-day column does not list.
    const fromPages = today ? [] : (readByRows?.items ?? []).map((item) => item.id);
    const items = [...new Set([...held, ...fromPages])].flatMap((id) => {
      const item = byId.get(id) ?? finished.find((one) => one.id === id);
      return item && item.completedAt !== null ? [item] : [];
    });
    return { items, held, stored: (data?.closedCounts ?? []).filter((count) => count.panelId === panel.id), today };
  })();

  const columns = boardColumns({
    panel,
    panels: data?.panels ?? [],
    stageLists: data?.stageLists,
    rows,
    finished,
    items: withPages?.items ?? data?.items ?? [],
    children: withPages?.children ?? data?.children ?? [],
    now,
    closed,
  });
  /** Every place a card can be: the columns, and the Closed column's rows in place of the column itself. */
  const places = columns.flatMap((one) => one.rows ?? [one]);
  // An open row that holds fewer cards than it counts reads its pages, whenever that became so: its Items can cross the last day while it is open.
  const shortRows = places
    .filter((one) => one.kind === 'ending' || one.kind === 'done')
    .filter((one) => opened.has(one.key) && one.count > one.cards.length)
    .map((one) => one.endingId ?? null);
  const shortKey = shortRows.map((one) => one ?? 'none').join('|');
  useEffect(() => {
    if (shortRows.some((endingId) => !asked.has(endingId))) setAsked((now) => new Set([...now, ...shortRows]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shortKey]);
  /** Whether a column holds finished Items, which a card is not picked in nor reordered within. */
  const isClosedKind = (kind: BoardColumn['kind']) => kind === 'done' || kind === 'ending' || kind === 'closed';

  /** Opens or closes a row of the Closed column, reading its pages the first time where the tab holds fewer Items than the row counts. */
  const toggleRow = (row: BoardColumn, endingId: string | null) => {
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(row.key)) next.add(row.key);
      return next;
    });
    if (row.count > row.cards.length) setAsked((now) => (now.has(endingId) ? now : new Set(now).add(endingId)));
  };

  /** What Status in every card's menu offers, at a desk and on a phone: the board's own columns, which are the tabs (Unsupported is a place a card is, never one to choose). */
  const columnStages: StageGroup[] = columns.some((one) => one.kind === 'stage')
    ? [{ panel: null, stages: columns.filter((one) => one.kind === 'stage').map((one) => ({ id: one.stageId!, name: one.name })) }]
    : [];
  /** The cards a click can pick, in the order the board shows them: every column's but Done, whose Items are finished. */
  const pickable = places.filter((one) => !isClosedKind(one.kind)).flatMap((one) => one.cards.map((card) => card.item));
  const needs =
    columns.reduce((sum, one) => sum + (one.kind === 'closed' ? CLOSED_COLUMN_WIDTH : BOARD_COLUMN_MIN_WIDTH), 0) +
    (columns.length - 1) * BOARD_GAP +
    2 * BOARD_PADDING;
  const onAPhone = useScreenWidth() < ROOM_FOR_THE_INBOX_PX;
  /** One column at a time: on a phone whatever the Panel's width, and at a desk where the columns do not fit. */
  const oneAtATime = onAPhone || (width !== null && width < needs);
  /** No drag to move a card with: a phone, and a finger on a screen wide enough for a desk (a tablet). */
  const coarse = useCoarsePointer();
  const noDrag = onAPhone || coarse;
  const reorderable = !sorted && !gathered;

  /** The tab chosen for this Panel on this device, which names no column once its stage is deleted, or once Unsupported has emptied. */
  const [chosen, choose] = useState(() => readBoardTab(browserStore(), panel.id));
  const active = columns.find((one) => one.key === chosen) ?? columns[0]!;
  const tabs = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // The chosen tab scrolled into view in a row of tabs that is wider than the Panel, without moving the page.
    const row = tabs.current;
    const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!row || !tab) return;
    if (tab.offsetLeft < row.scrollLeft) row.scrollLeft = tab.offsetLeft - 4;
    else if (tab.offsetLeft + tab.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = tab.offsetLeft + tab.offsetWidth - row.clientWidth + 4;
  }, [active.key, oneAtATime]);

  const envelopeFor = (itemId: string) => () => ({
    commandId: uuidv7(),
    issuedAt: new Date().toISOString(),
    workspaceId,
    itemId,
  });

  const stateOf = (item: Item): StatusState => ({
    status: itemStatus(item),
    started: item.startedAt !== null,
    waiting: item.waitingSince !== null,
    stage: item.stageId,
    ending: item.endingId,
  });

  /** A card dropped on a column other than its own, or given a Status where there is no drag: the change that choice means. */
  const moveTo = (item: Item, pick: StatusPick, name: string) => {
    const from = stateOf(item);
    const zone = deviceTimeZone() ?? 'UTC';
    const writes = fieldWrites('status', envelopeFor(item.id), pick, from, zone);
    if (writes.length === 0) return;
    const closes = pick === 'done' || endingOfPick(pick) !== null;
    // Done ends the open run on the server; the Undo names it, to have it back.
    const endedRunId = closes ? data?.agentRuns?.find((run) => run.itemId === item.id)?.id : undefined;
    const sent = writes.map((write) => send(write.command));
    const answered = Promise.all(sent);
    const notMoved = (why: string) => offerToUndo({ what: `“${itemLabel(item)}” was not moved to ${name}. ${why}` });
    answered.then(
      (answers) => {
        if (answers.some((answer, at) => startWentStale(writes[at]!.command, answer))) notMoved(CHANGED_ELSEWHERE);
      },
      (failure: unknown) => notMoved(whyNotDone(failure)),
    );
    if (closes && from.status === 'done') {
      // From one closed row to another: put back as it was, ending and all, which reopening would not.
      offerToUndo({
        what: `“${itemLabel(item)}” moved to ${name}`,
        unlessRefused: answered,
        undo: () => Promise.all(fieldWrites('status', envelopeFor(item.id), pickOf(from), writes.at(-1)?.held ?? from, zone).map((write) => send(write.command))),
      });
    } else if (closes) {
      // The way back, offered at the drop as finishing from a row offers it.
      offerToUndo({
        what: `“${itemLabel(item)}” marked done`,
        unlessRefused: answered,
        undo: () =>
          send({
            name: 'set_done',
            payload: {
              commandId: uuidv7(),
              issuedAt: new Date().toISOString(),
              workspaceId,
              itemId: item.id,
              done: false,
              // The stage it left from, which closing cleared: one reopen puts it back there (issue 2136).
              ...(item.stageId && { stageId: item.stageId }),
              ...(endedRunId && { reopensRunId: endedRunId }),
            },
          }),
      });
    }
  };

  /** What an Item moved here by a drop takes from the column it landed in (`takesStatus`). */
  const takesColumn = (column: BoardColumn): AndThen =>
    takesStatus({ send, workspaceId, offerToUndo, runOf: (itemId) => data?.agentRuns?.find((run) => run.itemId === itemId)?.id }, pickForColumn(column)!, column.name);

  /** A card dropped among its own column's cards on a Panel in manual order: the Panel's order changes. */
  const reorder = async (item: Item, column: BoardColumn, at: number) => {
    const snapshot = await latest(workspaceId);
    const before = filedOrderOnPanel(snapshot.filings, panel.id);
    const order = orderAfterColumnDrop(
      before,
      item.id,
      column.cards.map((card) => card.item.id),
      at,
    );
    if (order.join() === before.join()) return;
    const answer = send({
      name: 'add_item_to_panel',
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, panelId: panel.id, order },
    });
    offerToUndo({
      what: `“${itemLabel(item)}” moved in ${panel.name}`,
      unlessRefused: answer,
      undo: () =>
        send({
          name: 'add_item_to_panel',
          payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, panelId: panel.id, order: before },
        }),
    });
  };

  /**
   * A card dropped within its own day of a column grouped by date (issue 2444): the Panel's order changes as an ungrouped
   * board's does, the place found among that day's cards alone so that no card of another day is passed.
   */
  const reorderInDay = async (item: Item, group: { items: readonly Item[] }, at: number) => {
    const snapshot = await latest(workspaceId);
    const before = filedOrderOnPanel(snapshot.filings, panel.id);
    const dayIds = group.items.map((one) => one.id);
    const order = orderWithItemAt(before, item.id, placeAmongDay(before, dayIds, item.id, at));
    if (order.join() === before.join()) return;
    const answer = send({
      name: 'add_item_to_panel',
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, panelId: panel.id, order },
    });
    offerToUndo({
      what: `“${itemLabel(item)}” moved in ${panel.name}`,
      unlessRefused: answer,
      undo: () =>
        send({
          name: 'add_item_to_panel',
          payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, panelId: panel.id, order: before },
        }),
    });
  };

  /** The day of a column the pointer is over: from its heading's top to the bottom of its last card, as `aimIn` reads a category's. */
  const dayIn = (list: HTMLElement, y: number, days: readonly { key: string; items: readonly Item[] }[]): string | null => {
    const rooms = days.flatMap((group) => {
      const heading = list.querySelector<HTMLElement>(`[data-day-heading="${group.key}"]`);
      if (!heading) return [];
      const bottoms = group.items.flatMap((one) => {
        const card = list.querySelector<HTMLElement>(`[data-card="${one.id}"]`);
        return card ? [card.getBoundingClientRect().bottom] : [];
      });
      const box = heading.getBoundingClientRect();
      return [{ key: group.key as string | null, top: box.top, bottom: Math.max(box.bottom, ...bottoms) }];
    });
    return headingUnder(rooms, y)?.key ?? null;
  };

  /** Which gap among one day's cards the pointer is over, counted without the card in the air. */
  const gapInDay = (list: HTMLElement, y: number, itemId: string, group: { items: readonly Item[] }): number => {
    const ids = new Set(group.items.map((one) => one.id));
    const middles = [...list.querySelectorAll<HTMLElement>('[data-card]')]
      .filter((card) => card.dataset.card !== itemId && ids.has(card.dataset.card ?? ''))
      .map((card) => {
        const box = card.getBoundingClientRect();
        return box.top + box.height / 2;
      });
    return middles.filter((middle) => y > middle).length;
  };

  /** Which gap among a column's cards the pointer is over, counted without the card in the air. */
  const gapIn = (list: HTMLElement, y: number, itemId: string): number => {
    const middles = [...list.querySelectorAll<HTMLElement>('[data-card]')]
      .filter((card) => card.dataset.card !== itemId)
      .map((card) => {
        const box = card.getBoundingClientRect();
        return box.top + box.height / 2;
      });
    return middles.filter((middle) => y > middle).length;
  };

  /**
   * The gap the landing line is drawn in before the card at `at`, counted as
   * `gapIn` counts, without the card in the air; -1 for the card in the air.
   */
  const gapBefore = (column: BoardColumn, at: number, cards: readonly Item[] = column.cards.map((card) => card.item)): number => {
    const air = cards.findIndex((card) => card.id === itemInTheAir());
    if (air === at) return -1;
    return air !== -1 && at > air ? at - 1 : at;
  };

  /** The headings a column draws over its cards where categories are shown and it holds a category; none in a closed column. */
  const headingsOf = (column: BoardColumn) =>
    categoryHeaded && !isClosedKind(column.kind) ? groupedByCategory(column.cards.map((card) => card.item)) : null;

  /** The headings a column draws over its cards where the Panel is grouped by date, one per day; none in a closed column. */
  const daysOf = (column: BoardColumn) =>
    dateHeaded && !isClosedKind(column.kind) && !categoryHeaded ? groupedByDay(column.cards.map((card) => card.item), new Date()) : null;

  /** The heading the pointer is over (`headingUnder`), read off the column's list: each heading's room runs from its own top to the bottom of its last card. */
  const aimIn = (list: HTMLElement, y: number): Aim | null => {
    const cards = [...list.querySelectorAll<HTMLElement>('[data-card]')];
    const headings = [...list.querySelectorAll<HTMLElement>('[data-category-heading]')].map((heading) => {
      const key = heading.dataset.categoryHeading || null;
      const box = heading.getBoundingClientRect();
      const bottoms = cards.filter((card) => (card.dataset.cardCategory || null) === key).map((card) => card.getBoundingClientRect().bottom);
      return { key, top: box.top, bottom: Math.max(box.bottom, ...bottoms) };
    });
    return headingUnder(headings, y);
  };

  /** The key an Item's category is a heading by, null where it has none. */
  const headingKeyOf = (item: Item) => (item.category?.trim() ? categoryKey(item.category) : null);

  /**
   * The heading a card of this board is over, where letting it go is a category's (issue 2018): one card, not a selection,
   * open, over a column that draws headings, on a board that is not a Filter's. Null otherwise, and where the pointer is
   * not over a heading's room (a column's title, the space under its cards), which is a drop on the column alone.
   */
  const headingOver = (column: BoardColumn, list: HTMLElement | null, y: number, ids: readonly string[]): { item: Item; home: BoardColumn; aim: Aim } | null => {
    if (!categoryHeaded || gathered || !list || ids.length !== 1 || isClosedKind(column.kind) || !headingsOf(column)) return null;
    const home = columnOf(ids[0]!);
    const item = home?.cards.find((card) => card.item.id === ids[0])?.item;
    if (!home || !item || isClosedKind(home.kind)) return null;
    const aim = aimIn(list, y);
    return aim ? { item, home, aim } : null;
  };

  const onBoard = (id: string) => places.some((one) => one.cards.some((card) => card.item.id === id));
  const columnOf = (id: string) => places.find((one) => one.cards.some((card) => card.item.id === id));

  /**
   * Whether what is in the air may be let go on this column, and if it would change anything: nothing on Unsupported, which
   * takes no drop, nor a row onto a Filter's board, which holds nothing of its own (a child dragged out of its parent is
   * taken as a row from a list is, and leaves the parent); and not what is already in the column, unless it is one card in a Panel in manual order,
   * where it is a reorder, or one card over another heading than its own where the column draws headings (`underAnotherHeading`),
   * where it takes that category.
   */
  const takesDrop = (column: BoardColumn, underAnotherHeading = false): { ids: string[]; foreign: boolean; within: boolean; out: string | null } | null => {
    const ids = carriedNow();
    if (ids.length === 0 || column.kind === 'unsupported') return null;
    const open = new Set((data?.items ?? []).filter(stillOpen).map((item) => item.id));
    // What comes from elsewhere has to be open: a finished card of another board is not filed here.
    const foreign = ids.some((id) => !onBoard(id) && open.has(id));
    if (!foreign && !ids.some(onBoard)) return null;
    if (foreign && gathered) return null;
    // Only what a drop would act on counts: a finished or unknown card of another board is neither moved nor in this column.
    const acted = ids.filter((id) => onBoard(id) || open.has(id));
    // The Closed column itself takes a drop as plain Done, so not what is already closed in one of its rows: that is that row's.
    const here = (id: string) =>
      column.kind === 'closed' ? (column.rows ?? []).some((row) => row.cards.some((card) => card.item.id === id)) : column.cards.some((card) => card.item.id === id);
    const within = ids.length === 1 && !foreign && column.cards.some((card) => card.item.id === ids[0]);
    if (!foreign && acted.every(here) && !(within && reorderable && !isClosedKind(column.kind)) && !underAnotherHeading) return null;
    return { ids, foreign, within, out: outLabel(ids.filter((id) => open.has(id))) };
  };

  /**
   * The parents each of these is taken out of when let go on a column ("One flow per Item", issue 1995): the one a child
   * was dragged out of, and for the rest of a selection the parents it is inside here, in a card or deeper. Cards are
   * not inside anything of the board's, so they leave nothing.
   */
  const leavesOf = (ids: readonly string[], lifted: { id: string; parent: string } | null): Map<string, string[]> => {
    const rows = data?.children ?? [];
    const leaves = new Map<string, string[]>();
    for (const id of ids) {
      if (onBoard(id)) continue;
      const parents =
        lifted?.id === id
          ? [lifted.parent]
          : parentIdsOf(rows, id).filter((parentId) => onBoard(parentId) || [...ancestorIdsOf(rows, parentId)].some(onBoard));
      if (parents.length > 0) leaves.set(id, parents);
    }
    return leaves;
  };

  /** What the pointer over a column says of a child's drop: *Beslist · out of Categorie: Natuur*, or null where nothing leaves a parent. */
  const outLabel = (ids: readonly string[]): string | null => {
    const grabbed = itemInTheAir();
    const lifted = grabbed !== null && parentLiftedFrom(grabbed) !== null ? { id: grabbed, parent: parentLiftedFrom(grabbed)! } : null;
    const parents = [...new Set([...leavesOf(ids, lifted).values()].flat())];
    if (parents.length === 0) return null;
    const names = parents.map((id) => data?.items.find((one) => one.id === id)).map((parent) => (parent ? itemLabel(parent) : 'its parent'));
    return `out of ${parents.length === 1 ? names[0] : `${parents.length} parents`}`;
  };

  /**
   * A card of this board let go over a column's category heading (issue 2018): it takes that heading's category and, in
   * another column, that column's change, with one Undo for all of it (`sendHeadingDrop`). **No order is sent**, the
   * Panel being sorted: the sort decides the place under the heading. Under its own heading in its own column it
   * changes nothing, which is a drop done with nothing sent.
   */
  const dropUnderHeading = (item: Item, home: BoardColumn, column: BoardColumn, aim: Aim) => {
    const headed = headingsOf(column)!;
    const category = categoryOfDrop(headed, headingKeyOf(item), aim);
    const elsewhere = home.key !== column.key;
    if (!elsewhere && category === undefined) return;
    const alongside = elsewhere ? takesColumn(column)(item, Promise.resolve()) : null;
    if (!alongside && category === undefined) return;
    const named = headed.find((group) => group.key === aim.key)?.name ?? 'No category';
    sendHeadingDrop({
      send,
      offerToUndo,
      workspaceId,
      item,
      category,
      alongside,
      what: elsewhere
        ? `“${itemLabel(item)}” moved to ${column.name}${category === undefined ? '' : ` under ${named}`}`
        : `“${itemLabel(item)}” moved under ${named}`,
    });
  };

  /** What is let go on a column: the cards of this board take its change, and what comes from elsewhere is moved here by the list's own filing and then takes it. */
  const landOn = (column: BoardColumn, event: React.DragEvent<HTMLElement>, reorderAmong: HTMLElement | null) => {
    setOver(null);
    if (!isRows(event)) return;
    const itemId = event.dataTransfer.getData(ITEM_BEING_DRAGGED);
    if (!itemId || column.kind === 'unsupported') return;
    const liftedFrom = parentLiftedFrom(itemId);
    // Read before the drop ends the drag: what is still picked when let go, not what was picked up.
    const selection = selectionCarried();
    const carrying = selection?.ids.includes(itemId) ? selection : null;
    const picked = carrying ? pickedNow(carrying.scope) : null;
    const ids = carrying ? carrying.ids.filter((id) => picked!.has(id)) : [itemId];
    const across = selectionCarriedAcross() !== null;
    const y = event.clientY;
    const keys = keysOf(event);
    // Where the row dragged is picked, read before anything is filed: it is picked where it lands.
    const wasIn = scopeHolding(itemId);
    landItem();
    event.preventDefault();
    event.stopPropagation();

    const own = ids.flatMap((id) => {
      const home = columnOf(id);
      const item = home?.cards.find((card) => card.item.id === id)?.item;
      return home && item ? [{ home, item }] : [];
    });
    if (own.length === 1 && ids.length === 1) {
      const { home, item } = own[0]!;
      // Over a heading it is that heading's category; over the column's title or the room under its cards, only the column's.
      const under = headingOver(column, reorderAmong, y, ids);
      if (under) return dropUnderHeading(item, home, column, under.aim);
      if (home.key !== column.key) moveTo(item, pickForColumn(column)!, column.name);
      else if (reorderAmong && reorderable && !isClosedKind(column.kind)) {
        const days = daysOf(column);
        if (!days) void reorder(item, column, gapIn(reorderAmong, y, item.id));
        else {
          // Within its own day it takes the place aimed at; over another day, or off the days, nothing is sent and it goes back.
          const own = days.find((group) => group.items.some((one) => one.id === item.id));
          if (own && dayIn(reorderAmong, y, days) === own.key) void reorderInDay(item, own, gapInDay(reorderAmong, y, item.id, own));
        }
      }
      return;
    }
    // Several: the cards of this board take the column's change, and every Item of the drop is put back by one Undo.
    const takes = own.flatMap(({ home, item }) => (home.key === column.key ? [] : (takesColumn(column)(item, Promise.resolve()) ?? [])));
    const ownLanded = Promise.all(takes.map((one) => one.landed)).then((landed) => landed.filter(Boolean).length);
    const putBack = () => Promise.all(takes.map((one) => one.back()));
    /** The Undo for the cards of this board alone: kept only while one of them was answered, and putting back only those. */
    const offerForOwn = () => {
      if (takes.length === 0) return;
      offerToUndo({
        what: `${countedItems(takes.length, takes.length)} moved to ${column.name}`,
        unlessRefused: ownLanded.then((landed) => {
          if (landed === 0) throw new Error('every Item was refused');
        }),
        saidAfter: ownLanded.then((landed) => (landed > 0 && landed < takes.length ? { what: `${countedItems(landed, takes.length)} moved to ${column.name}` } : undefined)),
        undo: putBack,
      });
    };

    // From a list, or from another board: filed here at the top, as *Move to…* files, and then in the column.
    const open = new Map((data?.items ?? []).filter(stillOpen).map((item) => [item.id, item]));
    const coming = gathered ? [] : ids.filter((id) => !onBoard(id)).flatMap((id) => open.get(id) ?? []);
    if (coming.length === 0) return offerForOwn();
    // A child let go here leaves the parent it is inside, and a selection's children each theirs.
    const outOf = leavesOf(coming.map((item) => item.id), liftedFrom !== null ? { id: itemId, parent: liftedFrom } : null);
    void drops.current
      ?.dropOnto(coming, panel.id, {
        at: 0,
        keys,
        // The one row dragged lands picked; a selection's rows go as they did.
        ...(!carrying && coming.length === 1 ? { landed: { wasIn } } : {}),
        ...(carrying ? { scope: carrying.scope } : {}),
        andThen: takesColumn(column),
        ...(outOf.size > 0 ? { outOf } : {}),
        ...(takes.length > 0 ? { also: { count: takes.length, landed: ownLanded, back: putBack } } : {}),
      })
      // The filing's offer covers the cards of this board too; where it made none (a filing already running, the code not loading, an Item that belongs to no Workspace yet), they are offered alone.
      .then((kept) => {
        if (!kept) offerForOwn();
      })
      .finally(() => {
        // A selection that crossed to this Dashboard is over once it is answered ("Keep a dragged selection across the Dashboard switch its drag makes", issue 1218).
        if (across && carrying) endSelection(carrying.scope);
      });
  };

  const dropOn = (column: BoardColumn, event: React.DragEvent<HTMLElement>) =>
    landOn(column, event, event.currentTarget.querySelector<HTMLElement>('[data-cards]'));

  /**
   * What a held key makes letting go on a column of this board do, said at the pointer (`whatLettingGoDoes`, which the
   * drop reads the same way: `dropOntoBoard`). Only what comes from another Panel asks, so a card of this board says nothing.
   */
  const sayWhatLettingGoDoesOn = (ids: readonly string[], event: React.DragEvent<HTMLElement>) => {
    const carried = itemInTheAir();
    const open = new Map((data?.items ?? []).filter(stillOpen).map((item) => [item.id, item]));
    const coming = ids.filter((id) => !onBoard(id)).flatMap((id) => open.get(id) ?? []);
    const filedAnywhere = filingsThatFile(data?.filings ?? [], data?.panels ?? []);
    const heldHere = filedOrderOnPanel(data?.filings ?? [], panel.id);
    const arriving = coming.some((item) => !heldHere.includes(item.id) && filedAnywhere.some((one) => one.itemId === item.id));
    const answer = whatLettingGoDoes(
      { panelId: carried === null ? null : panelLiftedFrom(carried), arriving },
      { kind: 'panel', panelId: panel.id, addRefused: addGreyedFor(data, coming, panel.id) !== null },
      keysOf(event),
    );
    sayWhatLettingGoDoes(answer.label, event);
  };

  const overColumn = (column: BoardColumn, event: React.DragEvent<HTMLElement>) => {
    if (!isRows(event)) return;
    const list = event.currentTarget.querySelector<HTMLElement>('[data-cards]');
    // Over a heading, a card of this board is aimed at its category, which is where its highlight is drawn; in its own
    // column that is a drop only under another heading than its own, and the pointer says no over its own.
    const under = headingOver(column, list, event.clientY, carriedNow());
    const taking = takesDrop(column, under !== null && under.aim.key !== headingKeyOf(under.item));
    // Within its own column under day headings a card goes only to a place in its own day: elsewhere the pointer says no.
    const days = taking?.within ? daysOf(column) : null;
    const ownDay = days?.find((group) => group.items.some((one) => one.id === taking!.ids[0])) ?? null;
    if (!taking || (days && (!ownDay || dayIn(list ?? event.currentTarget, event.clientY, days) !== ownDay.key))) {
      if (over?.key === column.key) setOver(null);
      return;
    }
    event.preventDefault();
    // Not on to the Panel underneath, which would take a row as a Panel reordered.
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    sayWhatLettingGoDoesOn(taking.ids, event);
    if (under) {
      if (over?.key !== column.key || over.aim?.key !== under.aim.key) setOver({ key: column.key, at: 0, aim: under.aim });
      return;
    }
    const at = !taking.within
      ? null
      : ownDay
        ? gapInDay(list ?? event.currentTarget, event.clientY, taking.ids[0]!, ownDay)
        : gapIn(list ?? event.currentTarget, event.clientY, taking.ids[0]!);
    const out = taking.out ? `${column.name} · ${taking.out}` : undefined;
    if (over?.key !== column.key || over.at !== at || over.aim || over.out !== out || over.day !== ownDay?.key) {
      setOver({ key: column.key, at, ...(ownDay ? { day: ownDay.key } : {}), ...(out ? { out } : {}) });
    }
  };

  /** What is in the air let go on a tab: the column's change, or the move here and then that. */
  const dropOnTab = (column: BoardColumn, event: React.DragEvent<HTMLElement>) => landOn(column, event, null);
  const overTab = (column: BoardColumn, event: React.DragEvent<HTMLElement>) => {
    const taking = isRows(event) ? takesDrop(column) : null;
    // Nothing offered where a drop changes nothing, nor a reorder, which a tab has no place for.
    if (!taking || taking.within) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    sayWhatLettingGoDoesOn(taking.ids, event);
    const out = taking.out ? `${column.name} · ${taking.out}` : undefined;
    if (over?.key !== column.key || over.at !== null || over.out !== out) setOver({ key: column.key, at: null, ...(out ? { out } : {}) });
  };

  /** The label a column holds at its top right while a child is over it: where it comes out of (`takesDrop`). */
  const outLabelOn = (key: string) =>
    over?.key === key && over.at === null && over.out ? (
      <span data-drop-label className="pointer-events-none absolute right-1 top-1 z-20 max-w-[90%] truncate rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-white shadow">
        {over.out}
      </span>
    ) : null;

  // A named heading's +: Capture on this Panel with the category and the status of the column it is in
  // ("Panels: a new Item can't be added straight inside another Item or under a category heading", issue 2088).
  // None under a finger, which has no hover to show it, and none where a column is no status (Not a stage of this Panel).
  const openCaptureOn = useOpenCaptureOn();
  const addUnder = (column: BoardColumn, category: string) =>
    openCaptureOn?.({
      panelId: panel.id,
      name: panel.name,
      workspaceId,
      dashboardId: panel.dashboardId,
      category,
      // To do has no status to send; In progress is started, and a stage is started in it.
      ...(column.kind === 'in_progress' ? { column: {} } : column.kind === 'stage' && column.stageId ? { column: { stageId: column.stageId } } : {}),
    });

  /** A column's cards and what it says about itself: the same list wide and one at a time. */
  const cardsOf = (column: BoardColumn, rowFor: (item: Item, headed?: boolean) => React.ReactNode) => {
    const headed = headingsOf(column);
    const days = daysOf(column);
    return (
    <>
      {column.kind === 'done' && <p className="px-1 text-[11px] text-ink-faint">Last day</p>}
      {column.kind === 'unsupported' && <p className="px-1 text-[11px] text-ink-faint">Not a stage of this Panel</p>}
      <ul data-cards data-drag-scroll="panel" className={`flex min-h-0 flex-1 flex-col overflow-y-auto p-0.5 ${onAPhone ? 'gap-2.5' : 'gap-2'}`}>
        {days
          ? days.map((group) => (
              <Fragment key={group.key}>
                {/* The day its cards were created, and how many of this column's cards carry it. */}
                <li
                  data-day-heading={group.key}
                  className="mt-2 flex items-baseline gap-1.5 border-b border-accent-deep/55 px-0.5 pb-[3px] text-[11px] text-ink-soft first:mt-0"
                >
                  <span className="min-w-0 truncate font-semibold text-accent-deep">{group.heading}</span>
                  <span className="shrink-0 tabular-nums">{group.items.length}</span>
                </li>
                {group.items.map((item, at) => {
                  const card = column.cards.find((one) => one.item.id === item.id)!;
                  return (
                    <CardFrame
                      key={item.id}
                      item={item}
                      has={card.has}
                      done={column.kind === 'done'}
                      phone={onAPhone}
                      lineAbove={over?.key === column.key && over.day === group.key && over.at === gapBefore(column, at, group.items)}
                    >
                      {rowFor(item)}
                    </CardFrame>
                  );
                })}
                {over?.key === column.key && over.day === group.key && over.at !== null && over.at >= group.items.filter((one) => one.id !== itemInTheAir()).length && (
                  <li aria-hidden="true" className="h-0.5 shrink-0 rounded bg-accent" />
                )}
              </Fragment>
            ))
          : headed
          ? headed.map((group) => {
              const key = group.key ?? '';
              /** The heading a card in the air would take the category of, which is where the pointer is. */
              const aimed = over?.key === column.key && over.aim !== undefined && over.aim !== null && over.aim.key === group.key;
              return (
                <Fragment key={key}>
                  {/* The category's name and how many of this column's cards carry it; *No category* is the same, grey. */}
                  <li
                    data-category-heading={key}
                    className={`group/heading mt-2 flex items-baseline gap-1.5 border-b px-0.5 pb-[3px] text-[11px] text-ink-soft first:mt-0 ${
                      group.key === null ? 'border-shade/15' : 'border-accent-deep/55'
                    } ${aimed ? 'bg-accent-tint' : ''}`}
                  >
                    <span className={`min-w-0 truncate font-semibold uppercase tracking-[0.07em] ${group.key === null ? 'text-ink-soft' : 'text-accent-deep'}`}>
                      {group.name ?? 'No category'}
                    </span>
                    <span className="shrink-0 tabular-nums">{group.items.length}</span>
                    {group.key !== null && group.name && openCaptureOn && !coarse && column.kind !== 'unsupported' && (
                      // Shown while the heading is hovered, or focused from the keyboard.
                      <button
                        type="button"
                        aria-label={`Add an item to ${column.name} under ${group.name}`}
                        title={`Add an item to ${column.name} under ${group.name}`}
                        className="ml-auto self-center rounded px-1 text-sm leading-none text-ink-soft opacity-0 hover:bg-shade/10 hover:text-ink focus-visible:opacity-100 group-hover/heading:opacity-100"
                        onClick={() => addUnder(column, group.name!)}
                      >
                        +
                      </button>
                    )}
                  </li>
                  {group.items.map((item) => {
                    const card = column.cards.find((one) => one.item.id === item.id)!;
                    return (
                      <CardFrame key={item.id} item={item} has={card.has} done={false} phone={onAPhone} lineAbove={false} category={key}>
                        {rowFor(item, true)}
                      </CardFrame>
                    );
                  })}
                </Fragment>
              );
            })
          : column.cards.map((card, at) => (
              <CardFrame
                key={card.item.id}
                item={card.item}
                has={card.has}
                done={column.kind === 'done'}
                phone={onAPhone}
                lineAbove={over?.key === column.key && over.at === gapBefore(column, at)}
              >
                {rowFor(card.item)}
              </CardFrame>
            ))}
        {!headed && !days && over?.key === column.key && over.at !== null && over.at >= column.cards.filter((card) => card.item.id !== itemInTheAir()).length && (
          <li aria-hidden="true" className="h-0.5 shrink-0 rounded bg-accent" />
        )}
        {column.cards.length === 0 && column.kind !== 'unsupported' && (
          <li className="shrink-0 rounded-md border-[1.5px] border-dashed border-shade/25 px-2 py-3.5 text-center text-xs text-ink-faint">
            {oneAtATime ? 'Nothing here' : 'Drop an item here'}
          </li>
        )}
      </ul>
    </>
    );
  };

  /**
   * The Closed column's rows ("Endings: the board's Done column forgets closings after a day", issue 1958), as the
   * design canvas's *One Closed column, endings stacked inside*: *Done* and each ending with its count, a click opening
   * the Items closed that way. A row is a place a card is dropped on, closing it with that ending. Opened, it holds the
   * closings the tab has, 25 more at a time from *+ N more*. A *Closed today* column has no history to open: its rows
   * are always open.
   */
  const closedOf = (column: BoardColumn, rowFor: (item: Item) => React.ReactNode) => (
    <div data-closed data-drag-scroll="panel" className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
      {(column.rows ?? []).map((row) => {
        const endingId = row.endingId ?? null;
        const read = pages.get(closedRowEnding(endingId));
        const open = column.today === true || opened.has(row.key);
        const left = Math.max(1, row.count - row.cards.length);
        const dropping = over?.key === row.key && over.at === null;
        return (
          <div
            key={row.key}
            data-column={row.key}
            onDragOver={(event) => overColumn(row, event)}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((now) => (now?.key === row.key ? null : now));
            }}
            onDrop={(event) => dropOn(row, event)}
            className={`relative rounded-md ${dropping ? 'bg-accent-tint outline-2 -outline-offset-2 outline-dashed outline-accent' : ''}`}
          >
            {outLabelOn(row.key)}
            {column.today ? (
              <h5 className={`flex items-baseline gap-1.5 px-1.5 text-ink ${onAPhone ? 'py-2.5 text-sm' : 'py-1.5 text-[13px]'} font-semibold`}>
                <span className="min-w-0 flex-1 truncate">{row.name}</span>{' '}
                <span className="text-xs font-medium text-ink-faint">{row.count}</span>
              </h5>
            ) : (
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggleRow(row, endingId)}
                className={`flex w-full items-center gap-1.5 rounded-md px-1.5 text-left text-ink hover:bg-shade/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                  onAPhone ? 'min-h-11 py-2.5 text-sm' : 'py-2 text-[13px]'
                } ${open ? 'bg-shade/10 font-semibold' : ''}`}
              >
                <span aria-hidden="true" className="w-3 text-ink-faint">
                  {open ? '▾' : '▸'}
                </span>
                <span className="min-w-0 flex-1 truncate">{row.name}</span>{' '}
                <span className="text-xs font-medium text-ink-faint">{row.count}</span>
              </button>
            )}
            {open && (
              <div className="flex flex-col gap-2 px-0.5 pb-1.5 pt-1">
                {row.cards.length > 0 && (
                  <ul data-cards className={`flex flex-col ${onAPhone ? 'gap-2.5' : 'gap-2'}`}>
                    {row.cards.map((card) => (
                      <CardFrame key={card.item.id} item={card.item} has={null} done phone={onAPhone} lineAbove={false}>
                        {rowFor(card.item)}
                      </CardFrame>
                    ))}
                  </ul>
                )}
                {read?.reading && <p className="px-1.5 text-xs text-ink-faint">Reading…</p>}
                {read?.failed && (
                  <p role="alert" className="px-1.5 text-xs text-ink-soft">
                    These could not be read.{' '}
                    <button type="button" onClick={() => tryAgain(endingId)} className="font-medium text-accent-deep underline">
                      Try again
                    </button>
                  </p>
                )}
                {row.cards.length === 0 && !read?.reading && !read?.failed && (
                  <p className="px-1.5 text-xs text-ink-faint">{column.today ? 'None today' : 'Nothing closed this way yet'}</p>
                )}
                {!column.today && read?.more && !read.readingMore && !read.moreFailed && (
                  <button
                    type="button"
                    onClick={() => void readMore(endingId)}
                    className="self-start px-1.5 text-xs font-medium text-accent-deep hover:underline"
                  >
                    + {left} more
                  </button>
                )}
                {read?.readingMore && <p className="px-1.5 text-xs text-ink-faint">Reading…</p>}
                {read?.moreFailed && (
                  <p role="alert" className="px-1.5 text-xs text-ink-soft">
                    More could not be read.{' '}
                    <button type="button" onClick={() => void readMore(endingId)} className="font-medium text-accent-deep underline">
                      Try again
                    </button>
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  /** The keys a row of tabs answers to: left and right move the choice, Home and End go to the ends. */
  const tabKey = (event: React.KeyboardEvent<HTMLElement>) => {
    const at = columns.findIndex((one) => one.key === active.key);
    const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? columns.length - 1 : null;
    if (to === null || columns[to] === undefined) return;
    event.preventDefault();
    pick(columns[to]!.key);
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  const pick = (key: string) => {
    choose(key);
    writeBoardTab(browserStore(), panel.id, key);
  };

  return (
    <div ref={measure} className="h-full min-h-0">
      <ItemList
        workspaceId={workspaceId}
        items={pickable}
        // A Filter panel has no stage columns, so each card offers the stages of the Panels it is filed on, as its row does in a list.
        boardStages={gathered && columnStages.length === 0 ? undefined : columnStages}
        alsoRead={readByRows}
        openDashboardId={panel.dashboardId}
        panelId={panel.id}
        gathered={gathered}
        hidden={hidden}
        sorted={sorted}
        categoryHeaded={categoryHeaded}
        dateHeaded={dateHeaded}
        endingHeaded={closed !== undefined}
        emptyMessage=""
        arranged={(rowFor, handed) => {
          drops.current = handed;
          const { nesting } = handed;
          /** The pointer on another card's middle half puts what is carried inside it, which no column then outlines; let go there it is settled whole. */
          const nests = {
            ref: handed.list,
            onDragOverCapture: (event: React.DragEvent<HTMLElement>) => {
              if (isRows(event) && nesting.over(event)) setOver(null);
            },
            onDropCapture: (event: React.DragEvent<HTMLElement>) => {
              if (isRows(event) && nesting.drop(event)) {
                event.preventDefault();
                event.stopPropagation();
                setOver(null);
              }
            },
            onDragLeave: (event: React.DragEvent<HTMLElement>) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) nesting.leave();
            },
          };
          return oneAtATime ? (
        <div role="group" aria-label={`${panel.name} as a board`} data-board={panel.id} data-one-column {...nests} className="flex h-full min-h-40 flex-col">
          <div
            ref={tabs}
            role="tablist"
            aria-label="Stages"
            className="relative flex shrink-0 gap-0.5 overflow-x-auto border-b border-shade/15 px-1 [scrollbar-width:none]"
          >
            {columns.map((column) => {
              const on = column.key === active.key;
              return (
                <button
                  key={column.key}
                  type="button"
                  role="tab"
                  id={`${panel.id}-tab-${column.key}`}
                  aria-selected={on}
                  aria-controls={`${panel.id}-tabpanel`}
                  tabIndex={on ? 0 : -1}
                  onClick={() => pick(column.key)}
                  onKeyDown={tabKey}
                  onDragOver={(event) => overTab(column, event)}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((now) => (now?.key === column.key ? null : now));
                  }}
                  onDrop={(event) => dropOnTab(column, event)}
                  className={`-mb-px shrink-0 whitespace-nowrap border-b-2 font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                    onAPhone ? 'min-h-11 px-2.5 py-2.5 text-sm' : 'px-2 py-1.5 text-xs'
                  } ${
                    on
                      ? 'border-accent font-semibold text-accent-deep'
                      : column.kind === 'unsupported'
                        ? 'border-transparent text-over-ink'
                        : 'border-transparent text-ink-soft hover:text-ink'
                  } ${over?.key === column.key && over.at === null ? 'bg-accent-tint outline-2 -outline-offset-2 outline-dashed outline-accent' : ''}`}
                >
                  {column.name}
                  {column.count > 0 && <span className={`pointer-events-none ml-1 font-normal text-ink-faint ${onAPhone ? 'text-xs' : ''}`}>{column.count}</span>}
                </button>
              );
            })}
          </div>
          <section
            role="tabpanel"
            id={`${panel.id}-tabpanel`}
            aria-labelledby={`${panel.id}-tab-${active.key}`}
            data-column={active.key}
            onDragOver={(event) => overColumn(active, event)}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((now) => (now?.key === active.key ? null : now));
            }}
            onDrop={(event) => dropOn(active, event)}
            className={`relative flex min-h-0 flex-1 flex-col gap-2 ${onAPhone ? 'px-3 py-3.5' : 'p-3'} ${over?.key === active.key && over.at === null ? 'outline-2 -outline-offset-2 outline-dashed outline-accent' : ''}`}
          >
            {over ? outLabelOn(over.key) : null}
            {active.kind === 'closed' ? closedOf(active, rowFor) : cardsOf(active, rowFor)}
            {!noDrag && active.cards.length > 0 && columns.length > 1 && (
              <p className="shrink-0 px-0.5 text-[11px] text-ink-faint">Drag a card onto a tab to move it to that stage.</p>
            )}
          </section>
        </div>
      ) : (
        <div
          role="group"
          aria-label={`${panel.name} as a board`}
          data-board={panel.id}
          {...nests}
          className="grid h-full min-h-40 items-stretch"
          style={{
            gridTemplateColumns: columns.map((one) => (one.kind === 'closed' ? `${CLOSED_COLUMN_WIDTH}px` : 'minmax(0, 1fr)')).join(' '),
            gridTemplateRows: 'minmax(0, 1fr)',
            gap: BOARD_GAP,
            padding: BOARD_PADDING,
          }}
        >
          {columns.map((column) => (
            <section
              key={column.key}
              aria-label={column.name}
              data-column={column.key}
              onDragOver={(event) => overColumn(column, event)}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((now) => (now?.key === column.key ? null : now));
              }}
              onDrop={(event) => dropOn(column, event)}
              className={`relative flex min-h-0 min-w-0 flex-col gap-2 rounded-sm ${column.kind === 'closed' ? 'bg-shade/[0.06] p-1.5' : ''} ${over?.key === column.key && over.at === null ? 'outline-2 outline-dashed outline-accent' : ''}`}
            >
              {outLabelOn(column.key)}
              <div
                className={
                  column.kind === 'unsupported'
                    ? `${COLUMN_HEAD} !border-over/40 !text-over-ink`
                    : column.kind === 'closed'
                      ? `${COLUMN_HEAD} !border-shade/40 !text-ink`
                      : COLUMN_HEAD
                }
              >
                <h4 className="min-w-0 truncate">{column.name}</h4>
                <span className="text-[11px] font-medium tracking-normal text-ink-faint">{column.count}</span>
              </div>
              {column.kind === 'closed' ? closedOf(column, rowFor) : cardsOf(column, rowFor)}
            </section>
          ))}
        </div>
          );
        }}
      />
    </div>
  );
}

/**
 * One card: the list's own row for the Item (`ItemRow`, as `ItemList` draws it, its children unfolding under it) in the board's frame, with what it has where it is Unsupported above it. The row is what is dragged, as in a list.
 */
function CardFrame({
  item,
  has,
  done,
  phone,
  lineAbove,
  category,
  children,
}: {
  item: Item;
  has: string | null;
  done: boolean;
  /** Drawn for a thumb: larger. */
  phone: boolean;
  lineAbove: boolean;
  /** The key of the category heading the card is under (empty for *No category*), which a drop under a heading reads (issue 2018). */
  category?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      {lineAbove && <li aria-hidden="true" className="-mb-1 h-0.5 shrink-0 rounded bg-accent" />}
      <li
        data-card={item.id}
        {...(category !== undefined ? { 'data-card-category': category } : {})}
        className={`shrink-0 overflow-hidden bg-surface shadow-sm ring-1 ring-shade/10 ${phone ? 'rounded-lg' : 'rounded-md'} ${done ? 'opacity-70' : ''}`}
      >
        {has && <p className="px-2.5 pt-2 text-[11px] font-medium text-over-ink">{has}</p>}
        <ul role="list">{children}</ul>
      </li>
    </>
  );
}
