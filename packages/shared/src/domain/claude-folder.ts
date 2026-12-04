import type { ClaudeDestination } from './claude-send.js';

/**
 * The folder a start opens in ("Send to Claude: every send asks for a folder
 * path: open a start in the repository its last session reported", issue 2146, a
 * child of issue 2109). **Nobody types it**: Claude's *On it* report says where
 * the session works, a Claude Code worktree is cut back to its repository, and
 * the start the send used keeps it, so the next send with that start opens there.
 * The folder is untrusted input from an MCP client, so it is read here before it
 * is stored, and what the window draws of it is text only.
 */

/** The longest folder a report may carry, a path being as long as the machine makes it. */
export const CLAUDE_FOLDER_LIMIT = 1000;

/**
 * What a folder may not contain: a control character, a character that draws nothing or changes the order text is drawn in
 * (zero-width space, direction marks and overrides, word joiner, byte order mark), or a line or paragraph separator.
 * Zero-width joiners stay, since emoji and Persian or Indic names need them.
 */
const NOT_A_PATH_CHARACTER = /[\p{Cc}\u200b\u200e\u200f\u061c\u202a-\u202e\u2060-\u2069\ufeff\u2028\u2029]/u;

/** A `.` or `..` segment, which names a folder other than the one the last name says. */
const DOT_SEGMENT = /(?:^|[\\/])\.\.?(?:[\\/]|$)/;

/**
 * An absolute path on this machine: a Windows drive (`C:\` or `C:/`) or a POSIX root (`/`).
 * **Never a network share** (two separators first, `\\server\share`, `//server/share`, `\\?\…`): a
 * session's word must not make Claude's app reach another machine, which the line draws only by its last name.
 */
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\/(?![\\/]))/;

/**
 * Why a reported folder is no folder to open in, in words the model can act on;
 * null where it is one. Read as it was given, so a line break at its end is
 * refused rather than trimmed away.
 */
export function claudeFolderRefusal(folder: string): string | null {
  const wanted =
    'folder must be the absolute path of the folder you are working in (a drive path or one starting with /, not a network share, with no . or .. in it), at most 1,000 characters, with no control, invisible or direction-changing characters.';
  if (folder.length > CLAUDE_FOLDER_LIMIT || NOT_A_PATH_CHARACTER.test(folder)) return wanted;
  const given = folder.trim();
  return ABSOLUTE.test(given) && !DOT_SEGMENT.test(given) ? null : wanted;
}

/** A Claude Code worktree sits at `<repository>/.claude/worktrees/<name>`, with either separator. */
const WORKTREE = /[\\/]\.claude[\\/]worktrees(?:[\\/].*)?$/i;

/**
 * The repository a reported folder belongs to: a Claude Code worktree is cut back
 * to the repository it was made from, and any other folder is kept as it is
 * (less spaces around it and separators at its end). Pure. A worktree made by
 * hand somewhere else is kept as reported.
 */
export function repositoryOf(folder: string): string {
  const given = folder.trim();
  const cut = given.replace(WORKTREE, '');
  const kept = cut.replace(/[\\/]+$/, '');
  // Cut back to the very root, which the pattern's own separator removed: `C:` is the drive, `` the POSIX root.
  if (kept === '' && given.startsWith('/')) return '/';
  if (/^[A-Za-z]:$/.test(kept)) return `${kept}${given.includes('/') && !given.includes('\\') ? '/' : '\\'}`;
  return kept === '' ? given : kept;
}

/** The longest last name the window draws. */
const NAME_SHOWN = 60;

/** Characters that change the order text is drawn in, or nothing at all: dropped so a folder's name reads as it is written. */
const BIDI_AND_INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/**
 * The last name of a folder, for *Opens in …*: what the person recognises it by.
 * Drawn as text only, with the characters that reorder it removed and cut short,
 * so a path made to look like another cannot. A root, which has no name, is named by itself.
 */
export function folderName(folder: string): string {
  const parts = folder.split(/[\\/]/).filter((part) => part !== '');
  const last = (parts.length > 0 ? parts[parts.length - 1]! : folder).replace(BIDI_AND_INVISIBLE, '').trim();
  return last.length <= NAME_SHOWN ? last : `${last.slice(0, NAME_SHOWN)}…`;
}

/**
 * The line beside the send window's buttons: where the send opens. *Opens in
 * Cockpit* where the start that is on knows its repository, and where it does not
 * (or none is on) Claude asks, under its prompt, as for any new prompt: *Choose the
 * repository in Claude* in Code, *the folder* in Cowork.
 */
export function opensInLine(destination: ClaudeDestination, folder: string | null | undefined): string {
  const name = folder ? folderName(folder) : '';
  if (name !== '') return `Opens in ${name}`;
  return destination === 'code' ? 'Choose the repository in Claude' : 'Choose the folder in Claude';
}
