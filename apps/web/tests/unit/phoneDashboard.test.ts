import { describe, expect, it } from 'vitest';
import type { Item } from '@cockpit/shared';
import { cardsLabel, listSummary, panelCardFacts } from '../../src/phoneDashboard';

/**
 * F1: what a phone's Panel card says of its Panel ("Phone shell: Panel cards
 * that open a Panel full screen", issue 2329), a pure summary of the rows the
 * Panel shows. Where the cards sit, what a tap does and the stepping between
 * Panels are tests/e2e/phone-shell.test.ts.
 */

const NOW = Date.parse('2026-12-15T12:00:00Z');
const item = (title: string, dueDate: string | null) => ({ id: title, title, dueDate }) as Item;

describe('Phone shell', () => {
  describe('a Panel’s card counts exactly the Items the Panel shows, says how many are late and later, and names its first Item', () => {
    it('reads the count, the later count, a late count and the first Item’s label', () => {
      const rows = [item('  Pay   rent ', '2026-12-10'), item('Call Ada', '2026-12-20'), item('Plan', null)];

      expect(panelCardFacts(rows, 1, null, NOW)).toEqual({ count: 3, later: 1, late: 1, first: 'Pay rent', cards: null });
    });

    it('counts an Item due today as not late', () => {
      expect(panelCardFacts([item('Today', '2026-12-15')], 0, null, NOW).late).toBe(0);
    });

    it('reads 0, no late and no first Item where the Panel shows none', () => {
      expect(panelCardFacts([], 0, null, NOW)).toEqual({ count: 0, later: 0, late: 0, first: null, cards: null });
    });

    it('carries a whiteboard’s card count and words it as cards', () => {
      expect(panelCardFacts([], 0, 4, NOW).cards).toBe(4);
      expect(cardsLabel(4)).toBe('4 cards');
      expect(cardsLabel(1)).toBe('1 card');
    });

    it('counts only the rows it is given, so an Item a Dashboard filter hid is not counted', () => {
      const all = [item('Kept', '2026-12-01'), item('Hidden by the filter', '2026-12-01')];

      expect(panelCardFacts(all.slice(0, 1), 0, null, NOW)).toMatchObject({ count: 1, late: 1, first: 'Kept' });
    });
  });

  describe('the line above the cards sums the Panels', () => {
    it('reads Panels, items and late, leaving late out where none is', () => {
      const one = panelCardFacts([item('A', '2026-12-01'), item('B', null)], 0, null, NOW);
      const two = panelCardFacts([item('C', null)], 0, null, NOW);

      expect(listSummary([one, two])).toBe('2 Panels · 3 items · 1 late');
      expect(listSummary([two])).toBe('1 Panel · 1 item');
    });
  });
});
