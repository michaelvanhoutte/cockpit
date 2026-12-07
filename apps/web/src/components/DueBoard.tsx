import { useEffect, useRef, useState } from 'react';
import {
  ancestorIdsOf,
  dayOf,
  dueColumns,
  filingsThatFile,
  parentIdsOf,
  stillOpen,
} from '@cockpit/shared';
import type { DueColumn, Item, Panel } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { readBoardTab, writeBoardTab } from '../boardTab';
import { browserStore } from '../lastVisited';
import { filedOrderOnPanel } from '../filing';
import { keysOf, whatLettingGoDoes } from '../dragKeys';
import { sayWhatLettingGoDoes } from '../dragKeyLabel';
import { ITEM_BEING_DRAGGED } from '../dropAt';
import { itemInTheAir, landItem, panelLiftedFrom, parentLiftedFrom, selectionCarried, selectionCarriedAcross } from '../itemInTheAir';
import { ROOM_FOR_THE_INBOX_PX } from '../roomForTheInbox';
import { endSelection, pickedNow, scopeHolding } from '../selection';
import { addGreyedFor } from '../stageLoss';
import { useMeasuredWidth, useScreenWidth } from '../panels/useScreenWidth';
import { ItemList, type ArrangedDrops } from './ItemList';

/**
 * A Panel drawn as a board with a column per due date ("Panels: tasks can't be seen or planned by when they are due…",
 * issue 2220): *Overdue*, *Today*, *Tomorrow*, *This week*, *Next week*, *Later* and *No date*, each with its count,
 * worked out on the device from the Items the Panel holds and the day it is there (`dueColumns`).
 *
 * **Fetched only for a Panel that has been switched to this view**, as `StageBoard` is, so a list's first paint never
 * carries it; the list stands in while it loads.
 *
 * **A card is the list's row in the board's frame** (`ItemList`'s `arranged`), as on the board by step, without the
 * pill for how near its date is: the column says when, and the line with the date stays. Only open top-level Items are
 * cards, so there is no Done column, and a child is drawn under its parent's card. **A Panel's rows arrive with the
 * ones a list hides as due more than 30 days out**, which are *Later*'s.
 *
 * **A column takes a row from the Inbox or another Panel**, filed on the Panel as a list files it (the move-or-add
 * question, Shift and Ctrl) and placed in the column its date puts it in; its date is not changed. It takes no card of
 * this board's own: a card's day is changed on the Item.
 *
 * **Where seven columns of `COLUMN_MIN_WIDTH` do not fit, and on a phone, it is drawn one column at a time** with the
 * columns as tabs and their counts, as `StageBoard` is. The tab chosen is remembered for the Panel on this device
 * (`boardTab.ts`).
 */

/** The least a column is drawn at, in pixels, so a title stays readable. */
export const DUE_COLUMN_MIN_WIDTH = 220;
const GAP = 12;
const PADDING = 12;

/** What a drag in the air carries: the selection it is the grabbed one of, or the one. */
function carriedNow(): string[] {
  const one = itemInTheAir();
  const selection = selectionCarried();
  return one === null ? [] : selection?.ids.includes(one) ? [...selection.ids] : [one];
}

/** That a drag is of rows, which is what a card is. */
const isRows = (event: React.DragEvent<HTMLElement>) => event.dataTransfer.types.includes(ITEM_BEING_DRAGGED);

const COLUMN_HEAD =
  'flex items-baseline gap-1.5 border-b-2 border-accent/25 px-1 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-accent-deep';

