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

/** The most parts Claude is asked to cut a note into, the original's included. */
export const SPLIT_ITEMS_PROPOSED = 6;

/** The most parts a proposal may have before it is discarded: the original's and 19 new Items, one short of what a person may cut. */
export const SPLIT_PARTS_PROPOSED_AT_MOST = 20;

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
const RULE_LINE = /^\s*([-*+])(?:\s*\1){2,}\s*$/;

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

/** One part Claude proposes: the name of the Item it becomes and the blocks in it, a run of consecutive ones. The first part is the original. */
export interface SplitCard {
  title: string;
  blockIds: string[];
}

/**
 * What the proposal route answers. `cards` is null where Claude could not be
 * asked or wrote nothing usable, and the dialog then leaves the note uncut.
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
  let base = 0;
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    const raw = block.raw ?? block.text;
    // List lines that stood on consecutive lines and stay together keep their line break and their indentation relative to the first of them, so a list stays one list. Where a run starts its indentation is dropped, so a lone nested line reads as the top of a list, not as code.
    const together = before !== null && block.tightAfter === before;
    if (!together) base = raw.length - raw.trimStart().length;
    const text = raw
      .split('\n')
      .map((line) => line.slice(Math.min(base, line.length - line.trimStart().length)))
      .join('\n');
    words += before === null ? text : `${together ? '\n' : '\n\n'}${text}`;
    before = block.id;
  }
  return words;
}

/**
 * Reads what Claude proposed as the parts of a note ("Split: the window shows every paragraph twice and is unusable on a
 * long note", issue 2118): whole consecutive runs of the note's blocks, in order, each block in one part, at most
 * `SPLIT_PARTS_PROPOSED_AT_MOST` parts. **Anything else is discarded (null), never repaired**: a part that skips a block, a
 * block in two parts or a block the note does not have means the answer was not read from this note.
 *
 * Claude is shown only the first `shown` blocks, so the parts must run exactly over those, and the blocks past them
 * follow the last part. Both sides read it, so what the route sends and what the dialog draws agree.
 */
export function partsOfProposal(blockIds: readonly string[], cards: readonly SplitCard[], shown: number = SPLIT_BLOCKS_READ): SplitCard[] | null {
  const read = Math.min(shown, blockIds.length);
  if (cards.length === 0 || cards.length > SPLIT_PARTS_PROPOSED_AT_MOST) return null;
  let at = 0;
  const parts: SplitCard[] = [];
  for (const card of cards) {
    if (card.blockIds.length === 0 || at + card.blockIds.length > read) return null;
    if (card.blockIds.some((id, n) => id !== blockIds[at + n])) return null;
    parts.push({ title: card.title, blockIds: [...card.blockIds] });
    at += card.blockIds.length;
  }
  if (at !== read) return null;
  parts[parts.length - 1]!.blockIds.push(...blockIds.slice(read));
  return parts;
}
