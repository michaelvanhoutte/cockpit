import { asRead } from './combine.js';
import { DESCRIPTION_MAX_LENGTH, type Item } from './item.js';

/**
 * The words a Merge into an Item writes at the end of its description, and its Undo takes back out ("Merge into an
 * Item: the merged words show only on the Details tab…", issue 2159). One block per merged Item, built by one rule, so
 * Undo finds the block by building it again from the merged Item, which does not change while it is dismissed. Shared,
 * so the Worker writes it and a tab draws it ahead by the same rule.
 */

/** A blank line, between what the description held and each block after it. */
const BETWEEN = '\n\n';

/**
 * One merged Item's block: what it showed as its description, or its captured text where it had none, under its title
 * as a heading unless the text already says the title. With no words at all, the title as one line. Additions made to
 * it later are not in it: those reach the Details tab only.
 */
export function mergedBlock(item: Pick<Item, 'title' | 'description' | 'capturedMessage'>): string {
  const shown = item.description?.trim() ? item.description : item.capturedMessage;
  // Only the blank lines around it go; an indent on its first line is Markdown and stays. Lines end as the form saves
  // them, so a save of the description elsewhere leaves the block as Undo builds it.
  const text = (shown ?? '').replace(/\r\n?/gu, '\n').replace(/^(?:[ \t]*\n)+/u, '').trimEnd();
  const title = item.title.trim();
  if (text === '') return title;
  if (asRead(text).includes(asRead(title))) return text;
  return `## ${title}${BETWEEN}${text}`;
}

/**
 * The description with each block added at its end, in order, a blank line before each. A block that would take it past what a description holds is not written, nor any after it, so the blocks
 * written keep their order: `full` says so.
 */
export function withBlocksAdded(description: string | null, blocks: readonly string[]): { description: string | null; full: boolean } {
  let now = description?.trim() ? description : null;
  let added = 0;
  for (const block of blocks) {
    const next = now === null ? block : appended(now, block);
    if (next.length > DESCRIPTION_MAX_LENGTH) break;
    now = next;
    added += 1;
  }
  // Nothing added leaves it exactly as it was, so nothing is written.
  return { description: added === 0 ? description : now, full: added < blocks.length };
}

/** `block` after the last word of `description`, so nothing follows it on its last line. */
function appended(description: string, block: string): string {
  return `${description.trimEnd()}${BETWEEN}${block}`;
}

/**
 * The description without `block`, where it still stands word for word as whole lines: the last place it does, with
 * the blank line that set it apart. Unchanged where it is not found, as after an edit inside it. Null once nothing is
 * left, as before a merge into an Item that had no description.
 */
export function withBlockTakenOut(description: string | null, block: string): string | null {
  if (description === null || block === '') return description;
  const at = lastWholeLines(description, block);
  if (at === -1) return description;
  const before = description.slice(0, at).replace(/[\r\n]+$/u, '');
  const after = description.slice(at + block.length);
  const rest = after.replace(/^[\r\n]+/u, '');
  const left = before === '' ? rest : rest.trim() === '' ? before : `${before}${BETWEEN}${rest}`;
  return left.trim() === '' ? null : left;
}

/** Where `block` last stands in `text` as whole lines, or -1. */
function lastWholeLines(text: string, block: string): number {
  let at = text.lastIndexOf(block);
  while (at !== -1) {
    const end = at + block.length;
    if ((at === 0 || text[at - 1] === '\n') && (end === text.length || text[end] === '\n' || text[end] === '\r')) return at;
    at = at === 0 ? -1 : text.lastIndexOf(block, at - 1);
  }
  return -1;
}