export default function DueBoard({
  panel,
  workspaceId,
  rows,
  gathered,
  hidden = false,
}: {
  panel: Panel;
  workspaceId: string;
  /** Every open Item the Panel shows, those due more than 30 days out included: Later is where they are. */
  rows: readonly Item[];
  /** That the Panel gathers what is filed elsewhere (a Filter), which takes no drop. */
  gathered: boolean;
  /** That the Panel is collapsed, on a phone: its cards are mounted and not on screen (`ItemList`). */
  hidden?: boolean;
}) {
  const { data } = useSnapshot(workspaceId);
  const [measure, width] = useMeasuredWidth();
  /** The column a row from elsewhere is over, outlined while it is. */
  const [over, setOver] = useState<string | null>(null);
  /** What the list hands its board to take a drop with (`arranged`), read by the drops below. */
  const drops = useRef<ArrangedDrops | null>(null);
  // The drag ends with no drop, or with one the source row is not there to hear of: no column stays outlined.
  useEffect(() => {
    const clear = () => setOver(null);
    document.addEventListener('dragend', clear);
    return () => document.removeEventListener('dragend', clear);
  }, []);

  /** Read at each draw, so a card changes column at the next redraw after midnight. */
  const today = dayOf(new Date());
  // A child filed on the Panel and also put inside a parent that is a card here is drawn in that card only, as in the board by step.
  const cardIds = new Set(rows.map((row) => row.id));
  const inside = new Set((data?.children ?? []).filter((row) => cardIds.has(row.parentId) && row.parentId !== row.childId).map((row) => row.childId));
  const columns = dueColumns(rows.filter((row) => !inside.has(row.id)), today);
  const needs = columns.length * DUE_COLUMN_MIN_WIDTH + (columns.length - 1) * GAP + 2 * PADDING;
  const onAPhone = useScreenWidth() < ROOM_FOR_THE_INBOX_PX;
  /** One column at a time: on a phone whatever the Panel's width, and at a desk where the columns do not fit. */
  const oneAtATime = onAPhone || (width !== null && width < needs);

  /** The tab chosen for this Panel on this device, which names no column once it is not drawn (*This week* at a weekend). */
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
  const pick = (key: string) => {
    choose(key);
    writeBoardTab(browserStore(), panel.id, key);
  };
  /** The keys a row of tabs answers to: left and right move the choice, Home and End go to the ends. */
  const tabKey = (event: React.KeyboardEvent<HTMLElement>) => {
    const at = columns.findIndex((one) => one.key === active.key);
    const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? columns.length - 1 : null;
    if (to === null || columns[to] === undefined) return;
    event.preventDefault();
    pick(columns[to]!.key);
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };

  const onBoard = (id: string) => rows.some((row) => row.id === id);
  const openItems = () => new Map((data?.items ?? []).filter(stillOpen).map((item) => [item.id, item]));
  /** The open Items in the air that are not on this board: what a column takes. A Filter holds nothing of its own. */
  const arriving = (ids: readonly string[]): Item[] => {
    if (gathered) return [];
    const open = openItems();
    return ids.filter((id) => !onBoard(id)).flatMap((id) => open.get(id) ?? []);
  };

  /**
   * The parents each of these is taken out of when let go on a column ("One flow per Item", issue 1995): the one a child
   * was dragged out of, and for the rest of a selection the parents it is inside here, in a card or deeper.
   */
  const leavesOf = (coming: readonly Item[], lifted: { id: string; parent: string } | null): Map<string, string[]> => {
    const childRows = data?.children ?? [];
    const leaves = new Map<string, string[]>();
    for (const { id } of coming) {
      const parents =
        lifted?.id === id
          ? [lifted.parent]
          : parentIdsOf(childRows, id).filter((parentId) => onBoard(parentId) || [...ancestorIdsOf(childRows, parentId)].some(onBoard));
      if (parents.length > 0) leaves.set(id, parents);
    }
    return leaves;
  };

  /** What a held key makes letting go on a column do, said at the pointer (`whatLettingGoDoes`, which the drop reads the same way). */
  const sayWhatLettingGoDoesOn = (coming: readonly Item[], event: React.DragEvent<HTMLElement>) => {
    const carried = itemInTheAir();
    const filedAnywhere = filingsThatFile(data?.filings ?? [], data?.panels ?? []);
    const heldHere = filedOrderOnPanel(data?.filings ?? [], panel.id);
    const comingFromAPanel = coming.some((item) => !heldHere.includes(item.id) && filedAnywhere.some((one) => one.itemId === item.id));
    const answer = whatLettingGoDoes(
      { panelId: carried === null ? null : panelLiftedFrom(carried), arriving: comingFromAPanel },
      { kind: 'panel', panelId: panel.id, addRefused: addGreyedFor(data, coming, panel.id) !== null },
      keysOf(event),
    );
    sayWhatLettingGoDoes(answer.label, event);
  };

  const overColumn = (column: DueColumn<Item>, event: React.DragEvent<HTMLElement>) => {
    if (!isRows(event)) return;
    const coming = arriving(carriedNow());
    // A card of this board takes no drop in a column of its own board, and nothing else is on offer.
    if (coming.length === 0) {
      if (over === column.key) setOver(null);
      return;
    }
    event.preventDefault();
    // Not on to the Panel underneath, which would take a row as a Panel reordered.
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    sayWhatLettingGoDoesOn(coming, event);
    if (over !== column.key) setOver(column.key);
  };

  /** A row from the Inbox or another Panel let go on a column: filed on the Panel as a list files it, and it lands where its date puts it. */
  const dropOn = (event: React.DragEvent<HTMLElement>) => {
    setOver(null);
    if (!isRows(event)) return;
    const itemId = event.dataTransfer.getData(ITEM_BEING_DRAGGED);
    if (!itemId) return;
    const liftedFrom = parentLiftedFrom(itemId);
    // Read before the drop ends the drag: what is still picked when let go, not what was picked up.
    const selection = selectionCarried();
    const carrying = selection?.ids.includes(itemId) ? selection : null;
    const picked = carrying ? pickedNow(carrying.scope) : null;
    const ids = carrying ? carrying.ids.filter((id) => picked!.has(id)) : [itemId];
    const across = selectionCarriedAcross() !== null;
    const keys = keysOf(event);
    // Where the row dragged is picked, read before anything is filed: it is picked where it lands.
    const wasIn = scopeHolding(itemId);
    const coming = arriving(ids);
    // Nothing of another list is here: a card of this board let go on a column changes nothing in this view.
    if (coming.length === 0) return;
    landItem();
    event.preventDefault();
    event.stopPropagation();
    const outOf = leavesOf(coming, liftedFrom !== null ? { id: itemId, parent: liftedFrom } : null);
    void drops.current
      ?.dropOnto(coming, panel.id, {
        at: 0,
        keys,
        // The one row dragged lands picked; a selection's rows go as they did.
        ...(!carrying && coming.length === 1 ? { landed: { wasIn } } : {}),
        ...(carrying ? { scope: carrying.scope } : {}),
        ...(outOf.size > 0 ? { outOf } : {}),
      })
      .finally(() => {
        // A selection that crossed to this Dashboard is over once it is answered ("Keep a dragged selection across the Dashboard switch its drag makes", issue 1218).
        if (across && carrying) endSelection(carrying.scope);
      });
  };

  const leaveColumn = (column: DueColumn<Item>, event: React.DragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((now) => (now === column.key ? null : now));
  };

  /** A column's cards, the same wide and one at a time. */
  const cardsOf = (column: DueColumn<Item>, rowFor: (item: Item, headed?: boolean) => React.ReactNode) => (
    <ul data-cards className={`flex min-h-0 flex-1 flex-col overflow-y-auto p-0.5 ${onAPhone ? 'gap-2.5' : 'gap-2'}`}>
      {column.cards.map((item) => (
        <li key={item.id} data-card={item.id} className={`overflow-hidden bg-surface shadow-sm ring-1 ring-shade/10 ${onAPhone ? 'rounded-lg' : 'rounded-md'}`}>
          <ul role="list">{rowFor(item)}</ul>
        </li>
      ))}
      {column.cards.length === 0 && (
        <li className="rounded-md border-[1.5px] border-dashed border-shade/25 px-2 py-3.5 text-center text-xs text-ink-faint">
          {column.key === 'overdue' ? 'Nothing overdue' : oneAtATime ? 'Nothing here' : 'Drop an item here'}
        </li>
      )}
    </ul>
  );

  return (
    <div ref={measure} className="h-full min-h-0 [&_[data-due]]:hidden">
      <ItemList
        workspaceId={workspaceId}
        items={columns.flatMap((one) => one.cards)}
        openDashboardId={panel.dashboardId}
        panelId={panel.id}
        gathered={gathered}
        hidden={hidden}
        sorted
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
            <div role="group" aria-label={`${panel.name} as a board by due date`} data-board={panel.id} data-due-board data-one-column {...nests} className="flex h-full min-h-40 flex-col">
              <div
                ref={tabs}
                role="tablist"
                aria-label="Due dates"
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
                      onDragOver={(event) => overColumn(column, event)}
                      onDragLeave={(event) => leaveColumn(column, event)}
                      onDrop={(event) => dropOn(event)}
                      className={`-mb-px shrink-0 whitespace-nowrap border-b-2 font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                        onAPhone ? 'min-h-11 px-2.5 py-2.5 text-sm' : 'px-2 py-1.5 text-xs'
                      } ${
                        on
                          ? 'border-accent font-semibold text-accent-deep'
                          : column.key === 'overdue' && column.cards.length > 0
                            ? 'border-transparent text-over-ink'
                            : 'border-transparent text-ink-soft hover:text-ink'
                      } ${over === column.key ? 'bg-accent-tint outline-2 -outline-offset-2 outline-dashed outline-accent' : ''}`}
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
                onDragLeave={(event) => leaveColumn(active, event)}
                onDrop={(event) => dropOn(event)}
                className={`relative flex min-h-0 flex-1 flex-col gap-2 ${onAPhone ? 'px-3 py-3.5' : 'p-3'} ${over === active.key ? 'outline-2 -outline-offset-2 outline-dashed outline-accent' : ''}`}
              >
                {cardsOf(active, rowFor)}
              </section>
            </div>
          ) : (
            <div
              role="group"
              aria-label={`${panel.name} as a board by due date`}
              data-board={panel.id}
              data-due-board
              {...nests}
              className="grid h-full min-h-40 items-stretch"
              style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`, gridTemplateRows: 'minmax(0, 1fr)', gap: GAP, padding: PADDING }}
            >
              {columns.map((column) => (
                <section
                  key={column.key}
                  aria-label={column.name}
                  data-column={column.key}
                  onDragOver={(event) => overColumn(column, event)}
                  onDragLeave={(event) => leaveColumn(column, event)}
                  onDrop={(event) => dropOn(event)}
                  className={`relative flex min-h-0 min-w-0 flex-col gap-2 rounded-sm ${over === column.key ? 'outline-2 outline-dashed outline-accent' : ''}`}
                >
                  <div className={column.key === 'overdue' && column.cards.length > 0 ? `${COLUMN_HEAD} !border-over/40 !text-over-ink` : COLUMN_HEAD}>
                    <h4 className="min-w-0 truncate">{column.name}</h4>
                    <span className="text-[11px] font-medium tracking-normal text-ink-faint">{column.cards.length}</span>
                  </div>
                  {cardsOf(column, rowFor)}
                </section>
              ))}
            </div>
          );
        }}
      />
    </div>
  );
}
