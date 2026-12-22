import { z } from 'zod';
import { SUMMARY_LENGTH } from '../domain/story-text.js';
import { textOfAFetchedPage, type AnswerBlock } from './page-summary.js';

/**
 * What a picked web story's article says, and the reading of an answer that decides whether it may become the Item's description
 * ("Reading digest: you can add only sites you already know…", issue 2453). Pure and here, as `page-summary.ts` is: every way an answer
 * can be unusable ends in no summary, and the Item keeps the place's own description.
 *
 * **Strict, so a field the schema never asked for is refused whole**, whatever the article told the model to add: a summary can change
 * only its own Item's description. **Too long is refused, never cut**: a summary that ran past what was asked is not what was asked for.
 * Formatting, links and commands in what is kept are drawn as plain text where it is written (`itemDescriptionOf`).
 */

/** The most characters a summary may have, which is what an Item shows of a story's words. */
export const STORY_SUMMARY_LENGTH = SUMMARY_LENGTH;

/**
 * How many characters the model is asked for, fewer than are accepted: the API accepts `maxLength` and does not enforce it, and Haiku 5.5 runs
 * a third over what it is asked, so a summary is asked for at 450 and refused above `STORY_SUMMARY_LENGTH`, rather than lost for a few words.
 */
export const STORY_SUMMARY_ASKED = 450;

/**
 * **A summary is plain words, so none of `{ } < > "` or a backslash may be in it.** The model writes the JSON itself and the schema lets it put
 * anything in a string, so it has been seen closing the JSON inside the summary (`…your own data.\"}`) or leaving `</br>`: those ended in an
 * Item's description. The schema and the prompt ask for it (`STORY_SUMMARY_PATTERN`), and what comes back is checked again here, since the API does not enforce every schema keyword.
 */
export const STORY_SUMMARY_PATTERN = '^[^{}<>"\\\\]*$';
const NOT_PLAIN_WORDS = /[{}<>"\\]/;

/** One line: whitespace folded, control characters gone. */
const oneLine = (max: number) =>
  z
    .string()
    .transform((text) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim())
    // Counted in characters as `SUMMARY_LENGTH` is everywhere else, not in the UTF-16 units `.max()` counts.
    .pipe(z.string().min(1).refine((text) => [...text].length <= max));

const readableSchema = z.strictObject({
  readable: z.literal(true),
  language: oneLine(60),
  summary: oneLine(STORY_SUMMARY_LENGTH).refine((text) => !NOT_PLAIN_WORDS.test(text)),
});

export type StorySummaryRead = { summary: string; language: string } | { notReadable: string };

/** The summary an answer holds, or why it holds none. A summary counts only if the web fetch ran and fetched, as a page's does. */
export function readStorySummary(blocks: readonly AnswerBlock[], stopReason: string | null): StorySummaryRead {
  const fetched = textOfAFetchedPage(blocks, stopReason);
  if ('notReadable' in fetched) return fetched;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fetched.text);
  } catch {
    return { notReadable: 'the answer was not JSON' };
  }
  const read = readableSchema.safeParse(parsed);
  if (!read.success) return { notReadable: 'the answer was not a summary' };
  return { summary: read.data.summary, language: read.data.language };
}
