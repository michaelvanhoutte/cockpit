import { useEffect } from 'react';
import { ITEM_BEING_DRAGGED } from './dropAt';

/**
 * Scrolling while dragging ("Scroll the dashboard or a panel while dragging near
 * its edge", issue 524).
 *
 * **A drag reaches only what is already on screen unless something scrolls
 * for it.** Dragging a panel by its header is a pointer gesture the browser
 * never auto-scrolls, and a native item drag scrolls the container under it in
 * some browsers and not in others, so the shell does it for both.
 *
 * **The two decisions are pure, for the reason the swipe's is** (swipe.ts):
 * jsdom scrolls nothing, so `scrollSpeed` and `boxToScroll` take pointer
 * position, box geometry and the box that was scrolling last, and the loop that
 * applies them is the browser walk's (tests/e2e/filing.test.ts).
 */

/** A scrollable box as it is on the page right now. */
export interface ScrollBox {
  id: string;
  /** A panel's own list, or the dashboard the panels are drawn in. */
  kind: 'dashboard' | 'panel';
  left: number;
  right: number;
  top: number;
  bottom: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  /** How many scrollable boxes this one sits inside: a board column in a Panel's body is one deeper than the body. */
  depth?: number;
}

/** How far in from a box's edge a drag starts scrolling it. */
export const BAND_PX = 64;

/**
 * The slowest and the fastest a box scrolls, in pixels per second — not per
 * frame, so a 120Hz screen scrolls no faster than a 60Hz one.
 */
export const MIN_SPEED_PX_PER_SEC = 60;
export const MAX_SPEED_PX_PER_SEC = 480;

const eased = (fraction: number) =>
  MIN_SPEED_PX_PER_SEC + (MAX_SPEED_PX_PER_SEC - MIN_SPEED_PX_PER_SEC) * fraction ** 2;

/**
 * The band is a third of the box at most, so the top's and the bottom's never
 * meet in a box too short to have a middle.
 */
const bandOf = (box: ScrollBox) => Math.min(BAND_PX, (box.bottom - box.top) / 3);

/**
 * Pixels per second the pointer's height scrolls this box by: negative is up,
 * zero is not at all. Eases in from the inner side of the band as the pointer
 * goes further in, and is fastest at the edge.
 *
 * **The band is inside the edge, never past it**: above the dashboard is its
 * bar, where resting a drag on a tab switches dashboards, so a pointer past the
 * top edge is over something else and asks nothing of this box.
 */
export function scrollSpeed(y: number, box: ScrollBox): number {
  const band = bandOf(box);
  if (band <= 0 || y < box.top || y > box.bottom) return 0;
  const intoTop = box.top + band - y;
  const intoBottom = y - (box.bottom - band);
  if (intoTop > 0) {
    // Nothing above to reach.
    if (box.scrollTop <= 0) return 0;
    return -eased(intoTop / band);
  }
  if (intoBottom > 0) {
    // At its end, or nothing to scroll: a box whose content fits has no end to aim at.
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 1) return 0;
    return eased(intoBottom / band);
  }
  return 0;
}

/** Whether the pointer is in either band of the box, whether or not it can scroll. */
function inBand(point: { x: number; y: number }, box: ScrollBox): boolean {
  if (point.x < box.left || point.x >= box.right) return false;
  const band = bandOf(box);
  if (point.y < box.top || point.y > box.bottom) return false;
  return point.y < box.top + band || point.y > box.bottom - band;
}

/**
 * Which box scrolls, and how fast - one at a time.
 *
 * **A scrolling dashboard keeps scrolling until the pointer leaves its band**,
 * even where a panel with room of its own slides under the pointer: heading
 * for a panel further down scrolls the dashboard, and the panels sliding past
 * must not take over. **A scrolling panel that runs out of room hands the
 * scroll to the dashboard around it** instead of holding a pointer that can no
 * longer move it. To scroll a panel's own list, go into that panel and then to
 * its edge, before it runs out. Otherwise the innermost box that can scroll
 * where the pointer is wins, a panel's list before the dashboard around it.
 *
 * **A panel drag scrolls only the dashboard**, since nothing in a list is
 * aimed at. The Inbox is not a box at all, so its edges ask nothing of anyone:
 * it is sorted by age and has nowhere in it to aim.
 */
export function boxToScroll(
  point: { x: number; y: number },
  boxes: readonly ScrollBox[],
  scrollingLast: string | null,
  dragging: 'item' | 'panel',
): { id: string; speed: number } | null {
  const candidates = boxes.filter((box) => dragging === 'item' || box.kind === 'dashboard');
  const held = candidates.find((box) => box.id === scrollingLast);
  if (held && inBand(point, held)) {
    const speed = scrollSpeed(point.y, held);
    if (speed !== 0 || held.kind === 'dashboard') return { id: held.id, speed };
  }
  // Innermost first, by nesting rather than size: boxes that merely overlap keep their document order.
  const innermostFirst = [...candidates].sort((a, b) => (b.depth ?? 0) - (a.depth ?? 0));
  for (const kind of ['panel', 'dashboard'] as const) {
    for (const box of innermostFirst) {
      // Already known, above: a held box only reaches here out of band or exhausted, either way 0.
      if (box.id === held?.id) continue;
      if (box.kind !== kind || point.x < box.left || point.x >= box.right) continue;
      const speed = scrollSpeed(point.y, box);
      if (speed !== 0) return { id: box.id, speed };
    }
  }
  return null;
}

