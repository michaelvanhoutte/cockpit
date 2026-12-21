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

/** Each span from `open` to `close` dropped; an `open` never closed drops the rest. One pass, whatever the text holds. */
function withoutSpans(text: string, open: string, close: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const start = text.indexOf(open, from);
    if (start < 0) return out + text.slice(from);
    out += text.slice(from, start);
    const end = text.indexOf(close, start + open.length);
    // An open that is never closed is text, as it is in a reader that does not know it.
    if (end < 0) return out + text.slice(start);
    from = end + close.length;
  }
}

/** Every tag (`<` and a letter, `/`, `!` or `?`, up to `>`) dropped, each leaving a space; a `<` that opens no tag is text. One pass. */
function withoutTags(text: string): string {
  let out = '';
  let from = 0;
  let search = 0;
  for (;;) {
    const open = text.indexOf('<', search);
    if (open < 0) return out + text.slice(from);
    if (!/[a-z/!?]/i.test(text[open + 1] ?? '')) {
      search = open + 1;
      continue;
    }
    const close = text.indexOf('>', open + 1);
    if (close < 0) return out + text.slice(from);
    out += `${text.slice(from, open)} `;
    from = close + 1;
    search = from;
  }
}

/** Comments and definitions dropped (the prolog names no element, so it needs no dropping): a definition is never followed, so what it names is never fetched. One pass each. */
function withoutDefinitions(text: string): string {
  const noComments = withoutSpans(text.replace(/^\uFEFF/, ''), '<!--', '-->');
  const doctype = /<!DOCTYPE/gi;
  let out = '';
  let from = 0;
  for (;;) {
    doctype.lastIndex = from;
    const found = doctype.exec(noComments);
    if (!found) return out + noComments.slice(from);
    out += noComments.slice(from, found.index);
    let at = found.index + 9;
    while (at < noComments.length && noComments[at] !== '>' && noComments[at] !== '[') at++;
    if (at >= noComments.length) return out + noComments.slice(found.index);
    if (noComments[at] === '[') {
      const inner = noComments.indexOf(']', at);
      if (inner < 0) return out + noComments.slice(found.index);
      at = noComments.indexOf('>', inner);
      if (at < 0) return out + noComments.slice(found.index);
    }
    from = at + 1;
  }
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Text written with entities: decoded once, and where that left markup (an escaped HTML description), the markup dropped and what it held decoded. */
function escapedText(text: string): string {
  const once = decodeEntities(text);
  const stripped = withoutTags(once);
  return squash(stripped === once ? once : decodeEntities(stripped));
}

/** The text inside an element's tags, where it was written as text (entities) or as CDATA (taken as it is, which may hold markup). */
function textOf(inner: string): string {
  const parts: string[] = [];
  let from = 0;
  for (;;) {
    const start = inner.indexOf('<![CDATA[', from);
    if (start < 0) {
      parts.push(escapedText(inner.slice(from)));
      break;
    }
    parts.push(escapedText(inner.slice(from, start)));
    const end = inner.indexOf(']]>', start);
    if (end < 0) {
      parts.push(squash(decodeEntities(withoutTags(inner.slice(start + 9)))));
      break;
    }
    parts.push(squash(decodeEntities(withoutTags(inner.slice(start + 9, end)))));
    from = end + 3;
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

const escapedName = (name: string): string => name.replace(/[:.]/g, (c) => `\\${c}`);

/** The first element of a name (the first of `names` that is there): its attributes and what it holds. Each search is one pass. */
function firstElement(block: string, names: readonly string[]): { attributes: string; inner: string } | null {
  for (const name of names) {
    const escaped = escapedName(name);
    const open = new RegExp(`<${escaped}(?=[\\s/>])`, 'i').exec(block);
    if (!open) continue;
    const tagEnd = block.indexOf('>', open.index);
    if (tagEnd < 0) continue;
    const attributes = block.slice(open.index + 1 + name.length, tagEnd);
    if (attributes.endsWith('/')) return { attributes, inner: '' };
    const closing = new RegExp(`</${escaped}\\s*>`, 'gi');
    closing.lastIndex = tagEnd + 1;
    const close = closing.exec(block);
    if (close) return { attributes, inner: block.slice(tagEnd + 1, close.index) };
  }
  return null;
}

/** The attributes of each `<name …>` start tag, in order. One pass. */
function startTags(text: string, name: string): string[] {
  const found: string[] = [];
  const open = new RegExp(`<${name}(?=[\\s/>])`, 'gi');
  for (;;) {
    const one = open.exec(text);
    if (!one) return found;
    const end = text.indexOf('>', one.index);
    if (end < 0) return found;
    found.push(text.slice(one.index + 1 + name.length, end));
    open.lastIndex = end + 1;
  }
}

/** Each whole `<item>` or `<entry>` of the text, with where it began. One pass: a kind with no closing tag left ends its search. */
function wholePostsOf(body: string): { index: number; block: string }[] {
  const posts: { index: number; block: string }[] = [];
  const start = /<(item|entry)(?=[\s>])/gi;
  const closing = { item: /<\/item\s*>/gi, entry: /<\/entry\s*>/gi };
  const noMore = new Set<string>();
  for (;;) {
    const one = start.exec(body);
    if (!one) return posts;
    const name = one[1]!.toLowerCase() as 'item' | 'entry';
    const tagEnd = body.indexOf('>', one.index);
    if (tagEnd < 0) return posts;
    start.lastIndex = tagEnd + 1;
    if (noMore.has(name) || body[tagEnd - 1] === '/') continue;
    closing[name].lastIndex = tagEnd + 1;
    const close = closing[name].exec(body);
    if (!close) {
      noMore.add(name);
      continue;
    }
    posts.push({ index: one.index, block: body.slice(tagEnd + 1, close.index) });
    start.lastIndex = close.index + close[0].length;
  }
}

function attribute(attributes: string, name: string): string | null {
  // The name stands alone (not the end of `data-href`), and its value is quoted or, as minified pages write it, bare.
  const found = new RegExp(`(?:^|[\\s"'/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attributes);
  return found ? decodeEntities(found[1] ?? found[2] ?? found[3] ?? '') : null;
}

function webAddress(text: string | null): string | null {
  if (text === null || text === '') return null;
  try {
    const url = new URL(text.trim());
    // Longer than a store row should hold for an address: no link at all.
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.href.length <= 2_000 ? url.href : null;
  } catch {
    return null;
  }
}

/** The post's link: an Atom `<link href>` (the alternate one first), or RSS's `<link>address</link>`. */
function linkOf(block: string): string | null {
  const atom = startTags(block, 'link').filter((one) => attribute(one, 'href') !== null);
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
  // A year past 9999 has no four-digit form, which the store would refuse.
  return Number.isNaN(parsed.getTime()) || parsed.getUTCFullYear() > 9999 || parsed.getUTCFullYear() < 1 ? null : parsed.toISOString();
}

function cut(text: string, most: number): string {
  const letters = [...text];
  return letters.length <= most ? text : `${letters.slice(0, most - 1).join('').trimEnd()}…`;
}

/** What names the root of the document, past a prolog, comments and a definition nobody follows. */
function rootOf(clean: string): string | null {
  const found = /<([a-z][\w:.-]*)/i.exec(clean);
  return found ? found[1]!.toLowerCase() : null;
}

/** The feed in an answer's text, or null where it is no RSS or Atom document. */
export function parseFeed(text: string): Feed | null {
  const body = withoutDefinitions(text);
  const root = rootOf(body);
  if (root === null || !['rss', 'feed', 'rdf:rdf', 'atom:feed'].includes(root)) return null;
  const wholePosts = wholePostsOf(body);
  const firstAt = wholePosts[0]?.index ?? body.length;
  const header = firstElement(body.slice(0, firstAt), ['title']);
  const posts: Post[] = [];
  for (const one of wholePosts) {
    if (posts.length >= POSTS_READ_MOST) break;
    const block = one.block;
    const title = cut(textOf(firstElement(block, ['title'])?.inner ?? ''), TITLE_MOST);
    if (title === '') continue;
    const link = linkOf(block);
    const own = firstElement(block, ['guid', 'id']);
    const ownId = own ? textOf(own.inner).slice(0, 500) : '';
    const description = cut(textOf(firstElement(block, ['description', 'summary', 'content:encoded', 'content'])?.inner ?? ''), DESCRIPTION_MOST);
    posts.push({ id: ownId !== '' ? ownId : (link ?? `title:${title}`).slice(0, 500), title, link, description, at: timeOf(block) });
  }
  return { title: cut(textOf(header?.inner ?? ''), TITLE_MOST), posts };
}

/** The feeds a page names in its `<head>`, in the order it names them, as written. */
export function feedsNamedBy(html: string): string[] {
  const named: string[] = [];
  for (const attributes of startTags(withoutSpans(html, '<!--', '-->'), 'link')) {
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
