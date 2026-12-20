import { TITLE_LENGTH } from '@cockpit/shared';

/**
 * A story's words as they become an Item's ("Reading digest: nothing reads the newsletters you added…", issue 2446). A newsletter is
 * written by a stranger and Claude copies from it, so a title or summary may hold formatting or a link. **They are drawn as plain
 * text**: every character Markdown reads is escaped, and a web address is broken after its scheme so no part of it becomes a link.
 * The story keeps its words as Claude gave them; only the Item's copy is escaped.
 */

/** What the story's summary is cut to, in characters, before it is escaped. */
export const SUMMARY_LENGTH = 600;

/** Each of these written after a backslash is the character itself, as Markdown spells it (`plain-words.ts` reads the same set back). */
const ESCAPED = '\\`*_{}[]()#+.!<>~-|';

/** One character as it is written, or the same character after a backslash. */
function escapedCharacter(character: string, next: string | undefined, after: string | undefined): string {
  if (ESCAPED.includes(character)) return `\\${character}`;
  // A scheme's colon, so `https://example.com` is not a link however a reader draws it.
  if (character === ':' && next === '/' && after === '/') return '\\:';
  return character;
}

/** The text as plain words in Markdown: formatting and links in it are escaped, and one line stays one line. */
export function escapedWords(text: string): string {
  const characters = [...text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()];
  return characters.map((character, at) => escapedCharacter(character, characters[at + 1], characters[at + 2])).join('');
}

/**
 * An Item's title from a story's: escaped, and cut so that it, escapes and all, is at most the length an Item's title may be. It is
 * cut between characters, never between an escape and the character it escapes.
 */
export function itemTitleOf(title: string): string {
  const characters = [...title.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()];
  let kept = '';
  for (const [at, character] of characters.entries()) {
    const written = escapedCharacter(character, characters[at + 1], characters[at + 2]);
    if (kept.length + written.length > TITLE_LENGTH) break;
    kept += written;
  }
  return kept.trim();
}

/** An Item's description from a story's summary: cut to `SUMMARY_LENGTH` characters, then escaped. */
export function itemDescriptionOf(summary: string): string {
  return escapedWords([...summary.trim()].slice(0, SUMMARY_LENGTH).join(''));
}
