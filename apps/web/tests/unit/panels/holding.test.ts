import { describe, expect, it } from 'vitest';
import { heldRow, scrolledToHold, type RowOnScreen } from '../../../src/panels/holding';

/**
 * L1: which row the Dashboard holds in place, and where it scrolls to hold it,
 * are a choice and arithmetic over measurements. That the page rewraps and
 * keeps the row where it was is the browser walk's (tests/e2e/panels.test.ts).
 */
const row = (itemId: string, top: number, left = 0, key = itemId): RowOnScreen => ({ key, itemId, top, left });
const nothing = { openId: null, touched: null, picked: new Set<string>(), lastPicked: null };

describe('Dashboards', () => {
  describe('when the Dashboard’s width changes, the held row stays at the same height on screen, as far as the Dashboard can scroll', () => {
    it.each([
      {
        situation: 'the row lands lower after the reflow',
        measured: { wanted: 300, now: 700, scrollTop: 400, maxScrollTop: 2000 },
        scrollTop: 800,
      },
      {
        situation: 'the row lands higher',
        measured: { wanted: 300, now: 100, scrollTop: 400, maxScrollTop: 2000 },
        scrollTop: 200,
      },
      {
        situation: 'the Dashboard cannot scroll far enough down (row near its foot)',
        measured: { wanted: 300, now: 900, scrollTop: 400, maxScrollTop: 700 },
        scrollTop: 700,
      },
      {
        situation: 'the Dashboard cannot scroll far enough up',
        measured: { wanted: 300, now: 50, scrollTop: 100, maxScrollTop: 2000 },
        scrollTop: 0,
      },
      {
        situation: 'the held row has gone',
        measured: { wanted: 300, now: null, scrollTop: 400, maxScrollTop: 2000 },
        scrollTop: 400,
      },
    ])('$situation', ({ measured, scrollTop }) => {
      expect(scrolledToHold(measured)).toBe(scrollTop);
    });
  });

  describe('the row held is the open Item’s, else the last picked, else the topmost on screen', () => {
    const rows = [row('a', 100), row('b', 200), row('c', 300), row('b', 500, 0, 'lower b')];
    it.each([
      {
        situation: 'an Item open in the form, its row on screen',
        given: { openId: 'c' },
        held: 'c',
      },
      {
        situation: 'the form just closed by Close or Escape (the Item that was open)',
        given: { openId: 'c', picked: new Set(['a']), lastPicked: 'a' },
        held: 'c',
      },
      {
        situation: 'the open Item on two Panels, opened from the lower row',
        given: { openId: 'b', touched: 'lower b' },
        held: 'lower b',
      },
      {
        situation: 'the open Item on two Panels, no row known to be opened from',
        given: { openId: 'b' },
        held: 'b',
      },
      {
        situation: 'J/K moved the form to the next Item',
        given: { openId: 'b', touched: 'a' },
        held: 'b',
      },
      {
        situation: 'the open Item’s row off screen (opened from Find item, the Inbox or a link), nothing picked',
        given: { openId: 'gone' },
        held: 'a',
      },
      {
        situation: 'the open Item’s row off screen, a row picked',
        given: { openId: 'gone', picked: new Set(['c']), lastPicked: 'c' },
        held: 'c',
      },
      {
        situation: 'three rows picked, the last-clicked on screen',
        given: { picked: new Set(['a', 'b', 'c']), lastPicked: 'c' },
        held: 'c',
      },
      {
        situation: 'three rows picked, the last-clicked off screen',
        given: { picked: new Set(['b', 'c', 'off']), lastPicked: 'off' },
        held: 'b',
      },
      {
        situation: 'nothing open or picked',
        given: {},
        held: 'a',
      },
    ])('$situation', ({ given, held }) => {
      const chosen = heldRow({ rows, ...nothing, ...given });
      expect(chosen?.key).toBe(held);
    });

    it('holds the topmost row on screen, the leftmost where two share a top', () => {
      expect(heldRow({ rows: [row('r', 100, 400), row('l', 100, 0), row('x', 50, 900)], ...nothing })?.itemId).toBe('x');
      expect(heldRow({ rows: [row('r', 100, 400), row('l', 100, 0)], ...nothing })?.itemId).toBe('l');
    });

    it('holds nothing on a Dashboard with no rows, leaving the scroll as it is', () => {
      expect(heldRow({ rows: [], ...nothing, openId: 'a', picked: new Set(['a']), lastPicked: 'a' })).toBeNull();
    });
  });
});
