import { isAskLabel } from '@cockpit/shared';
import type { AskToLabel } from './prompts/label-an-ask.v1.js';
import type { AskLabelled } from './ask-label.js';

/**
 * What the two local stacks name a send's ask in place of Claude
 * (`LABEL_STAND_IN`, "Send to Claude: a way of starting used on every send has to
 * be typed every time…", issue 2144): scripts/dev.mjs and scripts/e2e-stack.mjs hold
 * no key worth spending, as they hold a stand-in for the Item restated
 * (`restate-stand-in.ts`). **Nothing is asked of a model and nothing is recorded**,
 * so the request, the offer and the dialog are driven for real; what the real model
 * names is the contract tier's question (tests/contract/label-an-ask.v1.test.ts).
 *
 * It reads the line the way a person would at a glance: a line about scoping is
 * *Scope*, a line about a bug *Fix*, a line about mail *Write mail*, and any other
 * is named by its first word, in title case. A label the person already has is
 * answered as written.
 */
const KNOWN_ASKS: readonly [RegExp, string][] = [
  [/\bscop/i, 'Scope'],
  [/\b(fix|bug)/i, 'Fix'],
  [/\b(mail|e-mail|email|reply|schrijf)/i, 'Write mail'],
  [/\b(investigat|look into|research)/i, 'Investigate'],
];

export function standInLabel(ask: AskToLabel): AskLabelled {
  const named = KNOWN_ASKS.find(([pattern]) => pattern.test(ask.line))?.[1];
  const word = ask.line.match(/[\p{L}\p{N}]+/u)?.[0];
  const label = named ?? (word ? word[0]!.toUpperCase() + word.slice(1).toLowerCase() : undefined);
  if (!label) return { discarded: 'the stand-in found no word' };
  // Held to what a real answer is, so a start the stand-in names is one the save accepts.
  if (!isAskLabel(label)) return { discarded: 'the stand-in word was not a label' };
  return { label: ask.labels.find((one) => one.toLowerCase() === label.toLowerCase()) ?? label };
}
