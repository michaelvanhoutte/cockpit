import type { RewriteBrief } from './prompts/rewrite-a-description.v1.js';
import type { TidyWritten } from './tidy-text.js';

/**
 * What the two local stacks write for *Rewrite* in place of Claude (`REWRITE_STAND_IN`, "Item form: a description can't be
 * rewritten once words were added at its end…", issue 2160): scripts/dev.mjs and scripts/e2e-stack.mjs hold no key worth
 * spending, as they hold a stand-in for a reply (`reply-stand-in.ts`). **Nothing is asked of a model and nothing is recorded**,
 * so the ask, the queue, the row of what Cockpit changed, the write and the read back are driven for real; what the real model
 * writes is the contract tier's question (tests/contract/rewrite-a-description.v1.test.ts).
 *
 * It keeps every word and says plainly that a stand-in wrote it, so a walk can tell the description changed.
 */
export function standInRewrite(brief: RewriteBrief): TidyWritten {
  return { description: `Rewritten by the stand-in, keeping every word:\n\n${brief.description.trim()}` };
}
