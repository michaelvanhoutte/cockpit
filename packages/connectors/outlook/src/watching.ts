import type { ConnectorHost } from '@cockpit/connector-sdk';
import { Refused, type Mailbox } from './graph.js';
import { COCKPIT_CATEGORY, masterCategoriesIn, nameKey } from './messages.js';

/**
 * Which categories a run watches ("Connecting mail: an Outlook connection
 * following categories…", issue 2210): the mailbox's category list is read once
 * (`GET /me/outlook/masterCategories`), and the host says which of its names
 * name a Panel of the connection's Workspace, by the one rule the host files by.
 * A connection following the category watches those and `Cockpit`; one following
 * the flag reads those only, for the names they give a conversation it follows.
 *
 * `Cockpit` is watched by name whether or not the list holds it: Outlook
 * accepts the name on a message either way, so a mailbox that loses the
 * category from its list loses no Item for it.
 */
export interface Watching {
  /** The names that name a Panel, as the list spells them; never `Cockpit`. */
  readonly naming: string[];
  /**
   * Whether the list was read. A run that could not read it (Microsoft refused
   * it) watches `Cockpit` alone and must close nothing: the Items a name
   * brought in would otherwise read as no longer listed.
   */
  readonly listed: boolean;
  /** Whether Microsoft refused the list (a connection made without `MailboxSettings.Read`), as opposed to an answer that could not be read. */
  readonly refused?: boolean;
}

/** The category list read, and which of its names name a Panel. A refused list is `listed: false`; any other failure is the caller's. */
export async function watchingOf(host: ConnectorHost, mailbox: Mailbox): Promise<Watching> {
  let answer: unknown;
  try {
    answer = await mailbox.get('outlook/masterCategories');
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    host.log('warn', 'Microsoft would not give the list of categories (the connection may lack the MailboxSettings.Read permission), so categories named after a Panel are not followed until the connection is connected again; Cockpit still is', { status: error.status });
    return { naming: [], listed: false, refused: true };
  }
  const list = masterCategoriesIn(answer);
  if (!list) return { naming: [], listed: false };
  const seen = new Set<string>([nameKey(COCKPIT_CATEGORY)]);
  const distinct: string[] = [];
  for (const name of list) {
    if (seen.has(nameKey(name))) continue;
    seen.add(nameKey(name));
    distinct.push(name);
  }
  const answered = distinct.length === 0 ? [] : await host.whichNamesNameAPanel(distinct);
  const naming = new Set(answered.map(nameKey));
  return { naming: distinct.filter((name) => naming.has(nameKey(name))), listed: true };
}

/** The names a connection following the category watches, `Cockpit` first. */
export function watchedNames(watching: Watching): string[] {
  return [COCKPIT_CATEGORY, ...watching.naming];
}

/** How many Items' taken-off categories the state keeps, to put back on a reopen: the latest. */
export const TOOK_KEPT = 500;

/** How many messages of one Item the state remembers the taken-off categories of. */
export const TOOK_MESSAGES_KEPT = 100;

/** The categories *Done* took off each message, by message id, for one Item. */
export type TookOff = Record<string, string[]>;

/**
 * The categories taken off, as a saved state holds them: by the Item's source id,
 * then by message, the latest `TOOK_KEPT` Items and `TOOK_MESSAGES_KEPT` messages
 * of each; none where there are none. A malformed entry is left out.
 */
export function tookIn(value: unknown): Record<string, TookOff> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const kept: [string, TookOff][] = [];
  for (const [sourceId, messages] of Object.entries(value as Record<string, unknown>)) {
    if (!messages || typeof messages !== 'object' || Array.isArray(messages)) continue;
    const held: [string, string[]][] = [];
    for (const [messageId, names] of Object.entries(messages as Record<string, unknown>)) {
      const own = Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string' && name.length > 0) : [];
      if (own.length > 0) held.push([messageId, own]);
    }
    if (held.length > 0) kept.push([sourceId, Object.fromEntries(held.slice(-TOOK_MESSAGES_KEPT))]);
  }
  return kept.length === 0 ? null : Object.fromEntries(kept.slice(-TOOK_KEPT));
}
