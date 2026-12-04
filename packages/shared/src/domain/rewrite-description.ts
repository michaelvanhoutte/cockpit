import type { Item } from './item.js';

/**
 * *Rewrite* on an Item's form ("Item form: a description can't be rewritten once words were added at its end…", issue
 * 2160): Claude writes the whole description again in the background, keeping every fact. What may be rewritten and for
 * how long a rewrite is read as under way is one rule, shared so the form draws the button by the rule the Worker
 * refuses by.
 */

/** The most of a description one call reads. A longer one is never rewritten from a cut: the words it could not see would be lost. */
export const REWRITE_TEXT_READ = 20_000;

/**
 * How long a rewrite that has not settled is still read as under way. A job lost for good would otherwise leave
 * *Rewriting…* on the form, and a second ask turned away, for ever.
 */
export const REWRITE_OPEN_FOR_MS = 10 * 60 * 1000;

/** Why a description longer than `REWRITE_TEXT_READ` is not rewritten, which a merge's bar says in fewer words. */
export const TOO_LONG_TO_REWRITE = `the description is over ${REWRITE_TEXT_READ.toLocaleString('en-US')} characters, more than Claude can rewrite in one go`;

/** Why a ticked merge asks for no rewrite where none of the merged words fitted in the description, which is full. */
export const MERGED_WORDS_DID_NOT_FIT = 'none of the merged words fitted in the description';

/** Why an Item's description is not rewritten, in words meant to be read, or undefined where it may be. */
export function whyNotRewritten(item: Pick<Item, 'description' | 'completedAt'>): string | undefined {
  if (item.completedAt) return 'a finished Item is not rewritten';
  const words = item.description?.trim() ?? '';
  if (words === '') return 'there is no description to rewrite';
  if (words.length > REWRITE_TEXT_READ) return TOO_LONG_TO_REWRITE;
  return undefined;
}

/** Whether a row of what Cockpit changed that is still pending is a rewrite under way: asked less than `REWRITE_OPEN_FOR_MS` before `now`. */
export function rewriteIsUnderWay(row: { status: string; looksAt: string | null; attemptedAt: string }, now: number): boolean {
  return row.status === 'pending' && row.looksAt === 'rewrite' && now - Date.parse(row.attemptedAt) < REWRITE_OPEN_FOR_MS;
}
