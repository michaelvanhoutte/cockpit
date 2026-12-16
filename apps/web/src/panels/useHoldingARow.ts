import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useDockedItem } from '../itemForm';
import { selectionNow } from '../selection';
import { takeGoing } from './goingTo';
import { heldRow, scrolledToHold, type RowOnScreen } from './holding';

const WIDTH_TOLERANCE = 0.5;
/** How long a hold is kept right after a width change, for what is drawn a render later (Panels split into columns). */
const SETTLE_FRAMES = 60;
const STILL_FRAMES = 8;
/** Rows are noted at most this often as the board changes under them, so a drag or a menu costs a few measurements, not one a frame. */
const NOTE_EVERY_MS = 100;
/** A scroll within this of the one the hold set is the hold's own, the page rounding it. */
const SCROLL_TOLERANCE = 1;

interface Seen {
  rows: (RowOnScreen & { panelId: string })[];
  /**
   * The Item open when this was seen: a Close is a width change, so it is
   * what the form had open that the hold is for, the page having been noted
   * before the form went and not again until the Panels were redrawn.
   */
  openId: string | null;
}

/** The nearest box the board is scrolled in: the Dashboard's, or the Panels' pane beside a whiteboard. */
function scrollerOf(board: HTMLElement | null): HTMLElement | null {
  for (let at = board?.parentElement ?? null; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === 'auto' || overflowY === 'scroll') return at;
  }
  return null;
}

const clips = (box: Element) => {
  const { overflowX, overflowY } = getComputedStyle(box);
  return [overflowX, overflowY].some((one) => one !== 'visible');
};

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
 * only known from before: it is noted from the page as the person scrolls, and
 * as they press or type (what changes a width is nearly always one of those),
 * and whenever the Panels are drawn for a new width; never while the board is
 * already narrower or wider than the Panels were drawn for, since that layout
 * is neither the old nor the new.
 *
 * **Held for a moment after**, because a Panel split into columns measures its
 * own width and deals its rows again a render later: the row is put back
 * until it has stood still for a few frames, or the person scrolls.
 *
 * **Not for going to a result** (`goingTo.ts`): its width change is the column hiding,
 * and the scroll going asks for is aimed at instead, as the Panels settle.
 *
 * A component drawing nothing, so what it reads - the open Item - re-renders
 * this alone; the selection is read when a width changes, not subscribed to.
 */
