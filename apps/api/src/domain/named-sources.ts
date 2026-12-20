import { CHAT_SOURCE_NAMES } from '@cockpit/shared';

/**
 * The sources the core still names, here and nowhere else in the API ("Take
 * source names out of the shared contract", issue 927): every other source is
 * known only by the registry's list (`connectors/registry.ts`) and named by
 * its own manifest. Claude Code is named here until "Decide how Claude Code and
 * other outbound integrations sit behind a boundary" (issue 879).
 */

/**
 * A workspace's Claude Code routine trigger (issue 569), retired with the
 * agents' dock ("Retire the agents' dock and routines, keeping what each agent
 * knew", issue 1165). Named still because rows of it are what the retirement
 * disconnects (`retireAgents`), and one not yet disconnected is listed by its
 * name. It fills the same row a source account does: the store keys on
 * `connectorId` alone, not on what kind of thing is connected.
 */
export const CLAUDE_CODE = 'claude-code';

/** What Claude Code is called on screen. */
export const CLAUDE_CODE_NAME = 'Claude Code';

/**
 * An Own note whose pasted web page or PDF link was read ("Capture link
 * summaries", issue 1853). Not a connector: there is no connection to read it
 * with, so the core names it, here.
 */
export const WEB = 'web';

/**
 * An Item the reading digest made of a story ("Reading digest: nothing reads the newsletters you added…", issue 2446). Not a
 * connector: it is finished here, as a note is, so a Merge does not refuse it.
 */
export const READING_DIGEST = 'reading-digest';

/** Each by what it is called on screen, as a registered connector's manifest says it of itself. */
export const NAMED_SOURCES: Readonly<Record<string, string>> = {
  [CLAUDE_CODE]: CLAUDE_CODE_NAME,
  [WEB]: 'Web',
  [READING_DIGEST]: 'Reading digest',
  // A chat screenshot read as a chat app: no connection behind it and nothing to open at the app ("Capture: a captured chat
  // screenshot is never seen by the reading", issue 2149). The closed list is `CHAT_APPS`, in the shared contract.
  ...CHAT_SOURCE_NAMES,
};
