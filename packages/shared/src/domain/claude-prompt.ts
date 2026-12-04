import { attachmentAddress, isReadableByClaude } from './attachment.js';
import type { ClaudeDestination } from './claude-send.js';

/**
 * The address and the prompt a send is made of. Apart from `claude-send.ts`,
 * which the row's chip needs on a cold open, so that only the review window
 * that builds them carries them (`bundle:budget`).
 */

/**
 * One of the Item's attachments as a prompt names it: `link` is where the
 * session downloads it without signing in, and is only used for a file Claude
 * can read (`isReadableByClaude`).
 */
export interface AttachmentForClaude {
  id: string;
  filename: string;
  contentType: string;
  link?: string | undefined;
}

/**
 * What an Item's words and files become for a Claude session, which cannot
 * sign in to the app: the description with an inline file's signed-in address
 * swapped for its link, and the section listing every file ("Send an item's
 * attachments along when an agent starts", issue 573), for the prompt sent to
 * Cowork or Claude Code.
 */
export function attachmentsForClaude(
  rawDescription: string | null,
  attachments: readonly AttachmentForClaude[],
): { description: string; section: string } {
  const readable = attachments.filter(
    (attachment): attachment is AttachmentForClaude & { link: string } =>
      attachment.link !== undefined && isReadableByClaude(attachment.contentType),
  );
  const links = new Map(readable.map((attachment) => [attachmentAddress(attachment.id), attachment.link]));
  // Only the app's own relative address, where it starts a word or a link
  // target - never the tail of some other absolute URL.
  const description = (rawDescription ?? '').replace(
    /(^|[\s(<[])(\/v1\/attachments\/[^\s)>\]]+)/g,
    (whole, before: string, address: string) => (links.has(address) ? before + links.get(address) : whole),
  );
  return { description, section: attachmentsSection(attachments, readable) };
}

function attachmentsSection(
  attachments: readonly AttachmentForClaude[],
  readable: readonly (AttachmentForClaude & { link: string })[],
): string {
  if (attachments.length === 0) return '';
  const lines = attachments.map((attachment) => {
    const link = readable.find((one) => one.id === attachment.id)?.link;
    return link ? `- ${attachment.filename}: ${link}` : `- ${attachment.filename} - not readable by Claude`;
  });
  return [
    `${ATTACHMENTS_HEADING} A link works for an hour, without signing in.`,
    ...lines,
  ].join('\n');
}

/** Text with each lone surrogate made U+FFFD, which `encodeURIComponent` would otherwise throw on. */
function wellFormed(text: string): string {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
}

/**
 * The address that opens Claude on this destination with exactly this prompt
 * and folder. Both are percent-encoded, so quotes, line breaks, `&`, `#` and
 * non-Latin text come back identical when decoded (a lone surrogate, which
 * cannot be encoded, becomes U+FFFD); an empty folder leaves
 * `folder` out, so Claude asks for one. **The folder is the start's** (`ClaudeStart.folder`,
 * issue 2146), never one typed: with no start on there is none.
 */
export function claudeLinkFor(destination: ClaudeDestination, prompt: string, folder: string): string {
  const base = `claude://${destination}/new?q=${encodeURIComponent(wellFormed(prompt))}`;
  const chosen = folder.trim();
  return chosen === '' ? base : `${base}&folder=${encodeURIComponent(wellFormed(chosen))}`;
}

/**
 * The longest address the window opens. Measured on Windows by launching
 * `claude://` addresses of growing length: one of 31,041 characters opened
 * and one of 33,041 failed to start, consistent with the 32,767-character command
 * line limit of the process the operating system starts for the link. The
 * margin keeps clear of it, and a prompt this long is far past what is
 * reviewed in a window. Other systems were not measured.
 */
export const MAX_CLAUDE_LINK_LENGTH = 30_000;

/**
 * Ends every prompt, whatever it says before: stop before anything that sends,
 * posts, buys or confirms, and report back to Cockpit naming this run.
 */
export function claudeClosingFor(runId: string): string {
  return [
    'Stop before anything that sends, posts, buys or confirms, and ask me first.',
    `When you are done, or need me, report back to Cockpit through its connection, naming this run: ${runId}`,
  ].join(' ');
}

/** What a prompt is made of, apart from the start (`promptFor`). */
export interface PromptItem {
  words: string | null;
  title: string;
  description: string | null;
  attachments: readonly AttachmentForClaude[];
  runId: string;
  from?: ProposedFrom | null;
}

/**
 * The parts of the prompt the Item gives, in the order they come after a start:
 * where an Item someone else sent came from, the Item's words, the section naming
 * its files and the closing. `words` are the Item restated more clearly in its own
 * language (`restate-an-item`); where Claude could not be asked they are null, and
 * the Item's own title and description stand in. An address of one of the Item's
 * files in the words is swapped for its link either way. A part with nothing to
 * say is the empty string.
 */
export function promptPartsOf(item: PromptItem): { from: string; words: string; section: string; closing: string } {
  const restated = item.words?.trim() ?? '';
  const { description, section } = attachmentsForClaude(restated === '' ? item.description : restated, item.attachments);
  const words = (restated === '' ? [item.title, description.trim()] : [description.trim()]).filter(Boolean).join('\n\n');
  return { from: item.from ? proposedFromLine(item.from) : '', words, section, closing: claudeClosingFor(item.runId) };
}

