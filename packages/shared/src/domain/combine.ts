import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH, itemLabel, type Item } from './item.js';
import type { Filing, Panel } from './panel.js';

/**
 * Combine ("Brainstorming: related loose notes can't be brought together",
 * issue 1826): what the dialog works out before it sends one change. The texts
 * are stitched from the parts and what the person adds, which is what stands
 * until Claude's description of what was made replaces them, as it does while
 * they are still proposed ("Keep its story up to date", issue 1827), and
 * where Claude cannot write one.
 */

/** Cut to `max` characters, never between the halves of one. */
function cutAt(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Cut to a Panel's name length, with an ellipsis where it was cut. */
function clipped(text: string): string {
  return text.length <= NAME_MAX_LENGTH ? text : `${cutAt(text, NAME_MAX_LENGTH - 1).trimEnd()}…`;
}

/**
 * The title a Merge keeps: the first Item's own, whole, with no prefix and no
 * count ("Faithful text", issue 2042). The first picked is the one merged into.
 */
export function mergedTitle(items: readonly Pick<Item, 'title'>[]): string {
  return items[0] ? itemLabel(items[0]) : 'Items';
}

/**
 * The title a new parent shows until Claude's proposed one replaces it: the
 * first Item's, within a Panel's name length where it is longer.
 */
export function newParentTitle(items: readonly Pick<Item, 'title'>[]): string {
  return clipped(mergedTitle(items));
}

/**
 * The title the store gives a Merge (`merge`) or a new parent (`parent`) from the one its tab sent. A tab from before
 * "Faithful text" (issue 2042), left open across the deploy, still sends "Combined: X +N", worked out there from the
 * same Items; the store takes this release's title instead, since `0133-combined-titles-renamed` has already run once
 * and never comes back to it. Told by its shape, not by X, which the tab read and the first Item may have changed
 * since: no dialog lets you type this title, so "Combined: " with this many Items' count, or cut with "…", is that
 * tab's. This release's own title, the first Item's, is kept as sent, as is anything else.
 */
export function titleFromAnyTab(sent: string, items: readonly Pick<Item, 'title'>[], made: 'merge' | 'parent'): string {
  const ours = made === 'merge' ? mergedTitle(items) : newParentTitle(items);
  const olderTabs = sent.startsWith('Combined: ') && (sent.endsWith(` +${items.length - 1}`) || (sent.endsWith('…') && sent.length <= NAME_MAX_LENGTH));
  return olderTabs && sent !== ours ? ours : sent;
}

/** "“A”, “B” and “C”", for a sentence naming the parts. */
function namedParts(items: readonly Pick<Item, 'title'>[]): string {
  const titles = items.map((item) => `“${itemLabel(item)}”`);
  return titles.length > 1 ? `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}` : (titles[0] ?? '');
}

/** Cut to what a description may hold. */
const withinADescription = (text: string): string => cutAt(text, DESCRIPTION_MAX_LENGTH);

/** A text as it reads aloud: no Markdown marks, one space between words, no case. */
export const asRead = (text: string): string => text.replace(/[*_`#>~[\]]/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase();

/**
 * Whether a description opens with its own title, as a captured note's does:
 * whatever the newlines, Markdown marks or case, and ending at a word, so
 * "Call" is not found at the start of "Callum rang".
 */
export function opensWithItsTitle(description: string, title: string): boolean {
  const read = asRead(description);
  const named = asRead(title);
  return named !== '' && read.startsWith(named) && !/^[\p{L}\p{N}]/u.test(read.slice(named.length));
}

/** What the person typed under "Anything to add?", on one line. */
function addedWords(note: string): string {
  return note.trim().replace(/\s+/g, ' ');
}

/**
 * A Merge's description, stitched: what the person added, then the first
 * Item's own description (the Item merged into keeps its words), then each
 * other original's words, in the order picked, each with its title where it has
 * a description, which the merged Item's own title would otherwise lose. An
 * original with no description is its title, which is all it said. Never
 * empty, and never past what a description may hold.
 */
export function stitchedDescription(items: readonly Pick<Item, 'title' | 'description'>[], note: string): string {
  const [first, ...others] = items;
  const firstWords = first?.description?.trim();
  const words = (item: Pick<Item, 'title' | 'description'>): string => {
    const description = item.description?.trim();
    // A description is kept with the title it was written under: the merged Item takes the first Item's title alone.
    // Unless the description already opens with it, as a captured note's does.
    return description && !opensWithItsTitle(description, itemLabel(item)) ? `${itemLabel(item)}: ${description}` : description || itemLabel(item);
  };
  const parts = [...(firstWords ? [firstWords] : []), ...others.map(words)];
  const added = addedWords(note);
  const text = [...(added ? [added] : []), ...parts].join('\n\n');
  return withinADescription(text === '' && first ? itemLabel(first) : text);
}

/** A new parent's description: which Items it brings together, and what the person added. */
export function parentDescription(items: readonly Pick<Item, 'title'>[], note: string): string {
  const added = addedWords(note);
  return withinADescription(`This brings together ${namedParts(items)}.${added ? ` ${added}` : ''}`);
}

/**
 * The Panel of the open Dashboard the first Item is filed on, or the first one
 * it is filed on anywhere, which a new parent is filed on as a row; none
 * where it is on no Panel, where the store puts the new parent inside the Item
 * the first is inside, or else leaves it in the Inbox. Filings only: a
 * Filter's Items are filed elsewhere.
 */
export function panelTheFirstIsOn(
  firstId: string | undefined,
  dashboardId: string | null,
  filings: readonly Pick<Filing, 'panelId' | 'itemId'>[],
  panels: readonly Pick<Panel, 'id' | 'dashboardId'>[],
): string | null {
  if (!firstId) return null;
  const onIt = filings.filter((filing) => filing.itemId === firstId).map((filing) => filing.panelId);
  const here = onIt.find((panelId) => panels.some((panel) => panel.id === panelId && panel.dashboardId === dashboardId));
  return here ?? onIt.find((panelId) => panels.some((panel) => panel.id === panelId)) ?? null;
}

/** The Item among these that comes from a source, which a Merge refuses: it is finished at its source, not here. */
export function itemFromASource<T extends Pick<Item, 'source'>>(items: readonly T[]): T | undefined {
  // A capture over MCP (`mcp`) and a note read as a web page (`web`) have no source they finish at, so they merge as a note does.
  return items.find((item) => item.source !== 'internal' && item.source !== 'mcp' && item.source !== 'web');
}
