import type { ItemToRestate } from './prompts/restate-an-item.v1.js';
import type { ItemRestated } from './restated-item.js';

/**
 * What the two local stacks write for an Item restated in place of Claude
 * (`RESTATE_STAND_IN`, "Send to Claude: the prompt adds instructions nobody asked
 * for…", issue 2143): scripts/dev.mjs and scripts/e2e-stack.mjs hold no key worth
 * spending, as they hold a stand-in for a reply (`reply-stand-in.ts`). **Nothing
 * is asked of a model and nothing is recorded**, so the request, the wait, the
 * words in the prompt and the send are driven for real; what the real model
 * writes is the contract tier's question (tests/contract/restate-an-item.v1.test.ts).
 *
 * It says plainly that a stand-in wrote it, and carries the Item's own words, so a
 * walk can tell its inputs arrived.
 */
export function standInRestatement(item: ItemToRestate): ItemRestated {
  const description = item.description?.trim();
  return { restated: [`${item.title.trim()} (restated by the stand-in)`, ...(description ? [description] : [])].join('\n\n') };
}
