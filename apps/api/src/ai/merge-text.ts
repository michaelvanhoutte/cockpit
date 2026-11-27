import { DESCRIPTION_MAX_LENGTH } from '@cockpit/shared';
import { z } from 'zod';

/**
 * Reading what the model wrote as a Merge's description ("Faithful text",
 * issue 2042). Pure and apart from the call, as `story-text.ts` is: every way
 * an answer can be unusable ends in no change at all.
 */

/** The description as the Item will hold it, or why Claude wrote none - which changes nothing. */
export type MergeWritten = { description: string } | { discarded: string };

const answerShape = z.object({ language: z.string(), description: z.string() });

export function readMergedText(raw: unknown): MergeWritten {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }
  const answer = answerShape.safeParse(parsed);
  if (!answer.success) return { discarded: 'the answer was not a language and a description' };
  const description = answer.data.description.replace(/\r\n?/g, '\n').trim();
  if (description === '') return { discarded: 'the description was empty' };
  if (description.length > DESCRIPTION_MAX_LENGTH) return { discarded: 'the description was too long' };
  return { description };
}