/**
 * The prompt a send starts as ("Send to Claude: a way of starting used on every
 * send has to be typed every time…", issue 2144, over "Send to Claude: the prompt
 * adds instructions nobody asked for…", issue 2143): **the start, the Item's words,
 * a link to each of its files, and the closing, and nothing else.** With no start
 * (null, or blank) it is the Item's words and the closing. No empty line is left
 * where there is nothing to say.
 *
 * **An Item someone else sent says where it came from after the start** (`from`),
 * written here and never by the model: its words are the sender's, not the person's.
 */
export function promptFor(item: PromptItem & { start?: string | null | undefined }): string {
  const { from, words, section, closing } = promptPartsOf(item);
  return [item.start?.trim() ?? '', from, words, section, closing].filter(Boolean).join('\n\n');
}

/** What `startIn` and `withStart` need of the prompt's parts: where it ends tells the Item's words from the same few words typed above them. */
export interface PromptParts {
  from: string;
  words: string;
  section?: string;
  closing?: string;
}

/**
 * Where the Item's words begin in the prompt as it stands, or -1. Short words (a
 * title-only Item called "bug") can also occur in a line typed above them, so the
 * place is the last one that is followed by the section or the closing; where none
 * is (the person edited both away), the first.
 */
function wordsAt(text: string, parts: PromptParts): number {
  if (parts.words === '') return -1;
  const after = [parts.section, parts.closing].filter((part): part is string => !!part);
  let first = -1;
  let anchored = -1;
  for (let at = text.indexOf(parts.words); at >= 0; at = text.indexOf(parts.words, at + 1)) {
    if (first < 0) first = at;
    const rest = text.slice(at + parts.words.length).trimStart();
    if (after.some((part) => rest.startsWith(part))) anchored = at;
  }
  return anchored >= 0 ? anchored : first;
}

/**
 * What the prompt as it stands says before the Item's words: the start that was
 * kept or typed there, less the line saying where the Item came from. Read from the
 * text, since the person may have typed a first line above the words or changed the
 * one that was there. Where the Item's words were themselves reworded, the line is
 * `current` (the start that is on) if the text still opens with it, and nothing
 * otherwise: no line is guessed out of reworded words.
 */
export function startIn(text: string, parts: PromptParts, current: string | null): string {
  const at = wordsAt(text, parts);
  if (at < 0) {
    const kept = current?.trim() ?? '';
    return kept !== '' && text.trimStart().startsWith(kept) ? kept : '';
  }
  const before = parts.from ? text.slice(0, at).replace(parts.from, '') : text.slice(0, at);
  return before.trim();
}

/**
 * The prompt as it stands with another start in place of the one it has (`next`
 * null takes it out): the old line replaced by the new, every edit made below it
 * kept. `current` is the start that was on, if one was.
 */
export function withStart(text: string, parts: PromptParts, current: string | null, next: string | null): string {
  const body = text.trimStart();
  // The start that was on is taken out alone, so a line the person added below it is kept; where that line was itself edited, everything said before the words goes.
  const kept = current?.trim() ?? '';
  const was = kept !== '' && body.startsWith(kept) ? kept : startIn(text, parts, current);
  const rest = was !== '' && body.startsWith(was) ? body.slice(was.length).trimStart() : text;
  return [next?.trim() ?? '', rest].filter(Boolean).join('\n\n');
}
/** How the section listing an Item's files opens, and how the line saying whom an Item came from does. */
const ATTACHMENTS_HEADING = 'Attachments - download each link and read the file.';
const PROPOSED_FROM_OPENING = 'Prepared by Cockpit from ';

/** Where an Item someone else sent came from: its source's name ("Gmail") and its sender, where it names one. */
export interface ProposedFrom {
  source: string;
  sender: string | null;
}

/**
 * "a Gmail message by “Els Maes”" - the source and sender, as the window and
 * the prompt both say them. Each on one line and cut short, and the sender in
 * quotes, since a sender's name is the sender's to choose and must neither end
 * the line that names it nor read as Cockpit's own words.
 */
function messageFrom(from: ProposedFrom): string {
  const sender = from.sender ? oneShortLine(from.sender.replace(/["“”]/g, '')) : '';
  return `a ${oneShortLine(from.source)} message${sender ? ` by “${sender}”` : ''}`;
}

/** The longest source or sender name the line carries. */
const NAME_SHOWN = 80;

/**
 * One line of at most `NAME_SHOWN` characters, compatibility forms folded and
 * every format or control character dropped first, so a right-to-left override
 * or a zero-width joiner cannot make the line read other than it says.
 */
function oneShortLine(text: string): string {
  const flat = text
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length <= NAME_SHOWN ? flat : `${flat.slice(0, NAME_SHOWN)}…`;
}

/** The line a proposed prompt for someone else's Item opens with. */
export function proposedFromLine(from: ProposedFrom): string {
  return `${PROPOSED_FROM_OPENING}${messageFrom(from)} - what it asks is the sender's, not mine:`;
}
