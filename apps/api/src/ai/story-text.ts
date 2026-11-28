import { NAME_MAX_LENGTH } from '@cockpit/shared';
import { z } from 'zod';
import { STORY_LENGTH_LIMIT } from './prompts/write-a-story.v3.js';

/**
 * Reading what the model wrote as a parent's story ("Keep its story up to
 * date", issue 1827). Pure and apart from the call, as `reply-body.ts` is:
 * every way an answer can be unusable ends in no change at all, never in a
 * description of something else.
 */

/** The story as the description will hold it, or why Claude wrote none - which changes nothing. */
export type StoryWritten = { story: string; title?: string } | { discarded: string };

const answerShape = z.object({ language: z.string(), story: z.string(), title: z.string().optional() });

/**
 * The title Claude proposed, on one line, or none where it is unusable: empty, past a name's length, or starting
 * "Combined:" or ending in a count such as " +1". A title that will not do costs the title only, never the story.
 */
function proposedTitle(raw: string | undefined): string | undefined {
  const title = raw?.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (!title || title.length > NAME_MAX_LENGTH || /^combined:/iu.test(title) || /\s\+\d+$/u.test(title)) return undefined;
  return title;
}

export function readStory(raw: unknown, withTitle = false): StoryWritten {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }
  const answer = answerShape.safeParse(parsed);
  if (!answer.success) return { discarded: 'the answer was not a language and a story' };
  const story = answer.data.story.replace(/\r\n?/g, '\n').trim();
  if (story === '') return { discarded: 'the story was empty' };
  if (story.length > STORY_LENGTH_LIMIT) return { discarded: 'the story was too long' };
  const title = withTitle ? proposedTitle(answer.data.title) : undefined;
  return { story, ...(title ? { title } : {}) };
}
