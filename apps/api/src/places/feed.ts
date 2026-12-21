/**
 * A feed's posts, read as far as they can be ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue
 * 2452). RSS and Atom, from the text of one answer. Pure.
 *
 * **Nothing in the feed is followed**: a definition it names from outside (`<!DOCTYPE … SYSTEM …>`, `<!ENTITY …>`) is dropped unread and
 * its entities are never expanded, so no address in a feed is fetched by reading it. Only the posts that arrived whole are used: a feed
 * cut off at 2 MB gives the posts before the cut. Formatting in a title or description is dropped, leaving plain text.
 */

/** A post as the feed gave it. `at` is when it was posted, or null where the feed said none. */
export interface Post {
  /** The post's own id, else its link, else its title: what says it is the same post tomorrow. */
  id: string;
  title: string;
  /** The post's address, only where it is an `http` or `https` one. */
  link: string | null;
  /** The feed's own description, in plain words, or ''. */
  description: string;
  at: string | null;
  /** For a place that counts them (Hacker News): the votes, and the discussion's address, which is where the post is talked about. */
  votes?: number | null;
  discussion?: string | null;
}

export interface Feed {
  title: string;
  posts: Post[];
}

/** The most posts one read of a feed gives, whatever it holds. */
export const POSTS_READ_MOST = 300;
export const TITLE_MOST = 300;
export const DESCRIPTION_MOST = 1_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

/** `&amp;`, `&#38;` and `&#x26;` as the character; any other entity is left as it is, never looked up. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1]!.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Formatting dropped, entities decoded, white space as one space. */
function plain(text: string): string {
  const withoutTags = text.replace(/<[^>]*>/g, ' ');
  return decodeEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

/** The text inside an element's tags, where it was written as text (entities) or as CDATA (taken as it is, which may hold markup). */
function textOf(inner: string): string {
  const parts: string[] = [];
  let rest = inner;
  for (;;) {
    const start = rest.indexOf('<![CDATA[');
    if (start < 0) {
      parts.push(plain(decodeEntities(rest)));
      break;
    }
    parts.push(plain(decodeEntities(rest.slice(0, start))));
    const end = rest.indexOf(']]>', start);
    if (end < 0) {
      parts.push(plain(rest.slice(start + 9)));
      break;
    }
    parts.push(plain(rest.slice(start + 9, end)));
    rest = rest.slice(end + 3);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function firstElement(block: string, names: readonly string[]): { attributes: string; inner: string } | null {
  for (const name of names) {
    const escaped = name.replace(/[:.]/g, (c) => `\\${c}`);
    const full = new RegExp(`<${escaped}(\\s[^>]*)?>([\\s\\S]*?)</${escaped}\\s*>`, 'i').exec(block);
    if (full) return { attributes: full[1] ?? '', inner: full[2] ?? '' };
    const empty = new RegExp(`<${escaped}(\\s[^>]*?)?/>`, 'i').exec(block);
    if (empty) return { attributes: empty[1] ?? '', inner: '' };
  }
  return null;
}

function attribute(attributes: string, name: string): string | null {
  const found = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(attributes);
  return found ? decodeEntities(found[2] ?? found[3] ?? '') : null;
}

function webAddress(text: string | null): string | null {
  if (text === null || text === '') return null;
  try {
    const url = new URL(text.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** The post's link: an Atom `<link href>` (the alternate one first), or RSS's `<link>address</link>`. */
function linkOf(block: string): string | null {
  const atom = [...block.matchAll(/<link(\s[^>]*?)\/?>/gi)].map((one) => one[1] ?? '').filter((one) => attribute(one, 'href') !== null);
  if (atom.length > 0) {
    const chosen = atom.find((one) => (attribute(one, 'rel') ?? 'alternate') === 'alternate') ?? atom[0]!;
    return webAddress(attribute(chosen, 'href'));
  }
  const rss = firstElement(block, ['link']);
  return rss ? webAddress(textOf(rss.inner)) : null;
}

function timeOf(block: string): string | null {
  const element = firstElement(block, ['pubDate', 'published', 'dc:date', 'updated']);
  if (!element) return null;
  const parsed = new Date(textOf(element.inner));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function cut(text: string, most: number): string {
  const letters = [...text];
  return letters.length <= most ? text : `${letters.slice(0, most - 1).join('').trimEnd()}…`;
}

/** What names the root of the document, past a prolog, comments and a definition nobody follows. */
function rootOf(text: string): string | null {
  const without = text
    .replace(/^﻿/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '');
  const found = /<([a-z][\w:.-]*)/i.exec(without);
  return found ? found[1]!.toLowerCase() : null;
}

/** The feed in an answer's text, or null where it is no RSS or Atom document. */
export function parseFeed(text: string): Feed | null {
  const root = rootOf(text);
  if (root === null || !['rss', 'feed', 'rdf:rdf', 'atom:feed'].includes(root)) return null;
  const body = text.replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const wholePosts = [...body.matchAll(/<(item|entry)(\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi)];
  const firstAt = wholePosts[0]?.index ?? body.length;
  const header = firstElement(body.slice(0, firstAt), ['title']);
  const posts: Post[] = [];
  for (const one of wholePosts) {
    if (posts.length >= POSTS_READ_MOST) break;
    const block = one[3] ?? '';
    const title = cut(textOf(firstElement(block, ['title'])?.inner ?? ''), TITLE_MOST);
    if (title === '') continue;
    const link = linkOf(block);
    const own = firstElement(block, ['guid', 'id']);
    const ownId = own ? textOf(own.inner).slice(0, 500) : '';
    const description = cut(textOf(firstElement(block, ['description', 'summary', 'content:encoded', 'content'])?.inner ?? ''), DESCRIPTION_MOST);
    posts.push({ id: ownId !== '' ? ownId : (link ?? `title:${title}`), title, link, description, at: timeOf(block) });
  }
  return { title: cut(textOf(header?.inner ?? ''), TITLE_MOST), posts };
}

/** The feeds a page names in its `<head>`, in the order it names them, as written. */
export function feedsNamedBy(html: string): string[] {
  const named: string[] = [];
  for (const one of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attributes = one[1] ?? '';
    const rel = (attribute(attributes, 'rel') ?? '').toLowerCase().split(/\s+/);
    const type = (attribute(attributes, 'type') ?? '').toLowerCase();
    const href = attribute(attributes, 'href');
    if (href !== null && href !== '' && rel.includes('alternate') && /^application\/(rss|atom)\+xml/.test(type)) named.push(href);
  }
  return named;
}

/** The newest post: by its time where it has one, otherwise the first the feed lists. */
export function newestOf(posts: readonly Post[]): Post | null {
  let newest: Post | null = null;
  for (const post of posts) {
    if (newest === null || (post.at !== null && (newest.at === null || post.at > newest.at))) newest = post;
  }
  return newest;
}
