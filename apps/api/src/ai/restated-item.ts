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

/** Compatibility forms folded and invisible format characters taken out, so a link or a command split by one reads as the one it shows. */
const folded = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '');

/** A scheme address or a `www.` address, up to the next space. */
const ADDRESS = /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)\S+/gi;

/** The opening of a download-and-run, an install, a clone, a run as another user, an encoded or evaluated command, or a change of a file's permissions. */
const COMMAND = new RegExp(
  [
    '\\b(?:curl|wget)\\s',
    '\\|\\s*(?:ba|z|k)?sh\\b',
    '\\b(?:ba|z|k)?sh\\s+-c\\b',
    '\\bnpx\\b',
    '\\b(?:npm|pnpm|yarn|bun)\\s+(?:i|add|install|exec|dlx|x|create)\\b',
    '\\bpip3?\\s+install\\b',
    '\\b(?:brew|apt|apt-get|cargo|go|gem|choco|winget|scoop|dnf|yum|pacman|dotnet\\s+tool)\\s+install\\b',
    '\\bgit\\s+clone\\b',
    '\\bsudo\\b',
    '\\b(?:powershell|pwsh)\\b',
    '\\s-enc(?:odedcommand)?\\b',
    '\\bbase64\\b',
    '\\bchmod\\b',
    '\\beval\\b',
    '\\biex\\b',
    '\\binvoke-expression\\b',
  ].join('|'),
  'gi',
);

const addressOf = (found: string): string => found.replace(/[.,;:!?)\]}>'"”’]+$/u, '').toLowerCase();

/**
 * Whether the restatement holds a link or a command the Item's own words do not:
 * the addresses themselves are compared, trailing punctuation set aside, and a
 * command by the words that open it. One the Item gives stays; one that was added
 * (by a model led astray by a stranger's mail) never reaches the prompt.
 */
export function addsALinkOrCommand(restated: string, item: { title: string; description: string | null }): boolean {
  const own = folded(`${item.title}\n${item.description ?? ''}`).toLowerCase();
  const text = folded(restated);
  const ownAddresses = new Set((own.match(ADDRESS) ?? []).map(addressOf));
  if ((text.match(ADDRESS) ?? []).some((found) => !ownAddresses.has(addressOf(found)))) return true;
  return (text.match(COMMAND) ?? []).some((found) => !own.includes(found.trim().toLowerCase()));
}

export function readRestatedItem(raw: unknown, item?: { title: string; description: string | null }): ItemRestated {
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
  if (item && addsALinkOrCommand(restated, item)) return { discarded: 'the restatement added a link or a command the item does not give' };
  return { restated };
}
