import { PICK_STARTS_OFFERED, type ItemToRestate, type StartToPick } from './prompts/restate-an-item.v2.js';
import type { ItemRestated } from './restated-item.js';

/**
 * What the two local stacks write for an Item restated in place of Claude
 * (`RESTATE_STAND_IN`, "Send to Claude: the prompt adds instructions nobody asked
 * for…", issue 2143): scripts/dev.mjs and scripts/e2e-stack.mjs hold no key worth
 * spending, as they hold a stand-in for a reply (`reply-stand-in.ts`). **Nothing
 * is asked of a model and nothing is recorded**, so the request, the wait, the
 * words in the prompt and the send are driven for real; what the real model
 * writes is the contract tier's question (tests/contract/restate-an-item.v2.test.ts).
 *
 * It says plainly that a stand-in wrote it, and carries the Item's own words, so a
 * walk can tell its inputs arrived.
 *
 * **It picks a start too** ("Send to Claude: a saved start has to be switched on by
 * hand on every Item…", issue 2145), by a rule a walk can predict rather than by
 * judgement: the start most used among those offered whose earlier Items sit on a Panel
 * this Item sits on, or, for an Item on no Panel, whose earlier Items sat on none.
 * Where none does, none.
 */
export function standInRestatement(item: ItemToRestate, starts: readonly StartToPick[] = []): ItemRestated {
  const description = item.description?.trim();
  const restated = [`${item.title.trim()} (restated by the stand-in)`, ...(description ? [description] : [])].join('\n\n');
  const offered = starts.slice(0, PICK_STARTS_OFFERED);
  if (offered.length === 0) return { restated };
  const mine = item.panels ?? [];
  const alike = (panels: readonly string[]) => (mine.length === 0 ? panels.length === 0 : panels.some((name) => mine.includes(name)));
  let best = -1;
  let bestCount = 0;
  offered.forEach((start, at) => {
    const count = start.examples.filter((example) => alike(example.panels)).length;
    if (count > bestCount) {
      best = at;
      bestCount = count;
    }
  });
  return {
    restated,
    pick: best < 0 ? null : { start: best + 1, why: `The stand-in picked it: ${bestCount} of its earlier items sit where this one does.` },
  };
}