export const HoldingARow = memo(function HoldingARow({
  board,
  width,
  scope,
}: {
  board: RefObject<HTMLElement | null>;
  width: number | null;
  scope: string;
}) {
  const openId = useDockedItem().openId;
  const seen = useRef<Seen | null>(null);
  const was = useRef<number | null>(null);
  const touched = useRef<string | null>(null);
  /** Which hold is on, 0 for none; `holds` only ever counts up, so a frame queued by one hold never answers to the next. */
  const settling = useRef(0);
  const holds = useRef(0);
  const anchorWas = useRef<string | null>(null);
  const latest = useRef({ openId, width, scope });
  latest.current = { openId, width, scope };

  const rowKey = (row: Element) =>
    `${row.closest('[data-panel-cell]')?.getAttribute('data-panel-cell') ?? ''}|${(row as HTMLElement).dataset.itemId ?? ''}`;
  const find = (panelId: string, itemId: string) =>
    board.current?.querySelector<HTMLElement>(`[data-panel-cell="${panelId}"] [data-item-id="${itemId}"]`) ?? null;

  /** The rows on screen: inside the Dashboard's view below its sticky bar, and inside whatever box clips them. */
  const rowsOnScreen = (): Seen['rows'] => {
    const element = board.current;
    const scroller = scrollerOf(element);
    if (!element || !scroller) return [];
    const view = scroller.getBoundingClientRect();
    const bar = element.querySelector<HTMLElement>(':scope > .sticky.top-0');
    const viewTop = Math.max(view.top, bar ? bar.getBoundingClientRect().bottom : view.top);
    const clipped = new Map<Element, DOMRect | null>();
    const clipOf = (box: Element) => {
      if (!clipped.has(box)) clipped.set(box, clips(box) ? box.getBoundingClientRect() : null);
      return clipped.get(box)!;
    };
    const rows: Seen['rows'] = [];
    for (const row of element.querySelectorAll<HTMLElement>('[data-panel-cell] [data-item-id]')) {
      const at = row.getBoundingClientRect();
      if (at.height === 0) continue;
      let top = Math.max(viewTop, at.top);
      let bottom = Math.min(view.bottom, at.bottom);
      let left = at.left;
      let right = at.right;
      const cell = row.closest('[data-panel-cell]')!;
      for (let box = row.parentElement; box && box !== element; box = box.parentElement) {
        const rect = clipOf(box);
        if (rect) {
          top = Math.max(top, rect.top);
          bottom = Math.min(bottom, rect.bottom);
          left = Math.max(left, rect.left);
          right = Math.min(right, rect.right);
        }
        if (box === cell) break;
      }
      if (bottom <= top || right <= left) continue;
      rows.push({
        key: rowKey(row),
        itemId: row.dataset.itemId!,
        top: at.top,
        left: at.left,
        panelId: cell.getAttribute('data-panel-cell') ?? '',
      });
    }
    return rows;
  };

  /** The width the board's own content has, the box a resize observer reports. */
  const contentWidth = (element: HTMLElement) => {
    const style = getComputedStyle(element);
    const sides = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'] as const;
    return element.getBoundingClientRect().width - sides.reduce((sum, side) => sum + (parseFloat(style[side]) || 0), 0);
  };

  const note = () => {
    const element = board.current;
    const known = latest.current.width;
    // Not while the board is a different width from the one the Panels were drawn for.
    if (!element || known === null || Math.abs(contentWidth(element) - known) > WIDTH_TOLERANCE) return;
    seen.current = { rows: rowsOnScreen(), openId: latest.current.openId };
  };

  useEffect(() => {
    const element = board.current;
    const box = scrollerOf(element);
    if (!element || !box) return;
    // Typing costs nothing: no row moves, and a field is the one thing pressed all the time.
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement && target.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
    // Which row the pointer or the keyboard last touched: of an Item on two Panels, the one it was opened from.
    const touch = (event: Event) => {
      const row = event.target instanceof Element ? event.target.closest('li[data-item-id]') : null;
      if (row) touched.current = rowKey(row);
      // What is about to change a width is a press or a key: note the page as it is before it does.
      if (!typing(event.target)) note();
    };
    const key = (event: KeyboardEvent) => {
      // A field's Escape or Enter can close or open a form; the rest of what is typed moves nothing.
      if (!typing(event.target) || event.key === 'Escape' || event.key === 'Enter') note();
    };
    // The person taking the scroll back ends a hold.
    const takeBack = () => {
      settling.current = 0;
    };
    const taking = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    document.addEventListener('pointerdown', touch, true);
    document.addEventListener('focusin', touch, true);
    document.addEventListener('keydown', key, true);
    for (const kind of taking) document.addEventListener(kind, takeBack, { capture: true, passive: true });
    // Rows arriving or moving without a scroll, press or key (a live update, a Panel folded) are noted
    // soon after, so a resize after them holds the right height.
    let timer: number | undefined;
    const soon = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        note();
      }, NOTE_EVERY_MS);
    };
    // Captured, so a Panel's own list scrolling is heard as well: its rows are on screen differently.
    box.addEventListener('scroll', soon, { capture: true, passive: true });
    const changes = new MutationObserver(soon);
    changes.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'style', 'class'],
    });
    return () => {
      document.removeEventListener('pointerdown', touch, true);
      document.removeEventListener('focusin', touch, true);
      document.removeEventListener('keydown', key, true);
      for (const kind of taking) document.removeEventListener(kind, takeBack, true);
      box.removeEventListener('scroll', soon, true);
      changes.disconnect();
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width === null]);

  useLayoutEffect(() => {
    const before = was.current;
    was.current = width;
    const box = scrollerOf(board.current);
    const old = seen.current;
    const changed = before !== null && width !== null && Math.abs(width - before) > WIDTH_TOLERANCE;
    // Going to a result, whose width change this is, decides the scroll instead (`goingTo.ts`).
    const going = changed || before === null ? takeGoing() : undefined;
    if (box && changed && (old || going)) {
      // Chosen again as the Panels settle: the open Item is told a moment after the width is.
      const choose = () => {
        if (!old) return null;
        const { picked, reachingFrom } = selectionNow(scope);
        const held = heldRow({
          rows: old.rows,
          openId: latest.current.openId ?? old.openId,
          touched: touched.current,
          picked,
          lastPicked: reachingFrom,
        });
        return held && old.rows.find((one) => one.key === held.key) ? held : null;
      };
      const maxScroll = () => box.scrollHeight - box.clientHeight;
      // Where the scroll is expected to be: what the hold set, lowered only as the page's own height takes it back.
      let expected = box.scrollTop;
      /** Scrolls to put the held row back; true where it is already where it was, or as near as the page lets it be. */
      const put = (held: RowOnScreen & { panelId?: string }): boolean => {
        const row = old!.rows.find((one) => one.key === held.key)!;
        const element = find(row.panelId, held.itemId);
        const target = scrolledToHold({
          wanted: held.top,
          now: element ? element.getBoundingClientRect().top : null,
          scrollTop: box.scrollTop,
          maxScrollTop: maxScroll(),
        });
        if (Math.abs(target - box.scrollTop) < 0.5) return true;
        box.scrollTop = target;
        expected = box.scrollTop;
        return false;
      };
      /** What puts the scroll right as the Panels settle, true where it was already right; null where nothing is to be held. */
      const step = (): (() => boolean) | null => {
        const aim = going?.aim;
        if (aim) {
          return () => {
            const moved = aim();
            expected = box.scrollTop;
            return !moved;
          };
        }
        if (going) return null;
        const held = choose();
        return held ? () => put(held) : null;
      };
      const first = step();
      if (first) {
        first();
        // Put back again for as long as the Panels are still dealing their rows.
        // The browser's own scroll anchoring would move the row too, so it is left out for the hold.
        if (anchorWas.current === null) anchorWas.current = box.style.overflowAnchor;
        box.style.overflowAnchor = 'none';
        const mine = ++holds.current;
        settling.current = mine;
        let still = 0;
        let frames = 0;
        const again = () => {
          // Ended by the person, or by anything else that scrolled: a landing on a found row, a jump.
          // A scroll the page took back itself, its height having shrunk, is not.
          expected = Math.min(expected, maxScroll());
          const ours = settling.current === mine && Math.abs(box.scrollTop - expected) <= SCROLL_TOLERANCE;
          const next = ours && ++frames <= SETTLE_FRAMES ? step() : null;
          if (next) still = next() ? still + 1 : 0;
          if (next && still < STILL_FRAMES) {
            requestAnimationFrame(again);
            return;
          }
          if (settling.current === mine) settling.current = 0;
          // Given back by the last hold standing, not by one a newer hold has taken over from.
          if (settling.current === 0 && anchorWas.current !== null) {
            box.style.overflowAnchor = anchorWas.current;
            anchorWas.current = null;
          }
          note();
        };
        requestAnimationFrame(again);
      }
    }
    note();
    // Once per width, per Item opened or closed and per Dashboard; the helpers read refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, openId, scope]);
  return null;
});
