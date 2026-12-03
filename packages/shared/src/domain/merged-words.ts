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
  if (says(text, title)) return text;
  return `## ${title}${BETWEEN}${text}`;
}

/**
 * Whether `text` says `title`: whatever the newlines, Markdown marks or case, and as whole words, so "Tax" is not said
 * by "Taxi to the airport", as `opensWithItsTitle` reads a title.
 */
function says(text: string, title: string): boolean {
  const read = asRead(text);
  const named = asRead(title);
  if (named === '') return true;
  const word = /[\p{L}\p{N}]/u;
  for (let at = read.indexOf(named); at !== -1; at = read.indexOf(named, at + 1)) {
    const end = at + named.length;
    if ((at === 0 || !word.test(read[at - 1]!)) && (end === read.length || !word.test(read[end]!))) return true;
  }
  return false;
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
 * The description without `block`, where it still stands word for word as paragraphs of its own, a blank line or the
 * start before it and a blank line or the end after it, as a merge writes it: the last place it does, with the blank
 * line that set it apart. A line inside one of your paragraphs that reads like it is never taken. Its lines may end
 * either way. Unchanged where it is not found, as after an edit inside it. Null once nothing is left, as before a merge
 * into an Item that had no description.
 */
export function withBlockTakenOut(description: string | null, block: string): string | null {
  if (description === null || block === '') return description;
  const found = lastAsParagraphs(description, block);
  if (found === null) return description;
  const before = description.slice(0, found.at).trimEnd();
  const rest = description.slice(found.end).replace(/^(?:[ \t]*\r?\n)+/u, '');
  const left = before === '' ? rest : rest.trim() === '' ? before : `${before}${BETWEEN}${rest}`;
  return left.trim() === '' ? null : left;
}

/** Where `block` last stands in `text` as paragraphs of its own, its lines ending either way, or null. */
function lastAsParagraphs(text: string, block: string): { at: number; end: number } | null {
  const pattern = new RegExp(block.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\n/gu, '\\r?\\n'), 'g');
  // Read around each place without copying the text, so a short block found often in a long description stays cheap.
  const first = text.search(/\S/u);
  const last = text.trimEnd().length - 1;
  let found: { at: number; end: number } | null = null;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const end = match.index + match[0].length;
    const opens = match.index <= first || blankLineBefore(text, match.index);
    const closes = end > last || blankLineAfter(text, end);
    if (opens && closes) found = { at: match.index, end };
    // Overlapping places too, as a block of repeated lines can stand in two.
    pattern.lastIndex = match.index + 1;
  }
  return found;
}

/** Whether a blank line ends just before `at`: a line break, a line of spaces at most, and the break before `at`. */
function blankLineBefore(text: string, at: number): boolean {
  let i = at - 1;
  if (text[i] !== '\n') return false;
  i -= 1;
  if (text[i] === '\r') i -= 1;
  while (text[i] === ' ' || text[i] === '\t') i -= 1;
  return text[i] === '\n';
}

/** Whether a blank line starts just after `end`: the rest of its line empty, then a line of spaces at most. */
function blankLineAfter(text: string, end: number): boolean {
  let i = end;
  for (let breaks = 0; breaks < 2; breaks += 1) {
    while (text[i] === ' ' || text[i] === '\t') i += 1;
    if (text[i] === '\r') i += 1;
    if (text[i] !== '\n') return false;
    i += 1;
  }
  return true;
}
