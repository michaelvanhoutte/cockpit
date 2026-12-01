/**
 * The three ways an Item is placed, and the words for each, defined once ("Panels: a new Item can't be added straight
 * inside another Item or under a category heading, the row menu is too long to scan, and filing has three sets of
 * names", issue 2083): the window's tabs, their explanations, an Inbox chip and group header, the whiteboard's drop
 * question and the hover text all read them from here.
 */

/** A way to place an Item: on a Panel, as a child of an Item, or merged into an Item. */
export type Way = 'panel' | 'parent' | 'merge';

/** What leads to the name in a chip, a group header, a hover and a whiteboard question: `On Falcon`, `Child of Launch plan`. */
export const VERB = { panel: 'On', parent: 'Child of', merge: 'Merge into' } as const satisfies Record<Way, string>;

/** The window's tabs. */
export const TAB = { panel: 'On a Panel', parent: 'Child of an Item', merge: 'Merge into an Item' } as const satisfies Record<Way, string>;

/** What the window is for, which its explanations and its screen-reader description follow. */
export type Purpose = 'file' | 'move' | 'also';

/**
 * The sentence at the head of the open tab, for one Item or for several. *Also show on…* says the Item stays where it is;
 * a way it has no tab for (a merge, since a merged Item is gone) has no sentence there.
 */
export function explanation(way: Way, purpose: Purpose, several: boolean): string {
  if (purpose === 'also') {
    if (way === 'panel') return several ? 'They also show on the Panel you pick, and stay where they are' : 'It also shows on the Panel you pick, and stays where it is';
    if (way === 'parent') {
      return several
        ? 'They also become children of the Item you pick, and stay where they are'
        : 'It also becomes a child of the Item you pick, and stays where it is';
    }
    return '';
  }
  if (way === 'panel') return several ? 'They go on the Panel you pick' : 'It goes on the Panel you pick';
  if (way === 'parent') return several ? 'They become children of the Item you pick' : 'It becomes a child of the Item you pick';
  return several
    ? 'Their words are added below the description of the Item you pick'
    : 'Its words are added below the description of the Item you pick';
}

/** The window's screen-reader description: what it is for, and what each tab does. */
export const DESCRIPTION = {
  file: 'File the note: pick a Panel for it, an Item to make it a child of, or an Item to merge it into.',
  move: 'Move the Item: pick a Panel for it, an Item to make it a child of, or an Item to merge it into.',
  also: 'Also show the Item: pick a Panel to show it on too, or an Item to make it also a child of. It stays where it is.',
} as const satisfies Record<Purpose, string>;
