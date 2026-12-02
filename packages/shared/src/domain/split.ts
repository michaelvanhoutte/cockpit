import type { Addition } from './addition.js';
import type { Attachment } from './attachment.js';
import type { Item } from './item.js';

/**
 * *Split* ("Brainstorming: a note holding several ideas can't be taken apart",
 * issue 1828): an Item's words and files read as blocks, which the dialog draws
 * at once and Claude proposes cards for. The dialog and the store both read
 * the blocks through `splitBlocksOf`, so a block id means the same text on both
 * sides and a command names blocks, never carries their words.
 */

/** The most blocks Claude is shown; the rest are drawn and stay in the original until you drag them. */
export const SPLIT_BLOCKS_READ = 40;

/** The most Items Claude proposes. */
export const SPLIT_ITEMS_PROPOSED = 6;

/** The most Items one Split makes: what Claude proposed and what you added. */
export const SPLIT_ITEMS_AT_ONCE = 20;

/** How much of one block Claude reads: enough to tell what it is about. */
export const SPLIT_BLOCK_TEXT_READ = 1_000;

export type SplitBlock =
  | { id: string; kind: 'paragraph'; text: string; raw?: string; tightAfter?: string }
  | { id: string; kind: 'addition'; text: string; createdAt: string }
  | { id: string; kind: 'attachment'; text: string; contentType: string };

/** A line that starts a bullet (`-`, `*`, `+`) or a numbered (`1.`, `1)`) list entry. */
const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\S/;

/** A line of one marker repeated (`* * *`, `- - -`) is a rule between parts, not a list entry. */
const RULE_LINE = /^\s*([-*+])(?:\s+\1)+\s*$/;

/**
 * What the words of an Item are cut into: one paragraph per blank line, and
 * within one, each bullet or numbered line is its own ("Split: a note that is
 * one list can't be cut line by line", issue 2117). A line that follows a list
 * line without starting an entry belongs to that entry, so a wrapped bullet
 * stays whole; text before the first entry is a paragraph of its own.
 */
export function paragraphsOf(description: string | null): string[] {
  return cutParagraphs(description).map((one) => one.text);
}

/** A paragraph with how it sat in the words: its own indentation kept, and whether it ran on from the one before without a blank line. */
interface CutParagraph {
  text: string;
  raw: string;
  tight: boolean;
}

function cutParagraphs(description: string | null): CutParagraph[] {
  const cut: CutParagraph[] = [];
  for (const chunk of (description ?? '').split(/\n\s*\n/)) {
    let current: string[] = [];
    let first = true;
    const close = () => {
      const raw = current.join('\n').trimEnd();
      const text = raw.trim();
      if (text !== '') {
        cut.push({ text, raw, tight: !first });
        first = false;
      }
      current = [];
    };
    for (const line of chunk.split('\n')) {
      if (LIST_LINE.test(line) && !RULE_LINE.test(line)) close();
      current.push(line);
    }
    close();
  }
  return cut;
}

/** Said on *Split…* where an Item has fewer than two blocks to cut between. */
export const NOTHING_TO_SPLIT = 'Nothing to split: it holds one paragraph';

/** Whether an Item holds at least two blocks, so there is somewhere to cut. */
export function hasSomethingToSplit(
  item: Pick<Item, 'description'>,
  additions: readonly Pick<Addition, 'id' | 'message' | 'createdAt'>[],
  attachments: readonly Pick<Attachment, 'id' | 'filename' | 'contentType'>[],
): boolean {
  return splitBlocksOf(item, additions, attachments).length >= 2;
}

/** The paragraphs, the Additions in the order they were made, then the files: the order the dialog draws them in. */
export function splitBlocksOf(
  item: Pick<Item, 'description'>,
  additions: readonly Pick<Addition, 'id' | 'message' | 'createdAt'>[],
  attachments: readonly Pick<Attachment, 'id' | 'filename' | 'contentType'>[],
): SplitBlock[] {
  return [
    // `b`, not the `p` of before list lines were cut: a Split a tab drew from the old cut names ids this one lacks, and is refused rather than moving other words.
    ...cutParagraphs(item.description).map(
      (one, n): SplitBlock => ({ id: `b${n}`, kind: 'paragraph', text: one.text, raw: one.raw, ...(one.tight && n > 0 ? { tightAfter: `b${n - 1}` } : {}) }),
    ),
    ...[...additions]
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1))
      .filter((addition) => addition.message.trim() !== '')
      .map((addition): SplitBlock => ({ id: `a-${addition.id}`, kind: 'addition', text: addition.message.trim(), createdAt: addition.createdAt })),
    ...attachments.map((file): SplitBlock => ({ id: `f-${file.id}`, kind: 'attachment', text: file.filename, contentType: file.contentType })),
  ];
}

/** One card Claude proposes: the name of a new Item and the blocks that go in it. */
export interface SplitCard {
  title: string;
  blockIds: string[];
}

/**
 * What the proposal route answers. `cards` is null where Claude could not be
 * asked or wrote nothing usable, and the dialog then draws one card holding
 * every block.
 */
export interface SplitProposal {
  cards: SplitCard[] | null;
}

/**
 * The description a new Item holds from the blocks that went into it: its
 * paragraphs in the order they are drawn, one blank line apart. An Addition or
 * a file moves to it as it is, and is never written out here.
 */
export function wordsOfBlocks(blocks: readonly SplitBlock[]): string {
  let words = '';
  let before: string | null = null;
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    // List lines that stood on consecutive lines and stay together keep their line break and indentation, so a list stays one list.
    const together = before !== null && block.tightAfter === before;
    if (before === null) words = (block.raw ?? block.text).trimStart();
    else words += `${together ? '\n' : '\n\n'}${block.raw ?? block.text}`;
    before = block.id;
  }
  return words;
}
