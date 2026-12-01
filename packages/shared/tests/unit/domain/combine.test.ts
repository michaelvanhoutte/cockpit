import { describe, expect, it } from 'vitest';
import { descriptionFromAnyTab, itemFromASource, mergedTitle, newParentTitle, panelTheFirstIsOn, parentDescription, stitchedDescription, titleFromAnyTab } from '../../../src/domain/combine.js';
import { NAME_MAX_LENGTH, type Item } from '../../../src/domain/item.js';

/**
 * L1: what Combine works out before it sends one change ("Brainstorming:
 * related loose notes can't be brought together", issue 1826). What the dialog
 * does with it is apps/web/tests/unit/components/ItemList.test.tsx.
 */

const note = (title: string, over: Partial<Item> = {}): Item => ({ id: title, title, description: null, source: 'internal', ...over }) as Item;

describe('Triage', () => {
  describe('Combine writes the new Item\'s texts from the parts and what you add', () => {
    it('titles a Merge as the first Item, with no prefix and no count', () => {
      expect(mergedTitle([note('Storm scene')])).toBe('Storm scene');
      expect(mergedTitle([note('Storm scene'), note('Ferry'), note('Gulls')])).toBe('Storm scene');
    });

    it("shows a new parent the first Item's title, with no prefix and no count", () => {
      expect(newParentTitle([note('Storm scene'), note('Ferry')])).toBe('Storm scene');
    });

    it('keeps a title at the limit whole, with no prefix to cut it', () => {
      const title = 'x'.repeat(NAME_MAX_LENGTH);
      expect(mergedTitle([note(title), note('y')])).toBe(title);
      expect(newParentTitle([note(title), note('y')])).toBe(title);
    });

    it("keeps a Merge's title whole where it is longer than a name, and cuts a new parent's with an ellipsis", () => {
      const long = 'x'.repeat(150);
      expect(mergedTitle([note(long), note('y')])).toBe(long);
      const title = newParentTitle([note(long), note('y')]);
      expect(title).toHaveLength(NAME_MAX_LENGTH);
      expect(title.endsWith('…')).toBe(true);
    });

    it.each([
      { situation: 'with nothing added', note: '', expected: null },
      { situation: 'with only blanks added', note: ' \n ', expected: null },
      { situation: 'with your words added on one line', note: '  the\ncrossing ', expected: 'the crossing' },
    ])('gives a new parent $situation only what you added, or none', ({ note: added, expected }) => {
      expect(parentDescription(added)).toBe(expected);
    });

    it("stitches a Merge from your words, the first Item's description, then each other part's words with its title where it has a description", () => {
      const parts = [note('A', { description: 'About A' }), note('B', { description: 'About B' }), note('C')];
      expect(stitchedDescription(parts, 'Chapter 3')).toBe('Chapter 3\n\nAbout A\n\nB: About B\n\nC');
    });

    it("stitches the others' words alone where the first Item has no description", () => {
      expect(stitchedDescription([note('Make dentist appointment'), note('B', { description: 'Use the Ghent dentist' })], '')).toBe('B: Use the Ghent dentist');
    });

    it('adds no title to a description that opens with it, whatever its newlines, Markdown or case', () => {
      const first = note('A', { description: 'About A' });
      expect(stitchedDescription([first, note('Buy milk and eggs', { description: 'buy milk\nand eggs, two litres' })], '')).toBe('About A\n\nbuy milk\nand eggs, two litres');
      expect(stitchedDescription([first, note('Buy milk', { description: '**Buy milk** today' })], '')).toBe('About A\n\n**Buy milk** today');
    });

    it('keeps the title of a description that only begins with the same letters', () => {
      expect(stitchedDescription([note('A', { description: 'About A' }), note('Call', { description: 'Callum rang' })], '')).toBe('About A\n\nCall: Callum rang');
    });

    it('is never empty, and is cut at what a description may hold', () => {
      expect(stitchedDescription([note('Only title'), note('')], '')).toBe('Untitled');
      expect(stitchedDescription([note('A', { description: 'x'.repeat(70_000) }), note('B')], '')).toHaveLength(60_000);
    });
  });

  describe('a tab from before "Faithful text" still sending "Combined: …" gets this release\'s title', () => {
    it.each([
      { situation: 'a Merge', sent: 'Combined: Storm scene +1', made: 'merge' as const, expected: 'Storm scene' },
      { situation: 'a new parent', sent: 'Combined: Storm scene +1', made: 'parent' as const, expected: 'Storm scene' },
      { situation: 'a title you typed starting "Combined:"', sent: 'Combined: Storm notes', made: 'merge' as const, expected: 'Combined: Storm notes' },
      { situation: 'a count that is not the number of Items', sent: 'Combined: Storm scene +2', made: 'merge' as const, expected: 'Combined: Storm scene +2' },
      { situation: "this release's own title", sent: 'Storm scene', made: 'merge' as const, expected: 'Storm scene' },
      { situation: 'a first Item retitled since the tab read it', sent: 'Combined: storm thing +1', made: 'merge' as const, expected: 'Storm scene' },
    ])('$situation', ({ sent, made, expected }) => {
      expect(titleFromAnyTab(sent, [note('Storm scene'), note('Ferry')], made)).toBe(expected);
    });

    it('keeps the first Item\'s own title where that is itself "Combined: X +1", as this release sends it', () => {
      expect(titleFromAnyTab('Combined: Storm scene +1', [note('Combined: Storm scene +1'), note('Ferry')], 'merge')).toBe('Combined: Storm scene +1');
    });

    it('recognises the title the older tab cut with an ellipsis, and gives a new parent its own cut', () => {
      const long = 'x'.repeat(150);
      const sent = `Combined: ${'x'.repeat(NAME_MAX_LENGTH - 'Combined: '.length - 1)}…`;

      expect(titleFromAnyTab(sent, [note(long), note('y')], 'merge')).toBe(long);
      expect(titleFromAnyTab(sent, [note(long), note('y')], 'parent')).toBe(newParentTitle([note(long), note('y')]));
    });
  });

  describe('a tab from before the parent story was removed still sending "This brings together…" gives a new parent only what was added', () => {
    it.each([
      { situation: 'the older line with words added after it', sent: 'This brings together “Storm scene” and “Ferry”. Due Friday', expected: 'Due Friday' },
      { situation: 'the older line alone', sent: 'This brings together “Storm scene”, “Ferry” and “Gulls”.', expected: null },
      { situation: 'a title that changed since the tab read it', sent: 'This brings together “storm thing” and “Ferry”.', expected: null },
      { situation: "this release's own words", sent: 'Due Friday', expected: 'Due Friday' },
      { situation: 'words that only mention bringing things together', sent: 'This brings together the storm notes', expected: 'This brings together the storm notes' },
      { situation: 'nothing sent', sent: null, expected: null },
    ])('$situation', ({ sent, expected }) => {
      expect(descriptionFromAnyTab(sent)).toBe(expected);
    });
  });

  describe('the texts never pass what a description may hold', () => {
    it('cuts a new parent’s description at 60 000 characters, never between the halves of one', () => {
      // The cut lands exactly between the two halves of the first emoji.
      const text = parentDescription(`${'x'.repeat(59_999)}😀😀`);

      expect(text?.length).toBe(59_999);
      expect(text?.at(-1)).toBe('x');
    });
  });

  describe('a title is never cut between the halves of one character', () => {
    it('drops a lone high surrogate where the cut falls inside an emoji', () => {
      const title = newParentTitle([note(`${'x'.repeat(NAME_MAX_LENGTH - 2)}😀😀`)]);

      expect(title.at(-1)).toBe('…');
      expect(title.at(-2)).toBe('x');
    });
  });

  describe('a new parent is made where the first Item was', () => {
    const panels = [
      { id: 'here', dashboardId: 'today' },
      { id: 'elsewhere', dashboardId: 'later' },
    ];

    it.each([
      { situation: 'filed on a Panel of the open Dashboard', filings: [{ itemId: 'a', panelId: 'here' }], expected: 'here' },
      { situation: 'filed on another Dashboard only', filings: [{ itemId: 'a', panelId: 'elsewhere' }], expected: 'elsewhere' },
      { situation: 'on both, preferring the open Dashboard', filings: [{ itemId: 'a', panelId: 'elsewhere' }, { itemId: 'a', panelId: 'here' }], expected: 'here' },
      { situation: 'in the Inbox', filings: [{ itemId: 'b', panelId: 'here' }], expected: null },
    ])('$situation', ({ filings, expected }) => {
      expect(panelTheFirstIsOn('a', 'today', filings, panels)).toBe(expected);
    });
  });

  describe('an Item from a source cannot be merged', () => {
    it('finds the first one from a source, and none among Items captured here', () => {
      expect(itemFromASource([note('A'), note('B', { source: 'gmail' })])?.title).toBe('B');
      expect(itemFromASource([note('A'), note('B')])).toBeUndefined();
    });

    it('lets a note read as a web page be merged, as it finishes at no source', () => {
      expect(itemFromASource([note('A'), note('B', { source: 'web' })])).toBeUndefined();
    });

    it('lets an Item an app captured over MCP be merged, as it finishes at no source', () => {
      expect(itemFromASource([note('A'), note('B', { source: 'mcp' })])).toBeUndefined();
    });
  });
});