const SELECTOR = '[data-drag-scroll]';

const kind = (element: HTMLElement) =>
  element.getAttribute('data-drag-scroll') === 'dashboard' ? 'dashboard' : 'panel';

function depthOf(element: HTMLElement): number {
  let depth = 0;
  for (let up = element.parentElement?.closest(SELECTOR); up; up = up.parentElement?.closest(SELECTOR)) depth += 1;
  return depth;
}

function boxesOnScreen(): { element: HTMLElement; box: ScrollBox }[] {
  return [...document.querySelectorAll<HTMLElement>(SELECTOR)].map((element, index) => {
    const at = element.getBoundingClientRect();
    return {
      element,
      box: {
        id: `${kind(element)}-${index}`,
        kind: kind(element),
        left: at.left,
        right: at.right,
        top: at.top,
        bottom: at.bottom,
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        depth: depthOf(element),
      },
    };
  });
}

/** The most a frame's gap counts for, so a tab backgrounded mid-drag doesn't jump the full absence in one step. */
const MAX_FRAME_MS = 100;

/**
 * How far a box moves for one frame: `speedPxPerSec` is the rate from
 * `scrollSpeed`, `dtMs` the time since the previous frame, and `carry` the
 * fraction of a pixel left over from previous frames, since `scrollTop` only
 * takes whole pixels and a slow scroll's per-frame distance can be under one.
 */
export function scrollStep(
  speedPxPerSec: number,
  dtMs: number,
  carry: number,
): { pixels: number; carry: number } {
  const dt = Math.min(Math.max(dtMs, 0), MAX_FRAME_MS);
  const raw = carry + (speedPxPerSec * dt) / 1000;
  const pixels = Math.trunc(raw);
  return { pixels, carry: raw - pixels };
}

/**
 * Runs the scrolling for one drag, one step a frame, until the returned
 * function is called. `point` is where the pointer is now, or null before it
 * has moved; `afterScroll` is told when a box moved, for a drag whose drawing
 * follows the pointer and so would otherwise show the page as it was.
 */
export function scrollWhileDragging(options: {
  dragging: 'item' | 'panel';
  point: () => { x: number; y: number } | null;
  afterScroll?: () => void;
}): () => void {
  let frame = 0;
  let scrollingLast: string | null = null;
  let lastTime: number | null = null;
  let carry = 0;
  const step = (time: number) => {
    const point = options.point();
    const dtMs = lastTime === null ? 0 : time - lastTime;
    lastTime = time;
    if (point) {
      const found = boxesOnScreen();
      const chosen = boxToScroll(
        point,
        found.map((f) => f.box),
        scrollingLast,
        options.dragging,
      );
      if (chosen?.id !== scrollingLast) carry = 0;
      scrollingLast = chosen?.id ?? null;
      const target = chosen && found.find((f) => f.box.id === chosen.id);
      if (target && chosen.speed !== 0) {
        const { pixels, carry: nextCarry } = scrollStep(chosen.speed, dtMs, carry);
        carry = nextCarry;
        if (pixels !== 0) {
          const before = target.element.scrollTop;
          target.element.scrollTop = before + pixels;
          if (target.element.scrollTop !== before) options.afterScroll?.();
        }
      }
    }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

/**
 * Whether a native drag carrying these types scrolls the boxes it is held at
 * the edge of: an Item's. Pure, so it is provable without a browser -
 * Chromium scrolls a native drag itself, so a walk there passes whether or
 * not this says yes.
 */
export function scrollsForADragOf(types: readonly string[]): boolean {
  return types.includes(ITEM_BEING_DRAGGED);
}

/**
 * Scrolls for every item drag the shell sees. Native drags fire no pointer
 * events, so the pointer is followed through `dragover`, which the page fires
 * whether or not anything accepts the drop.
 */
export function useScrollWhileDraggingAnItem(): void {
  useEffect(() => {
    let point: { x: number; y: number } | null = null;
    let stop: (() => void) | null = null;
    const finish = () => {
      stop?.();
      stop = null;
      point = null;
    };
    const onStart = (event: DragEvent) => {
      if (!scrollsForADragOf(event.dataTransfer?.types ?? [])) return;
      finish();
      stop = scrollWhileDragging({ dragging: 'item', point: () => point });
    };
    const onOver = (event: DragEvent) => {
      point = { x: event.clientX, y: event.clientY };
    };
    document.addEventListener('dragstart', onStart);
    document.addEventListener('dragover', onOver, true);
    document.addEventListener('dragend', finish);
    document.addEventListener('drop', finish, true);
    // A native drag whose source was unmounted mid-drag (the drop moved the row)
    // never fires `dragend`; the first pointer event after it is the way to know.
    document.addEventListener('pointermove', finish, true);
    return () => {
      finish();
      document.removeEventListener('dragstart', onStart);
      document.removeEventListener('dragover', onOver, true);
      document.removeEventListener('dragend', finish);
      document.removeEventListener('drop', finish, true);
      document.removeEventListener('pointermove', finish, true);
    };
  }, []);
}
