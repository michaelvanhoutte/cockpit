import type { Item } from '@cockpit/shared';

/**
 * What Claude writes a Merge's description from: the
 * Items a holder holds, bounded however many that is.
 */

/** The most children a call reads: the first ones in the parent's order, so a parent of 400 costs what one of 50 does. */
export const STORY_CHILDREN_READ = 50;

/** The most of one child's title or description a call reads. */
export const STORY_CHILD_TEXT_READ = 1_000;

/** The most of the Item's own description a Merge's rewrite reads. */
export const STORY_PARENT_TEXT_READ = 2_000;

/** One child as a call reads it. */
export interface StoryChild {
  title: string;
  description: string | null;
}

/** Cut to `max` characters, never between the halves of one. */
export function cutForStory(text: string, max: number): string {
  if (text.length <= max) return text;
  const lead = text.charCodeAt(max - 1);
  return text.slice(0, lead >= 0xd800 && lead <= 0xdbff ? max - 1 : max);
}

/**
 * The children a call reads: the first `STORY_CHILDREN_READ` in the order
 * given, each with its title and description cut to `STORY_CHILD_TEXT_READ`
 * characters. What was left out is counted, so the prompt can say so.
 */
export function childrenForStory(children: readonly StoryChild[]): { read: StoryChild[]; leftOut: number } {
  const read = children.slice(0, STORY_CHILDREN_READ).map((child) => ({
    title: cutForStory(child.title, STORY_CHILD_TEXT_READ),
    description: child.description === null ? null : cutForStory(child.description, STORY_CHILD_TEXT_READ),
  }));
  return { read, leftOut: Math.max(0, children.length - read.length) };
}

/**
 * What a Merge's rewrite does with Claude's text: still Claude's
 * (`textsSettledAt` null) it replaces the description silently, and once it is
 * yours it is dropped, with no Review. Null where there is nothing to do - the
 * text is what the description already says.
 *
 * `updatedAt` is left where it is, for the reason `applyProposedTexts` gives.
 */
export function applyProposedStory(item: Item, story: string): Item | null {
  if (item.textsSettledAt !== null || item.description === story) return null;
  // `textsProposedAt` goes too: the person's next edit corrects the new text, not a clean-up that never wrote it.
  // The clean-up's other readings were of the words replaced, so picking one would undo it.
  return { ...item, description: story, textsProposedAt: null, readings: null };
}
