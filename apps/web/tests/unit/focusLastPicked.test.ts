import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dashboardScope, endSelection, pickAlone, updateSelection } from '../../src/selection';
import { firstInReadingOrder, focusLastPicked, lastPickedItem } from '../../src/focusLastPicked';

/**
 * F1: after a view changes, keyboard focus is on the last picked Item, at its first
 * row or card in reading order ("Whiteboard: an Item picked on a Panel isn't marked
 * on the whiteboard and opening or closing the board drops the pick: keep it picked
 * and focused across both", issue 2025). Which Item and which place is decided
 * away from the page; that the screen scrolls, and where rows really sit, only a
 * browser shows (tests/e2e/whiteboard-selection.test.ts).
 */

const TODAY = dashboardScope('today');

describe('Selection', () => {
  describe('after a view changes, focus is on the last picked Item, at its first row or card in reading order', () => {
    it.each([
      { situation: 'one picked', picked: ['a'], last: 'a' },
      { situation: 'several picked, the last one picked', picked: ['a', 'b', 'c'], last: 'c' },
      { situation: 'nothing picked', picked: [], last: null },
    ])('takes the Item $last with $situation', ({ picked, last }) => {
      expect(lastPickedItem({ picked: new Set(picked), reachingFrom: picked.at(-1) ?? null })).toBe(last);
    });

    it('takes the Item a shift-click reaches back from while there is one, and the last picked once there is none', () => {
      expect(lastPickedItem({ picked: new Set(['a', 'b', 'c']), reachingFrom: 'b' })).toBe('b');
      expect(lastPickedItem({ picked: new Set(['a', 'b', 'c']), reachingFrom: null })).toBe('c');
    });

    it.each([
      { situation: 'two places in one row of Panels, the left one first', places: [{ at: 'right', top: 100, left: 400 }, { at: 'left', top: 100, left: 20 }], first: 'left' },
      { situation: 'a row above another, whatever is to its left', places: [{ at: 'below', top: 500, left: 20 }, { at: 'above', top: 100, left: 400 }], first: 'above' },
      { situation: 'tops a pixel apart, which are one row', places: [{ at: 'right', top: 100, left: 400 }, { at: 'left', top: 101, left: 20 }], first: 'left' },
      { situation: 'one place', places: [{ at: 'only', top: 5, left: 5 }], first: 'only' },
    ])('puts the first place of $situation first', ({ places, first }) => {
      expect(firstInReadingOrder(places)?.at).toBe(first);
    });

    it('finds no place where none is drawn', () => {
      expect(firstInReadingOrder([])).toBeUndefined();
    });
  });

  describe('focus lands on the last picked Item’s row, scrolled into view only where it is off screen', () => {
    let page: HTMLElement;
    let scrolled: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      vi.useFakeTimers();
      scrolled = vi.fn();
      page = document.body.appendChild(document.createElement('div'));
      HTMLElement.prototype.scrollIntoView = scrolled as never;
    });
    afterEach(() => {
      vi.useRealTimers();
      endSelection();
      page.remove();
    });

    /** Panels drawn as cells at given places, each holding rows of Items; every row and cell takes a size so it counts as drawn. */
    function draw(cells: { id: string; top: number; left: number; rows: string[] }[]) {
      page.innerHTML = cells
        .map(
          (cell) =>
            `<section data-panel-cell="${cell.id}" data-top="${cell.top}" data-left="${cell.left}">${cell.rows.map((id) => `<ul><li data-item-row data-item-id="${id}" tabindex="-1">${id} in ${cell.id}</li></ul>`).join('')}</section>`,
        )
        .join('');
      const sized = (element: Element) => {
        const cell = element.closest('[data-panel-cell]') as HTMLElement | null;
        return { top: Number(cell?.dataset.top ?? 0), left: Number(cell?.dataset.left ?? 0), width: 100, height: 20 } as DOMRect;
      };
      for (const element of page.querySelectorAll('section, li')) element.getBoundingClientRect = () => sized(element);
    }
    const focused = () => (document.activeElement as HTMLElement | null)?.textContent ?? null;

    it('focuses the row on the Panel first in reading order when the Item is on two Panels', async () => {
      draw([
        { id: 'lower', top: 400, left: 20, rows: ['x', 'ferry'] },
        { id: 'right', top: 10, left: 500, rows: ['ferry'] },
        { id: 'left', top: 10, left: 20, rows: ['ferry'] },
      ]);
      pickAlone(TODAY, 'ferry');

      focusLastPicked(TODAY, page);
      await vi.advanceTimersByTimeAsync(50);

      expect(focused()).toBe('ferry in left');
      expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
    });

    it('takes the last picked of several, leaving all of them picked', async () => {
      draw([{ id: 'one', top: 10, left: 20, rows: ['ferry', 'storm', 'harbour'] }]);
      updateSelection(TODAY, () => ({ picked: new Set(['ferry', 'storm', 'harbour']), reachingFrom: 'harbour' }));

      focusLastPicked(TODAY, page);
      await vi.advanceTimersByTimeAsync(50);

      expect(focused()).toBe('harbour in one');
    });

    it('leaves focus alone where the view does not draw the Item, which stays picked', async () => {
      draw([{ id: 'one', top: 10, left: 20, rows: ['storm'] }]);
      const was = page.appendChild(document.createElement('button'));
      was.focus();
      pickAlone(TODAY, 'ferry');

      focusLastPicked(TODAY, page);
      await vi.advanceTimersByTimeAsync(1000);

      expect(document.activeElement).toBe(was);
    });

    it('leaves focus alone where the person has moved it somewhere of their own meanwhile', async () => {
      draw([{ id: 'one', top: 10, left: 20, rows: ['ferry'] }]);
      pickAlone(TODAY, 'ferry');
      const stop = focusLastPicked(TODAY, page);
      const theirs = page.appendChild(document.createElement('input'));
      theirs.focus();

      await vi.advanceTimersByTimeAsync(50);
      stop();

      expect(document.activeElement).toBe(theirs);
    });

    it('waits for a view that draws its rows a moment after it changes', async () => {
      pickAlone(TODAY, 'ferry');
      focusLastPicked(TODAY, page);
      await vi.advanceTimersByTimeAsync(50);
      draw([{ id: 'one', top: 10, left: 20, rows: ['ferry'] }]);

      await vi.advanceTimersByTimeAsync(100);

      expect(focused()).toBe('ferry in one');
    });
  });
});
