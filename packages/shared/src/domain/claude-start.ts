import { z } from 'zod';
import { claudeDestinationSchema, type ClaudeDestination } from './claude-send.js';

/**
 * A start: the first line a person gives Claude on an Item, saved with the
 * destination it goes to ("Send to Claude: a way of starting used on every send
 * has to be typed every time…", issue 2144, a child of issue 2109). **The prompt is
 * the start, then the Item restated, then the closing** (`promptFor`), and a
 * start is the person's own words: Cockpit never writes one, and it is only
 * saved once the person has typed it on two sends and said Yes to keeping it.
 * Its name is the ask's one-word label (*Scope*, *Fix*, *Write mail*), which is
 * also what the window's toggle and its send button say.
 */

/** The longest first line a start holds: a line, not a brief. */
export const CLAUDE_START_LIMIT = 500;

/** The longest label (a start's name): one word, or two where one cannot say it. */
export const CLAUDE_ASK_LABEL_LIMIT = 30;

const ASK_LABEL_WORDS = /^[\p{L}\p{N}][\p{L}\p{N}'’-]*(?: [\p{L}\p{N}][\p{L}\p{N}'’-]*){0,2}$/u;

/**
 * Whether a text is a label: one to three words of letters, digits, hyphens and
 * apostrophes, at most `CLAUDE_ASK_LABEL_LIMIT` characters, so never a command, a
 * link or a path. Held where the model's answer is read and again where a start is
 * saved, since a label becomes a toggle's name and a button's words.
 */
export function isAskLabel(label: string): boolean {
  return label.length > 0 && label.length <= CLAUDE_ASK_LABEL_LIMIT && ASK_LABEL_WORDS.test(label);
}

/** How many starts the window shows before *More*. */
export const STARTS_SHOWN = 4;

/**
 * Why a start may not begin with `/`: Claude's desktop app turns a leading `/`
 * into `／` in any prompt that arrives by link, on purpose, so a start is prose.
 */
export const START_BEGINS_WITH_SLASH =
  'A start cannot begin with “/”: Claude’s app would change it to “／” in a prompt sent by link, so a start is written in plain words.';

/** Why a line is no start, in the words the person is told; null where it is one. The line is read as it will be kept, trimmed. */
export function startRefusal(line: string): string | null {
  const kept = line.trim();
  if (kept === '') return 'A start needs words.';
  if (kept.startsWith('/')) return START_BEGINS_WITH_SLASH;
  if (kept.length > CLAUDE_START_LIMIT) return `A start is a line of at most ${CLAUDE_START_LIMIT} characters.`;
  return null;
}

/** A start as the window is given it: what it says, where it goes, and how many sends used it. */
export const claudeStartSchema = z.object({
  id: z.uuid(),
  /** Its name, and the verb on the send button and the toggle. */
  label: z.string(),
  line: z.string(),
  destination: claudeDestinationSchema,
  /** How many sends used it, which is how the window orders the starts. */
  uses: z.number().int().nonnegative(),
});
export type ClaudeStart = z.infer<typeof claudeStartSchema>;

/**
 * The starts the window shows for the destination it is on: only that
 * destination's, the most used first (the one saved earliest first among equals,
 * which is the order the account gives them), and none where there are none.
 */
export function startsOffered(starts: readonly ClaudeStart[], destination: ClaudeDestination): ClaudeStart[] {
  return starts
    .map((start, at) => ({ start, at }))
    .filter(({ start }) => start.destination === destination)
    .sort((a, b) => b.start.uses - a.start.uses || a.at - b.at)
    .map(({ start }) => start);
}
