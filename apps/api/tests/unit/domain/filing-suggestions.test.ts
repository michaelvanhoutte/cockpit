import { describe, expect, it } from 'vitest';
import { nearestOpenItems, OPEN_ITEMS_READ } from '../../../src/domain/filing-suggestions.js';

/**
 * L1: which open Items a suggestion call reads beside a waiting note is a
 * pure choice over meanings (vectors) and times. That the store reads only
 * those, from a real query, is `filing-suggestions.test.ts` in the integration
 * tier.
 */

const NOTE = [1, 0, 0];
const at = (minute: number) => `2026-10-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
/** An Item whose meaning is `degrees` away from the note's, changed at `minute`. */
const item = (id: string, degrees: number | null, minute = 0) => ({
  id,
  updatedAt: at(minute),
  reading: degrees === null ? null : [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0],
});
const degreesOf = (one: { reading: number[] | null }) => Math.round((Math.acos(one.reading![0]!) * 180) / Math.PI);

describe('Triage', () => {
  describe('a waiting note is compared with the open Items nearest it in meaning, and with the newest where meanings are missing', () => {
    it('sends the forty nearest of three hundred, nearest first', () => {
      const three = Array.from({ length: 300 }, (_, n) => item(`item-${String(n).padStart(3, '0')}`, (n * 7) % 180, n % 60));
      const nearest = nearestOpenItems(NOTE, three);

      expect(OPEN_ITEMS_READ).toBe(40);
      expect(nearest).toHaveLength(40);
      const degrees = nearest.map(degreesOf);
      expect(degrees).toEqual([...degrees].sort((a, b) => a - b));
      // Nothing left out is nearer than the farthest sent.
      const sent = new Set(nearest.map((one) => one.id));
      for (const one of three) if (!sent.has(one.id)) expect(degreesOf(one)).toBeGreaterThanOrEqual(Math.max(...degrees));
    });

    it('sends all of them where there are fewer than forty', () => {
      expect(nearestOpenItems(NOTE, [item('a', 90), item('b', 10), item('c', 45)]).map((one) => one.id)).toEqual(['b', 'c', 'a']);
    });

    it.each([
      { situation: 'the note has no meaning yet', note: null, items: [item('old', 5, 1), item('new', 80, 9), item('mid', 40, 5)] },
      { situation: 'none of the Items has one', note: NOTE, items: [item('old', null, 1), item('new', null, 9), item('mid', null, 5)] },
    ])('sends the most recently changed, newest first, when $situation', ({ note, items }) => {
      expect(nearestOpenItems(note, items).map((one) => one.id)).toEqual(['new', 'mid', 'old']);
    });

    it('ranks an Item with no meaning after every one that has, however new it is', () => {
      const nearest = nearestOpenItems(NOTE, [item('fresh', null, 59), item('far', 170, 0), item('near', 5, 0)]);

      expect(nearest.map((one) => one.id)).toEqual(['near', 'far', 'fresh']);
    });

    it('answers the same for the same Workspace when two are equally near and equally new', () => {
      expect(nearestOpenItems(NOTE, [item('b', 30), item('a', 30)]).map((one) => one.id)).toEqual(['a', 'b']);
    });
  });
});
