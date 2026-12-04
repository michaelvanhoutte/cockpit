import { z } from 'zod';
import { claudeDestinationSchema, type ClaudeDestination } from './claude-send.js';

/**
 * A start: the first line a person gives Claude on an Item, saved with the
 * destination it goes to ("Send to Claude: a way of starting used on every send
 * has to be typed every time…", issue 2144, a child of issue 2109). **The prompt is
 * the start, then the Item restated, then the closing** (`promptFor`), and a
 * start is the person's own words: Cockpit never writes one, it is only
 * saved once the person has typed it on two sends and said Yes to keeping it, and
 * only the person's *Change it* in the window replaces its line (issue 2145).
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
  /**
   * The repository it opens in, once a session sent with it has reported where it works
   * ("Send to Claude: every send asks for a folder path…", issue 2146); null until then,
   * and left out by an API from before it.
   */
  folder: z.string().nullable().optional(),
  /** How many sends used it, which is how the window orders the starts. */
  uses: z.number().int().nonnegative(),
});
export type ClaudeStart = z.infer<typeof claudeStartSchema>;

/**
 * The starts the window shows for the destination it is on: only that
 * destination's, Cockpit's pick (`pickedId`) first where it is one of them, then the
 * most used (the one saved earliest first among equals, which is the order the
 * account gives them), and none where there are none.
 */
export function startsOffered(starts: readonly ClaudeStart[], destination: ClaudeDestination, pickedId: string | null = null): ClaudeStart[] {
  return starts
    .map((start, at) => ({ start, at }))
    .filter(({ start }) => start.destination === destination)
    .sort((a, b) => Number(b.start.id === pickedId) - Number(a.start.id === pickedId) || b.start.uses - a.start.uses || a.at - b.at)
    .map(({ start }) => start);
}

/**
 * Cockpit's pick for an Item ("Send to Claude: a saved start has to be switched on by
 * hand on every Item…", issue 2145): the start the plan's one call chose, with why, in
 * the model's words and shown only as text. Null where none was picked, and always null
 * for an Item that has been sent before, since what its latest send used outranks it.
 */
export const startPickSchema = z.object({ startId: z.uuid(), why: z.string() });
export type StartPick = z.infer<typeof startPickSchema>;

/** The start an Item opens with on: what it was last sent with (none included), else Cockpit's pick, else none. */
export function startWanted(plan: { lastSend: { startId: string | null } | null; pick: StartPick | null }): string {
  return plan.lastSend ? (plan.lastSend.startId ?? '') : (plan.pick?.startId ?? '');
}

/** What the person did to a start's line in the prompt: left it, reworded it, or took it out. */
export type StartLineChange = 'same' | 'changed' | 'removed';

/** A line compared as typed, less case and spacing: "Run scoping  on" is the line "run scoping on". */
const foldedLine = (line: string): string => line.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Whether the line above the Item's words is still the start's own. Only the start's
 * line is judged: rewording the Item's words changes neither. **A line taken out
 * entirely is no change to the start**: the send is then as none.
 */
export function startLineChange(onPrompt: string, startLine: string): StartLineChange {
  const now = foldedLine(onPrompt);
  if (now === '') return 'removed';
  return now === foldedLine(startLine) ? 'same' : 'changed';
}
