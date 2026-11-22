import { useEffect, useRef, useState } from 'react';
import {
  DONE_COLUMN_MS,
  boardColumns,
  doneOfHeld,
  holdsItems,
  finishedRows,
  isWaiting,
  itemLabel,
  itemStatus,
  orderAfterColumnDrop,
  pickForColumn,
  uuidv7,
} from '@cockpit/shared';
import type { BoardCard, BoardColumn, Item, Panel, PanelContents, StageGroup, StatusPick, StatusState } from '@cockpit/shared';
import { useLatestSnapshot, useSendCommand, whyNotDone } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { readBoardTab, writeBoardTab } from '../boardTab';
import { deviceTimeZone } from '../deviceTimeZone';
import { DEADLINE_PILLS, deadlineOf, dueDateLabel } from '../dueDate';
import { momentWeekdayDayLabel } from '../dateFormat';
import { filedOrderOnPanel } from '../filing';
import { fieldWrites } from '../itemFieldCommands';
import { useOpenItem } from '../itemForm';
import { ROOM_FOR_THE_INBOX_PX } from '../roomForTheInbox';
import { browserStore } from '../lastVisited';
import { useMeasuredWidth, useScreenWidth } from '../panels/useScreenWidth';
import { useCoarsePointer } from '../selection';
import { statusLines } from '../statusChoices';
import { useUnfolded } from '../unfoldedParents';
import { StatusSheet } from './StatusSheet';
import { WaitPopover } from './WaitForReply';
import { useUndo } from '../undo';

/**
 * A Panel drawn as a board ("Board view: a Panel can only be a list", issue
 * 1896), laid out as the design canvas's *Wide · a board Panel on a row of its
 * own*: a column per step, a card per Item, grouped on the device from what the
 * Workspace's read holds (`boardColumns`).
 *
 * **Fetched only for a Panel that has been switched to a board**, so a list's
 * first paint never carries it; the list stands in while it loads.
 *
 * **Dragging a card onto a column sends the change that column means** -
 * `set_started` with or without a stage, `set_started` off, or `set_done` - the
 * commands every other Status choice sends (`fieldWrites`), drawn at once. A
 * card dropped among its own column's cards reorders the Panel, as a row dragged
 * in a list does, and only where the Panel is in manual order.
 *
 * **A board with no room for its columns is drawn one column at a time**
 * ("Board view: a board in a narrow Panel or on a phone has no room for its
 * columns", issue 1897), as the canvas's *Narrow B* and *Phone* artboards: the
 * columns as tabs with their counts, the chosen tab's cards under them. That is
 * every board on a screen under 768 px and any whose Panel is under the width
 * its columns need - a column is never drawn under about 160 px. At a desk a
 * card is dragged onto a tab; on a phone or any touch screen, which has no drag, it is moved with
 * *Status* on the card (`StatusSheet`). The tab chosen is remembered for the
 * Panel on this device (`boardTab.ts`).
 */

/**
 * The least a column is drawn at, in pixels: the canvas's wide artboard draws
 * its seven columns 150 to 180 wide across 1280, so it is under the issue's
 * "about 200" so that the board is drawn on a Panel of that width, not only on
 * a screen wide enough for seven columns at 200.
 */
export const BOARD_COLUMN_MIN_WIDTH = 160;
const BOARD_GAP = 12;
const BOARD_PADDING = 12;

/** The type a dragged card is carried under: its own, so no list or Panel mistakes it for a row. */
const CARD_BEING_DRAGGED = 'application/x-cockpit-card';
/** The card in the air and the Panel it is on, since a drag's data cannot be read until it is dropped. */
let inTheAir: { itemId: string; panelId: string } | null = null;

const COLUMN_HEAD =
  'flex items-baseline gap-1.5 border-b-2 border-accent/25 px-1 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-accent-deep';

