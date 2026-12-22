import { TITLE_LENGTH } from '@cockpit/shared';

/**
 * A story's words as they become an Item's ("Reading digest: nothing reads the newsletters you added…", issue 2446). A newsletter is
 * written by a stranger and Claude copies from it, so a title or summary may hold formatting or a link. **The summary is drawn as
 * plain text**: every character Markdown reads is escaped, and a web address is broken after its scheme so no part of it becomes a
 * link. A title is plain text already. The story keeps its words as Claude gave them; only the Item's copy is escaped.
 */

/** What the story's summary is cut to, in characters, before it is escaped. */
export const SUMMARY_LENGTH = 600;

/** The longest article address sent to Claude to be summarised: Anthropic's web fetch refuses a longer one, so such a story keeps its place's description. */
export const ARTICLE_ADDRESS_LENGTH_MOST = 250;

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
 * An Item's title from a story's: one line, cut to the length an Item's title may be. **Not escaped**: a title is drawn as plain
 * text on a card and in the form, so an escape would show as a backslash. Where another part of Cockpit writes a title into Markdown
 * (a merge writes it as a heading), it is read as Markdown, as the subject of any email an Item is made from is.
 */
export function itemTitleOf(title: string): string {
  return [...title.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, TITLE_LENGTH).join('').trim();
}

/** An Item's description from a story's summary: cut to `SUMMARY_LENGTH` characters, then escaped. */
export function itemDescriptionOf(summary: string): string {
  return escapedWords([...summary.trim()].slice(0, SUMMARY_LENGTH).join(''));
}

/** An address an Item may link to: `http` or `https`, at most 2,000 characters. */
export function webAddressOf(address: string | null): string | null {
  if (address === null || address.length > 2_000) return null;
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? address : null;
  } catch {
    return null;
  }
}
