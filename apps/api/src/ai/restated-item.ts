import { DESCRIPTION_MAX_LENGTH } from '@cockpit/shared';
import { z } from 'zod';

/**
 * Reading what the model wrote as an Item restated ("Send to Claude: the prompt
 * adds instructions nobody asked for…", issue 2143). Pure and apart from the
 * call, as `merge-text.ts` is: every way an answer can be unusable ends in no
 * restatement, and the window then uses the Item's own words.
 */

/** The Item restated, or why Claude wrote none. */
export type ItemRestated = { restated: string } | { discarded: string };

const answerShape = z.object({ language: z.string(), restated: z.string() });

export function readRestatedItem(raw: unknown): ItemRestated {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }
  const answer = answerShape.safeParse(parsed);
  if (!answer.success) return { discarded: 'the answer was not a language and a restatement' };
  const restated = answer.data.restated.replace(/\r\n?/g, '\n').trim();
  if (restated === '') return { discarded: 'the restatement was empty' };
  if (restated.length > DESCRIPTION_MAX_LENGTH) return { discarded: 'the restatement was too long' };
  return { restated };
}