export default function StageBoard({
  panel,
  workspaceId,
  rows,
  sorted,
  gathered,
  contents,
}: {
  panel: Panel;
  workspaceId: string;
  /** What the Panel shows that is open, in its order. */
  rows: readonly Item[];
  /** That the Panel goes by a sort, so a card is not dragged to a new place among its column's. */
  sorted: boolean;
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
  const [over, setOver] = useState<{ key: string; at: number | null } | null>(null);
  const now = Date.now();
  /** What was finished in the last day that the Panel would show, narrowed as `rows` is. */
  const finished = finishedRows(panel, contents, now, DONE_COLUMN_MS);

  const columns = boardColumns({
    panel,
    panels: data?.panels ?? [],
    stageLists: data?.stageLists,
    rows,
    finished,
    items: data?.items ?? [],
    children: data?.children ?? [],
    now,
  });

  const needs = columns.length * BOARD_COLUMN_MIN_WIDTH + (columns.length - 1) * BOARD_GAP + 2 * BOARD_PADDING;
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
  /** The card whose Status sheet, or whose wait question, is open. */
  const [moving, setMoving] = useState<string | null>(null);
  /** The sheet's card and its column, read from the board as it is now, so a card moved elsewhere while the sheet is open is ticked where it stands. */
  const movingCard = moving === null ? undefined : columns.flatMap((one) => one.cards.map((card) => ({ item: card.item, column: one }))).find((one) => one.item.id === moving);
  useEffect(() => {
    // A card gone from the board closes its sheet, rather than leaving it to open again if the card comes back.
    if (moving !== null && !movingCard) setMoving(null);
  }, [moving, movingCard]);
  const [waitAsked, setWaitAsked] = useState<Item | null>(null);
  const openedFrom = useRef<HTMLElement | null>(null);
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

  /** A card dropped on a column other than its own, or given a Status where there is no drag: the change that choice means. */
  const moveTo = (item: Item, pick: StatusPick, name: string) => {
    const from: StatusState = {
      status: itemStatus(item),
      started: item.startedAt !== null,
      waiting: item.waitingSince !== null,
      stage: item.stageId,
    };
    const writes = fieldWrites('status', envelopeFor(item.id), pick, from, deviceTimeZone() ?? 'UTC');
    if (writes.length === 0) return;
    // Done ends the open run on the server; the Undo names it, to have it back.
    const endedRunId = pick === 'done' ? data?.agentRuns?.find((run) => run.itemId === item.id)?.id : undefined;
    const sent = writes.map((write) => send(write.command));
    const answered = Promise.all(sent);
    answered.catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item)}” was not moved to ${name}. ${whyNotDone(failure)}` }),
    );
    if (pick === 'done') {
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
              ...(endedRunId && { reopensRunId: endedRunId }),
            },
          }),
      });
    }
  };

  /** *Wait for reply…* and *Stop waiting* from a card's sheet: the commands a row's menu sends, drawn at once, a refusal said in the undo bar. */
  const waitForReply = (item: Item, days: number) => {
    const notDone = item.waitingSince ? 'still waits on its old due date' : 'is not waiting for a reply';
    send({ name: 'wait_for_reply', payload: { ...envelopeFor(item.id)(), days, timeZone: deviceTimeZone() ?? 'UTC' } }).catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item)}” ${notDone}. ${whyNotDone(failure)}` }),
    );
  };
  const stopWaiting = (item: Item) => {
    send({ name: 'stop_waiting', payload: envelopeFor(item.id)() }).catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item)}” still waits for a reply. ${whyNotDone(failure)}` }),
    );
  };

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
  const gapBefore = (column: BoardColumn, at: number): number => {
    const air = column.cards.findIndex((card) => card.item.id === inTheAir?.itemId);
    if (air === at) return -1;
    return air !== -1 && at > air ? at - 1 : at;
  };

  const dropOn = (column: BoardColumn, event: React.DragEvent<HTMLElement>) => {
    const carried = inTheAir;
    inTheAir = null;
    setOver(null);
    if (!carried || carried.panelId !== panel.id || column.kind === 'unsupported') return;
    event.preventDefault();
    const home = columns.find((one) => one.cards.some((card) => card.item.id === carried.itemId));
    const item = home?.cards.find((card) => card.item.id === carried.itemId)?.item;
    if (!home || !item) return;
    if (home.key !== column.key) return moveTo(item, pickForColumn(column)!, column.name);
    if (!reorderable || column.kind === 'done') return;
    void reorder(item, column, gapIn(event.currentTarget.querySelector<HTMLElement>('[data-cards]') ?? event.currentTarget, event.clientY, item.id));
  };

  const overColumn = (column: BoardColumn, event: React.DragEvent<HTMLElement>) => {
    if (!inTheAir || inTheAir.panelId !== panel.id || column.kind === 'unsupported') return;
    const within = column.cards.some((card) => card.item.id === inTheAir!.itemId);
    // Over its own column where a drop changes nothing (a sorted Panel's, Done): no promise of a move.
    if (within && (!reorderable || column.kind === 'done')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const at =
      within
        ? gapIn(event.currentTarget.querySelector<HTMLElement>('[data-cards]') ?? event.currentTarget, event.clientY, inTheAir.itemId)
        : null;
    if (over?.key !== column.key || over.at !== at) setOver({ key: column.key, at });
  };

  /** The card in the air let go on a tab: moved to that column, where it is not already. */
  const dropOnTab = (column: BoardColumn, event: React.DragEvent<HTMLElement>) => {
    const carried = inTheAir;
    inTheAir = null;
    setOver(null);
    if (!carried || carried.panelId !== panel.id || column.kind === 'unsupported') return;
    event.preventDefault();
    const home = columns.find((one) => one.cards.some((card) => card.item.id === carried.itemId));
    const item = home?.cards.find((card) => card.item.id === carried.itemId)?.item;
    if (home && item && home.key !== column.key) moveTo(item, pickForColumn(column)!, column.name);
  };
  const overTab = (column: BoardColumn, event: React.DragEvent<HTMLElement>) => {
    // Not over the tab its own card is on, nor Unsupported, which takes no drop.
    if (!inTheAir || inTheAir.panelId !== panel.id || column.kind === 'unsupported' || column.key === active.key) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (over?.key !== column.key || over.at !== null) setOver({ key: column.key, at: null });
  };

  /** A column's cards and what it says about itself: the same list wide and one at a time. */
  const cardsOf = (column: BoardColumn) => (
    <>
      {column.kind === 'done' && <p className="px-1 text-[11px] text-ink-faint">Last day</p>}
      {column.kind === 'unsupported' && <p className="px-1 text-[11px] text-ink-faint">Not a stage of this Panel</p>}
      <ul data-cards className={`flex min-h-0 flex-1 flex-col overflow-y-auto p-0.5 ${onAPhone ? 'gap-2.5' : 'gap-2'}`}>
        {column.cards.map((card, at) => (
          <Card
            key={card.item.id}
            card={card}
            panelId={panel.id}
            done={column.kind === 'done'}
            phone={onAPhone}
            noDrag={noDrag}
            lineAbove={over?.key === column.key && over.at === gapBefore(column, at)}
            onStatus={(from) => {
              openedFrom.current = from;
              setMoving(card.item.id);
            }}
            onDragEnd={() => {
              inTheAir = null;
              setOver(null);
            }}
          />
        ))}
        {over?.key === column.key && over.at !== null && over.at >= column.cards.filter((card) => card.item.id !== inTheAir?.itemId).length && (
          <li aria-hidden="true" className="h-0.5 shrink-0 rounded bg-accent" />
        )}
        {column.cards.length === 0 && column.kind !== 'unsupported' && (
          <li className="rounded-md border-[1.5px] border-dashed border-shade/25 px-2 py-3.5 text-center text-xs text-ink-faint">
            {oneAtATime ? 'Nothing here' : 'Drop an item here'}
          </li>
        )}
      </ul>
    </>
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

  /** What the Status sheet offers: the board's own columns, which are the tabs (Unsupported is a place a card is, never one to choose). */
  const sheetGroups: StageGroup[] = columns.some((one) => one.kind === 'stage')
    ? [{ panel: null, stages: columns.filter((one) => one.kind === 'stage').map((one) => ({ id: one.stageId!, name: one.name })) }]
    : [];

  return (
    <div ref={measure} className="h-full min-h-0">
      {oneAtATime ? (
        <div role="group" aria-label={`${panel.name} as a board`} data-board={panel.id} data-one-column className="flex h-full min-h-40 flex-col">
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
                  {column.cards.length > 0 && <span className={`pointer-events-none ml-1 font-normal text-ink-faint ${onAPhone ? 'text-xs' : ''}`}>{column.cards.length}</span>}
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
            className={`flex min-h-0 flex-1 flex-col gap-2 ${onAPhone ? 'px-3 py-3.5' : 'p-3'} ${over?.key === active.key && over.at === null ? 'outline-2 -outline-offset-2 outline-dashed outline-accent' : ''}`}
          >
            {cardsOf(active)}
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
          className="grid h-full min-h-40 items-stretch"
          style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`, gridTemplateRows: 'minmax(0, 1fr)', gap: BOARD_GAP, padding: BOARD_PADDING }}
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
              className={`flex min-h-0 min-w-0 flex-col gap-2 rounded-sm ${over?.key === column.key && over.at === null ? 'outline-2 outline-dashed outline-accent' : ''}`}
            >
              <div className={column.kind === 'unsupported' ? `${COLUMN_HEAD} !border-over/40 !text-over-ink` : COLUMN_HEAD}>
                <h4 className="min-w-0 truncate">{column.name}</h4>
                <span className="text-[11px] font-medium tracking-normal text-ink-faint">{column.cards.length}</span>
              </div>
              {cardsOf(column)}
            </section>
          ))}
        </div>
      )}
      {movingCard && (
        <StatusSheet
          title={itemLabel(movingCard.item)}
          lines={statusLines(sheetGroups)}
          standsAt={pickForColumn(movingCard.column)}
          waiting={movingCard.item.waitingSince !== null}
          onPick={(chosenPick, name) => moveTo(movingCard.item, chosenPick, name)}
          onWait={() => {
            setWaitAsked(movingCard.item);
            setMoving(null);
          }}
          onStopWaiting={() => stopWaiting(movingCard.item)}
          onClose={() => {
            setMoving(null);
            openedFrom.current?.focus();
          }}
        />
      )}
      {waitAsked && (
        <WaitPopover
          anchor={openedFrom}
          workspaceId={workspaceId}
          waitingSince={waitAsked.waitingSince}
          onClose={() => setWaitAsked(null)}
          onWait={(days) => waitForReply(waitAsked, days)}
        />
      )}
    </div>
  );
}

