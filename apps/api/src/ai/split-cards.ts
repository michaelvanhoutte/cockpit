import { z } from 'zod';
import { SPLIT_BLOCKS_READ, TITLE_LENGTH, cutTo, partsOfProposal, type SplitBlock, type SplitCard } from '@cockpit/shared';

/**
 * Reading what the model proposed as the cuts of a note ("Brainstorming: a note
 * holding several ideas can't be taken apart", issue 1828; "Split: the window
 * shows every paragraph twice…", issue 2118). Pure and apart from the call, as
 * `story-text.ts` is: every way an answer can be unusable ends in no proposal,
 * which the dialog meets as the note left uncut.
 */

/** The parts proposed, or why Claude proposed none - which changes nothing but what the dialog first draws. */
export type SplitProposed = { cards: SplitCard[] } | { discarded: string };

const answerShape = z.object({
  language: z.string(),
  items: z.array(z.object({ title: z.string(), blocks: z.array(z.number()) })),
});

/**
 * **Discarded, never repaired**: the parts must be whole consecutive runs over
 * the first `SPLIT_BLOCKS_READ` blocks, which were all Claude was shown, in
 * order, each block in one (`partsOfProposal`). A block number it was not shown,
 * a part that skips one or repeats one, or more parts than a Split may make
 * discards the answer. A title is one line of at most `TITLE_LENGTH`; one left
 * empty is named by the dialog from the words of its part.
 */
export function readSplit(raw: unknown, blocks: readonly SplitBlock[]): SplitProposed {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }
  const answer = answerShape.safeParse(parsed);
  if (!answer.success) return { discarded: 'the answer was not a language and items' };
  const shown = blocks.slice(0, SPLIT_BLOCKS_READ);
  const proposed: SplitCard[] = [];
  for (const part of answer.data.items) {
    const ids = part.blocks.map((n) => (Number.isInteger(n) ? shown[n - 1]?.id : undefined));
    if (ids.some((id) => id === undefined)) return { discarded: 'a part named a block that was not shown' };
    proposed.push({ title: cutTo(part.title.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim(), TITLE_LENGTH).trim(), blockIds: ids as string[] });
  }
  const cards = partsOfProposal(
    shown.map((block) => block.id),
    proposed,
  );
  if (!cards) return { discarded: 'the parts were not whole consecutive runs of the blocks shown' };
  return { cards };
}
