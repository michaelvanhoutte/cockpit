import { describe, expect, it } from 'vitest';
import type { Filing, Item, Panel } from '@cockpit/shared';
import { categoryChoices } from '../../src/categories';

/**
 * F1: what the category picker offers is worked out from what the tab holds ("Item categories: an Item can't be given
 * a category", issue 1997), so it is decided here. That the form's chip and a row's menu show it is
 * tests/unit/components/ItemForm.test.tsx and tests/unit/components/ItemRow.test.tsx.
 */

const panel = (id: string, name: string) => ({ id, name }) as Panel;
const QUIZ = panel('p-quiz', 'Quiz');
const THUIS = panel('p-thuis', 'Thuis');
const KEUKEN = panel('p-keuken', 'Keuken');

/** An Item carrying a category, or none; only what the suggestions read. */
const item = (id: string, category: string | null) => ({ id, category }) as Item;
const filed = (itemId: string, panelId: string): Filing => ({ itemId, panelId, position: 0 });

/** The Quiz board: hagel is Natuur, four questions are Wiskunde; Keuken, a Panel hagel is not on, has Koken. */
const held = {
  panels: [QUIZ, THUIS, KEUKEN],
  items: [
    item('hagel', 'Natuur'),
    item('w1', 'Wiskunde'),
    item('w2', 'Wiskunde'),
    item('w3', 'wiskunde'),
    item('w4', ' Wiskunde '),
    item('none', null),
    item('soep', 'Koken'),
    item('lamp', 'Klussen'),
  ],
  filings: [
    filed('hagel', 'p-quiz'),
    filed('w1', 'p-quiz'),
    filed('w2', 'p-quiz'),
    filed('w3', 'p-quiz'),
    filed('w4', 'p-quiz'),
    filed('none', 'p-quiz'),
    filed('soep', 'p-keuken'),
    filed('lamp', 'p-thuis'),
  ],
};

describe('Item editing', () => {
  describe('the category picker suggests the categories used on this Item’s Panels, and narrows them as you type', () => {
    it.each([
      {
        situation: 'Items on Quiz carry Natuur (1) and Wiskunde (4), the last two spelled otherwise',
        on: held,
        typed: '',
        suggests: [
          { name: 'Natuur', count: 1 },
          { name: 'Wiskunde', count: 4 },
        ],
        offerNew: null,
      },
      {
        situation: 'the Item is on two Panels',
        on: { ...held, filings: [...held.filings, filed('hagel', 'p-thuis')] },
        typed: '',
        suggests: [
          { name: 'Klussen', count: 1 },
          { name: 'Natuur', count: 1 },
          { name: 'Wiskunde', count: 4 },
        ],
        offerNew: null,
      },
      {
        situation: 'typed “na”',
        on: held,
        typed: 'na',
        suggests: [{ name: 'Natuur', count: 1 }],
        offerNew: 'na',
      },
      {
        situation: 'typed “Natuur” exactly',
        on: held,
        typed: 'Natuur',
        suggests: [{ name: 'Natuur', count: 1 }],
        offerNew: null,
      },
      {
        situation: 'typed “natuur ” in other capitals and with a space',
        on: held,
        typed: 'natuur ',
        suggests: [{ name: 'Natuur', count: 1 }],
        offerNew: null,
      },
      {
        situation: 'no category in use anywhere',
        on: { ...held, items: held.items.map((one) => ({ ...one, category: null })) },
        typed: 'Muziek',
        suggests: [],
        offerNew: 'Muziek',
      },
    ])('$situation', ({ on, typed, suggests, offerNew }) => {
      const choices = categoryChoices(on, 'hagel', typed);

      expect(choices.suggestions).toEqual(suggests);
      expect(choices.offerNew).toBe(offerNew);
    });

    it('lists nothing used only on a Panel the Item is not on', () => {
      expect(categoryChoices(held, 'hagel', '').suggestions.map((one) => one.name)).not.toContain('Koken');
    });

    it('names the Panels the suggestions come from', () => {
      expect(categoryChoices({ ...held, filings: [...held.filings, filed('hagel', 'p-thuis')] }, 'hagel', '').panels).toEqual(['Quiz', 'Thuis']);
    });

    it.each([
      { situation: '40 characters', typed: 'x'.repeat(40), tooLong: false, offerNew: 'x'.repeat(40) },
      { situation: '41 characters', typed: 'x'.repeat(41), tooLong: true, offerNew: null },
    ])('offers $situation typed as new only within the limit', ({ typed, tooLong, offerNew }) => {
      const choices = categoryChoices(held, 'hagel', typed);

      expect(choices.tooLong).toBe(tooLong);
      expect(choices.offerNew).toBe(offerNew);
    });
  });
});
