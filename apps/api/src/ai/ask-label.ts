import { CLAUDE_ASK_LABEL_LIMIT } from '@cockpit/shared';
import { z } from 'zod';

/**
 * Reading what the model named as the ask of a send ("Send to Claude: a way of
 * starting used on every send has to be typed every time…", issue 2144). Pure and
 * apart from the call, as `restated-item.ts` is: every way an answer can be
 * unusable ends in no label, and the send is then offered nothing.
 *
 * **A label is model-written text that becomes a start's name**, so it is held to
 * one short name: letters, digits, spaces, hyphens and apostrophes, one to three
 * words, at most `CLAUDE_ASK_LABEL_LIMIT` characters, and never a command, a link
 * or a path.
 */

/** The ask named, or why Claude named none. */
export type AskLabelled = { label: string } | { discarded: string };

const answerShape = z.object({ label: z.string() });

const WORDS = /^[\p{L}\p{N}][\p{L}\p{N}'’-]*(?: [\p{L}\p{N}][\p{L}\p{N}'’-]*){0,2}$/u;

/** A label as it is kept: one line, compatibility forms folded, quotes and a closing full stop dropped. */
function tidied(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^["'“”‘’`]+|["'“”‘’`.]+$/g, '')
    .trim();
}

/**
 * The label in the model's answer: the one of `known` it matches where the ask is
 * the same label however it is cased, otherwise the new one. A known label is
 * answered as written.
 */
export function readAskLabel(raw: unknown, known: readonly string[] = []): AskLabelled {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }
  const answer = answerShape.safeParse(parsed);
  if (!answer.success) return { discarded: 'the answer was not a label' };
  const label = tidied(answer.data.label);
  if (label === '') return { discarded: 'the label was empty' };
  if (label.length > CLAUDE_ASK_LABEL_LIMIT) return { discarded: 'the label was too long' };
  if (!WORDS.test(label)) return { discarded: 'the label was not one to three words' };
  const same = known.find((one) => one.toLowerCase() === label.toLowerCase());
  return { label: same ?? label };
}
