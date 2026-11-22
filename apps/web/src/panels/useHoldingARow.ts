import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { heldRow, scrolledToHold, type RowOnScreen } from './holding';

const SCROLLER = '[data-drag-scroll="dashboard"]';
const WIDTH_TOLERANCE = 0.5;

interface Seen {
  rows: (RowOnScreen & { panelId: string })[];
  scrollTop: number;
  /**
   * The Item open when this was seen: a Close is a width change, so it is
   * what the form had open that the hold is for, the page having been noted
   * before the form went and not again until the Panels were redrawn.
   */
  openId: string | null;
}

/**
 * Holds a row at the same height on screen as the Dashboard's width changes
 * ("Keep the row you were looking at where it is when the Dashboard's width
 * changes", issue 1923): the open Item's, else the one picked, else the
 * topmost, by `panels/holding.ts`.
 *
 * **Every width change arrives as one: the board's measured width**
 * (`useMeasuredWidth`), whatever caused it - the docked form, the Inbox, the
 * Go to panel column, the window. A browser tells that width after laying the
 * page out but before React has rewrapped the Panels, so where the row was is
 * only known from before: it is noted from the page whenever the Panels are
 * drawn for the width the board has (after a draw, and as the Dashboard
 * scrolls), and never while the board is already narrower or wider than the
 * Panels were drawn for, since that layout is neither the old nor the new.
 */
export function useHoldingARow({
  board,
  width,
  openId,
  picked,
  lastPicked,
}: {
  board: React.RefObject<HTMLElement | null>;
  width: number | null;
  openId: string | null;
  picked: ReadonlySet<string>;
  lastPicked: string | null;
}) {
  const seen = useRef<Seen | null>(null);
  const was = useRef<number | null>(null);
  const touched = useRef<string | null>(null);
  const latest = useRef({ openId, picked, lastPicked });
  latest.current = { openId, picked, lastPicked };

  const scroller = () => board.current?.closest<HTMLElement>(SCROLLER) ?? null;
  const rowKey = (row: Element) =>
    `${row.closest('[data-panel-cell]')?.getAttribute('data-panel-cell') ?? ''}|${(row as HTMLElement).dataset.itemId ?? ''}`;

  /** The rows on screen, read off the page as it is drawn now. */
  const rowsOnScreen = (): Seen['rows'] => {
    const view = scroller()?.getBoundingClientRect();
    if (!view || !board.current) return [];
    const rows: Seen['rows'] = [];
    for (const cell of board.current.querySelectorAll<HTMLElement>('[data-panel-cell]')) {
      const box = cell.getBoundingClientRect();
      const top = Math.max(box.top, view.top);
      const bottom = Math.min(box.bottom, view.bottom);
      if (bottom <= top) continue;
      for (const row of cell.querySelectorAll<HTMLElement>('[data-item-id]')) {
        const at = row.getBoundingClientRect();
        if (at.bottom <= top || at.top >= bottom || at.height === 0) continue;
        const itemId = row.dataset.itemId!;
        rows.push({ key: rowKey(row), itemId, top: at.top, left: at.left, panelId: cell.dataset.panelCell ?? '' });
      }
    }
    return rows;
  };

  const note = (known: number | null) => {
    const element = board.current;
    const now = scroller();
    // Not while the board is a different width from the one the Panels were drawn for.
    if (!element || !now || known === null || Math.abs(element.getBoundingClientRect().width - known) > WIDTH_TOLERANCE) return;
    seen.current = { rows: rowsOnScreen(), scrollTop: now.scrollTop, openId: latest.current.openId };
  };

  const widthNow = useRef(width);
  widthNow.current = width;

  // Which row the pointer or the keyboard last touched: of an Item on two Panels, the one it was opened from.
  const touch = useCallback((target: EventTarget | null) => {
    const row = target instanceof Element ? target.closest('li[data-item-id]') : null;
    if (row) touched.current = rowKey(row);
  }, []);

  useEffect(() => {
    const element = board.current;
    const box = scroller();
    if (!element || !box) return;
    const down = (event: Event) => touch(event.target);
    element.addEventListener('pointerdown', down, true);
    element.addEventListener('focusin', down, true);
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        note(widthNow.current);
      });
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      element.removeEventListener('pointerdown', down, true);
      element.removeEventListener('focusin', down, true);
      box.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const before = was.current;
    was.current = width;
    const box = scroller();
    const old = seen.current;
    if (box && old && before !== null && width !== null && Math.abs(width - before) > WIDTH_TOLERANCE) {
      const rows = old.rows;
      const held = heldRow({
        rows,
        openId: openId ?? old.openId,
        touched: touched.current,
        picked: latest.current.picked,
        lastPicked: latest.current.lastPicked,
      });
      if (held) {
        const row = rows.find((one) => one.key === held.key);
        const element = row
          ? board.current?.querySelector<HTMLElement>(`[data-panel-cell="${row.panelId}"] [data-item-id="${held.itemId}"]`)
          : null;
        box.scrollTop = scrolledToHold({
          wanted: held.top,
          now: element ? element.getBoundingClientRect().top : null,
          scrollTop: box.scrollTop,
          maxScrollTop: box.scrollHeight - box.clientHeight,
        });
      }
    }
    note(width);
  });
}
