import { readMergedText, type MergeWritten } from './merge-text.js';

/**
 * Reading what the model wrote as a tidied description ("Split: the new Items keep their fragments exactly as cut…", issue 2120).
 * The answer has the shape of the merge's (a language, then the description), so it is read by the same rules: an empty
 * one, one past what a description may hold and one that is not that shape are each discarded, and a discarded answer changes nothing.
 */
export type TidyWritten = MergeWritten;

export function readTidiedText(raw: unknown): TidyWritten {
  return readMergedText(raw);
}