/** One card: the title that opens the Item, what it has where it is Unsupported, its wait and due date, and its children. */
function Card({
  card,
  panelId,
  done,
  phone,
  noDrag,
  lineAbove,
  onStatus,
  onDragEnd,
}: {
  card: BoardCard;
  panelId: string;
  done: boolean;
  /** Drawn for a thumb: larger. */
  phone: boolean;
  /** On a touch screen, which has no drag: it has the *Status* button that moves it. */
  noDrag: boolean;
  lineAbove: boolean;
  /** Opens the card's Status sheet, handed the button that asked so focus can come back to it. */
  onStatus: (from: HTMLElement) => void;
  onDragEnd: () => void;
}) {
  const { item, has, children } = card;
  const open = useOpenItem();
  const { unfolded, toggle } = useUnfolded(item.id);
  const deadline = deadlineOf(item.dueDate, Date.now());
  const dueText = dueDateLabel(item.dueDate);
  const holds = holdsItems(item);
  return (
    <>
      {lineAbove && <li aria-hidden="true" className="-mb-1 h-0.5 shrink-0 rounded bg-accent" />}
      <li
        data-card={item.id}
        draggable={!phone}
        onDragStart={(event) => {
          inTheAir = { itemId: item.id, panelId };
          event.dataTransfer.setData(CARD_BEING_DRAGGED, item.id);
          event.dataTransfer.setData('text/plain', itemLabel(item));
          event.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          onDragEnd();
        }}
        className={`flex flex-col shadow-sm ring-1 ring-shade/10 bg-surface ${phone ? 'gap-2 rounded-lg px-3.5 py-3' : 'gap-1.5 rounded-md px-2.5 py-2'} ${phone ? '' : 'cursor-grab'} ${done ? 'opacity-70' : ''}`}
      >
        {has && <p className="text-[11px] font-medium text-over-ink">{has}</p>}
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => open(item.id)}
            className={`text-left font-medium text-ink-strong hover:underline focus-visible:outline-2 focus-visible:outline-accent ${phone ? 'text-[15px] leading-snug' : 'text-[13px] leading-snug'}`}
          >
            {itemLabel(item)}
          </button>
          {noDrag && (
            <button
              type="button"
              aria-label={`Status of ${itemLabel(item)}`}
              onClick={(event) => onStatus(event.currentTarget)}
              className={`flex shrink-0 ${phone ? '-mr-2 -mt-2 size-11' : '-mr-1.5 -mt-1.5 size-10'} items-center justify-center rounded-md text-ink-soft focus-visible:outline-2 focus-visible:outline-accent`}
            >
              <span aria-hidden="true" className="text-lg leading-none">⋯</span>
            </button>
          )}
        </div>
        {(isWaiting(item) || (dueText && !done)) && (
          <div className="flex flex-wrap items-center gap-1">
            {isWaiting(item) && item.waitingSince && (
              <span className="rounded-full bg-shade/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-ink-soft">
                Waiting since {momentWeekdayDayLabel(item.waitingSince)}
              </span>
            )}
            {dueText && !done && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none ${deadline ? DEADLINE_PILLS[deadline.level] : 'border border-due text-due-ink'}`}
              >
                {deadline ? deadline.label : `Due ${dueText}`}
              </span>
            )}
          </div>
        )}
        {holds && (
          <div className="text-xs text-ink-soft">
            <button
              type="button"
              aria-expanded={unfolded}
              aria-label={`${unfolded ? 'Fold' : 'Unfold'} ${itemLabel(item)}`}
              onClick={toggle}
              className="flex items-center gap-1.5 text-left text-xs text-ink-soft"
            >
              <span aria-hidden="true" className="w-3 text-accent-deep">
                {unfolded ? '▾' : '▸'}
              </span>
              {doneOfHeld(item)}
            </button>
            {unfolded && (
              <ul className="mt-1 flex flex-col gap-1">
                {children.map((child) => (
                  <li key={child.id} className="flex flex-wrap items-baseline gap-1.5 pl-4 text-xs text-ink">
                    <button type="button" onClick={() => open(child.id)} className="text-left hover:underline">
                      {itemLabel(child)}
                    </button>
                    {isWaiting(child) && child.waitingSince && (
                      <span className="rounded-full bg-shade/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-ink-soft">
                        Waiting since {momentWeekdayDayLabel(child.waitingSince)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </li>
    </>
  );
}
