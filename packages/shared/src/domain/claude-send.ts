import { z } from 'zod';

/**
 * Sending an Item to Cowork or Claude Code with its prompt reviewed first
 * ("Send an item to Cowork or Claude Code with its prompt reviewed first",
 * issue 1159). A send is a Run recorded as *Sent* before Claude's desktop app
 * is opened at a `claude://` address carrying the prompt and, where the start
 * that is on knows its repository, the folder (`claude-folder.ts`).
 */

export const CLAUDE_DESTINATIONS = ['cowork', 'code'] as const;
export const claudeDestinationSchema = z.enum(CLAUDE_DESTINATIONS);
export type ClaudeDestination = z.infer<typeof claudeDestinationSchema>;

/** How a destination is named on a button and in a chip. */
export const CLAUDE_DESTINATION_NAMES: Record<ClaudeDestination, string> = {
  cowork: 'Cowork',
  code: 'Code',
};

/**
 * Where a sent Run stands ("Follow on the row what Claude reports back", issue
 * 1160): `sent` until Claude reports in, then the stage it reports. Stored as
 * text with no CHECK, so a stage can be added without rebuilding the table;
 * the report is held to this list on write instead.
 */
export const CLAUDE_REPORTED_STAGES = ['on_it', 'ready', 'needs_you'] as const;
export type ClaudeReportedStage = (typeof CLAUDE_REPORTED_STAGES)[number];

/**
 * Every stage a report may name ("Send to Claude: a finished or dropped task
 * never reaches the Item", issue 2142). `done` and `dropped` end the Run and
 * move the Item, so neither is ever stored as a Run's stage.
 */
export const CLAUDE_REPORT_STAGES = [...CLAUDE_REPORTED_STAGES, 'done', 'dropped'] as const;
export type ClaudeReportStage = (typeof CLAUDE_REPORT_STAGES)[number];

/** What a *Dropped* report says became of the task: put off (the default) or not to be done at all. */
export const CLAUDE_DROP_OUTCOMES = ['later', 'not_doing'] as const;
export type ClaudeDropOutcome = (typeof CLAUDE_DROP_OUTCOMES)[number];

/** The longest a link or a note a report carries may be. */
export const REPORT_LINK_LIMIT = 2048;
export const REPORT_NOTE_LIMIT = 1000;

/**
 * Days with no report after which a Sent or On it chip says *No word from
 * Claude since* the day of the last one ("some days" in issue 2142, taken as
 * three). *Needs you* and *Ready* are waiting on the person, so they never say it.
 */
export const NO_WORD_FROM_CLAUDE_AFTER_DAYS = 3;

/** The desktop app's own id for a session, as `CLAUDE_CODE_HOST_SESSION_ID` holds it: `local_` and an id. */
const DESKTOP_SESSION_ID = /^local_[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

/**
 * The address that opens a session in Claude's desktop app, built from its
 * desktop session id ("Send to Claude…", issue 2109): not
 * documented, found in the app's own code. Null for anything that is not
 * `local_` and an id, so no other address is ever stored as a session's.
 */
export function claudeDesktopSessionLink(desktopId: unknown): string | null {
  return typeof desktopId === 'string' && DESKTOP_SESSION_ID.test(desktopId)
    ? `claude://claude.ai/epitaxy/${desktopId}`
    : null;
}

/** Whether a stored address is the desktop link `claudeDesktopSessionLink` builds. */
export function isClaudeDesktopSessionLink(link: unknown): boolean {
  const prefix = 'claude://claude.ai/epitaxy/';
  return typeof link === 'string' && link.startsWith(prefix) && claudeDesktopSessionLink(link.slice(prefix.length)) === link;
}

/**
 * A link Claude reports for its session: `https` on claude.ai or one of its
 * subdomains, with no credentials in it, or the desktop app's own address for
 * one (`claudeDesktopSessionLink`) - the only places the row's arrow may
 * open. Null for anything else.
 */
export function claudeSessionLink(value: unknown): string | null {
  if (typeof value === 'string' && isClaudeDesktopSessionLink(value)) return value;
  const url = httpsLink(value);
  if (!url) return null;
  const host = url.hostname;
  return host === 'claude.ai' || host.endsWith('.claude.ai') ? url.href : null;
}

/** A link Claude reports for what it made: any `https` address with no credentials in it; null otherwise. */
export function claudeResultLink(value: unknown): string | null {
  return httpsLink(value)?.href ?? null;
}

function httpsLink(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > REPORT_LINK_LIMIT) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && url.username === '' && url.password === '' ? url : null;
}

/** The longest prompt the window sends, which its text box also holds to. */
export const CLAUDE_PROMPT_LIMIT = 100_000;

/** A folder path, as an older tab typed it into a send: accepted and not read (issue 2146). Empty means none chosen. */
export const claudeFolderSchema = z.string().trim().max(1000);
