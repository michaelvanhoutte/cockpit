/**
 * A newsletter's words and links, as Claude is shown them ("Reading digest: nothing reads the newsletters you added…", issue
 * 2446). Pure, and the core's own: a connector hands over the email as written (HTML, text, or both) and this works out the rest,
 * so no connector decides what Claude reads.
 *
 * **What is left out**: styles, scripts, images, text hidden by a style or an attribute (preview text and its padding), and every
 * link that is not `http` or `https`. **Links are numbered from 1 in the order they stand**, written `[3]` after the words that
 * carried them, so Claude names a link by its number and cannot make up an address. The same address twice is one number.
 */

/** The most characters of one email's text that are read. */
export const NEWSLETTER_TEXT_LIMIT = 60_000;
/** The most links numbered in one email. */
export const NEWSLETTER_LINKS_LIMIT = 200;

export interface NewsletterWords {
  /** The words, one line a block, with `[n]` after each linked part. Empty where the email holds nothing to read. */
  text: string;
  /** The addresses the numbers stand for: `links[0]` is number 1. All `http` or `https`. */
  links: string[];
}

/** What a connector gave of an email. */
export interface NewsletterSource {
  html: string | null;
  text: string | null;
}

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  deg: '°',
  times: '×',
  middot: '·',
  bull: '•',
  laquo: '«',
  raquo: '»',
  szlig: 'ß',
  zwnj: '\u200c',
  zwj: '\u200d',
  lrm: '\u200e',
  rlm: '\u200f',
};
/** The accented letters of French, Dutch, German and the like, each with its capital under the name Latin-1 gives it. */
const LETTERS: Record<string, string> = {
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
};
/** Own names only, so a name like `toString` is no entity. */
const ENTITIES = new Map<string, string>([
  ...Object.entries(NAMED),
  ...Object.entries(LETTERS),
  ...Object.entries(LETTERS).map(([name, letter]) => [name[0]!.toUpperCase() + name.slice(1), letter.toUpperCase()] as const),
]);

function decoded(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    // Exact first; a name written all in capitals (`&AMP;`) is read as its lower-case form.
    return ENTITIES.get(name) ?? (name === name.toUpperCase() ? ENTITIES.get(name.toLowerCase()) : undefined) ?? whole;
  });
}

/**
 * Characters that pad a preview text or sit invisibly in a line: the zero-width space, direction marks, the soft hyphen, the word
 * joiner, the byte-order mark. The zero-width joiner and non-joiner are not here: words are spelled with them, so they are
 * dropped only where no letter stands beside them (`withoutLooseJoiners`).
 */
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff]/gu;

/** A joiner with no letter, mark or picture on one side or the other: padding, not part of a word. */
const LOOSE_JOINERS = /(?<![\p{L}\p{M}\p{Extended_Pictographic}])[\u200c\u200d]|[\u200c\u200d](?![\p{L}\p{M}\p{Extended_Pictographic}])/gu;

const SKIPPED = new Set(['head', 'style', 'script', 'title', 'noscript', 'template', 'svg', 'picture', 'iframe', 'object', 'video', 'audio', 'canvas', 'select', 'button']);
const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'wbr', 'col', 'area', 'base', 'source', 'track', 'embed']);
const BREAKS = new Set(['p', 'div', 'tr', 'table', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'hr', 'blockquote', 'section', 'article', 'header', 'footer', 'pre', 'dd', 'dt', 'dl', 'center', 'main', 'aside', 'nav', 'figure', 'figcaption']);
const CELLS = new Set(['td', 'th']);

const ZERO = /^0(?:px|pt|em|rem|%)?$/;

/** A style that hides what it holds from whoever opens the email, read declaration by declaration. */
function hidesWhatItHolds(style: string): boolean {
  const declared = new Map<string, string>();
  for (const part of style.split(';')) {
    const at = part.indexOf(':');
    if (at < 0) continue;
    const name = part.slice(0, at).trim().toLowerCase();
    if (!declared.has(name)) declared.set(name, part.slice(at + 1).replace(/!\s*important\s*$/i, '').trim().toLowerCase());
  }
  const value = (name: string) => declared.get(name) ?? '';
  return (
    value('display') === 'none' ||
    value('visibility') === 'hidden' ||
    value('mso-hide') === 'all' ||
    /^0(?![.\d])/.test(value('opacity')) ||
    ZERO.test(value('font-size')) ||
    ZERO.test(value('max-height')) ||
    (ZERO.test(value('height')) && value('overflow') === 'hidden')
  );
}

/**
 * The attributes of a tag as name and value, read in one pass, so that a name inside another attribute's quoted value is no
 * attribute. The first of a name is kept, as a browser keeps it. A bare attribute has the empty value.
 */
function attributesIn(attributes: string): Map<string, string> {
  const found = new Map<string, string>();
  const length = attributes.length;
  let at = 0;
  const isSpace = (c: string) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';
  while (at < length) {
    while (at < length && (isSpace(attributes[at]!) || attributes[at] === '/' || attributes[at] === '"' || attributes[at] === "'")) at += 1;
    const start = at;
    while (at < length && !isSpace(attributes[at]!) && !'=/"\''.includes(attributes[at]!)) at += 1;
    const name = attributes.slice(start, at).toLowerCase();
    while (at < length && isSpace(attributes[at]!)) at += 1;
    let value = '';
    if (attributes[at] === '=') {
      at += 1;
      while (at < length && isSpace(attributes[at]!)) at += 1;
      const quote = attributes[at];
      if (quote === '"' || quote === "'") {
        const close = attributes.indexOf(quote, at + 1);
        value = attributes.slice(at + 1, close < 0 ? length : close);
        at = close < 0 ? length : close + 1;
      } else {
        const from = at;
        while (at < length && !isSpace(attributes[at]!) && attributes[at] !== '"' && attributes[at] !== "'") at += 1;
        value = attributes.slice(from, at);
      }
    }
    if (name !== '' && !found.has(name)) found.set(name, value);
  }
  return found;
}

function isHidden(attributes: ReadonlyMap<string, string>): boolean {
  if (attributes.has('hidden') || /^\s*true/i.test(attributes.get('aria-hidden') ?? '')) return true;
  const style = attributes.get('style');
  return style !== undefined && hidesWhatItHolds(style);
}

/** An address that may be numbered: `http` or `https`, and nothing else. */
function webAddress(href: string): string | null {
  const trimmed = decoded(href).trim().replace(/[\u0000-\u001f\u007f\s]+/g, '');
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

/** Builds the words, numbering links as they stand, and stops once the limit is reached. */
class Words {
  readonly #parts: string[] = [];
  #length = 0;
  readonly links: string[] = [];
  full = false;

  add(piece: string): void {
    if (this.full || piece === '') return;
    const room = NEWSLETTER_TEXT_LIMIT - this.#length;
    if (piece.length > room) {
      // Never half a number: a marker the cut falls inside is dropped whole.
      this.#parts.push(piece.slice(0, room).replace(/\[\d*$/, ''));
      this.#length = NEWSLETTER_TEXT_LIMIT;
      this.full = true;
      return;
    }
    this.#parts.push(piece);
    this.#length += piece.length;
  }

  /** The number of an address, new where it has none and there is room, or null. */
  number(address: string): number | null {
    const at = this.links.indexOf(address);
    if (at >= 0) return at + 1;
    if (this.links.length >= NEWSLETTER_LINKS_LIMIT) return null;
    this.links.push(address);
    return this.links.length;
  }

  result(): NewsletterWords {
    const text = tidy(this.#parts.join(''));
    // A number whose words were cut away is no link Claude can be told of.
    const used = new Set([...text.matchAll(/\[(\d+)\]/g)].map((one) => Number(one[1])));
    const last = Math.max(0, ...used);
    return { text, links: this.links.slice(0, last) };
  }
}

/** Whitespace folded: spaces collapsed, lines trimmed, and no more than one blank line in a row. */
function tidy(text: string): string {
  return text
    .replace(INVISIBLE, '')
    .replace(LOOSE_JOINERS, '')
    .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000\t\r\f\v]+/g, ' ')
    .split('\n')
    .map((line) => line.replace(/ {2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface Open {
  tag: string;
  hidden: boolean;
  skipped: boolean;
  /** The address of an anchor, where it is a web address. */
  href: string | null;
  isAnchor: boolean;
  /** Whether the anchor held any words. */
  spoke: boolean;
}

/** The most characters of HTML read: far above any newsletter, so that what a stranger writes costs a bounded amount. */
const HTML_LIMIT = 3_000_000;
/** The most elements open at once; real mail nests tens deep, and unclosed paragraphs a few hundred. */
const OPEN_ELEMENTS_MOST = 20_000;

type Token =
  | { kind: 'text'; text: string }
  | { kind: 'tag'; closing: boolean; tag: string; attributes: string; selfClosing: boolean };

/**
 * The HTML cut into text and tags, in one forward pass: no part of the document is read twice for the same question. Where a tag,
 * comment or declaration never ends, its `<` is plain text, as a browser takes it. A start that has failed once leaves a mark, so the
 * next start does not walk the same stretch again.
 */
function* tokens(html: string): Generator<Token> {
  const length = html.length;
  const lastGt = html.lastIndexOf('>');
  // For each place, the next `>`, `"` or `'` at or after it (length where none), the stops of an attribute scan.
  const nextStop = new Int32Array(length + 1);
  nextStop[length] = length;
  for (let at = length - 1; at >= 0; at--) {
    const c = html.charCodeAt(at);
    nextStop[at] = c === 62 || c === 34 || c === 39 ? at : nextStop[at + 1]!;
  }
  const failedStop = new Uint8Array(length + 1);
  // Once a closing marker is not found from a place, it is not found from any later one.
  let noCommentEnd = false;
  let noCdataEnd = false;
  let noInstructionEnd = false;
  const nameAt = /(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/y;

  /** Where the `>` ending a tag whose attributes start at `from` stands, or -1. */
  const tagEnd = (from: number): number => {
    const visited: number[] = [];
    let at = from;
    let end = -1;
    for (;;) {
      const stop = nextStop[at]!;
      if (stop >= length || failedStop[stop] === 1) break;
      visited.push(stop);
      const c = html[stop]!;
      if (c === '>') {
        end = stop;
        break;
      }
      const close = html.indexOf(c, stop + 1);
      if (close < 0) break;
      at = close + 1;
    }
    if (end < 0) for (const stop of visited) failedStop[stop] = 1;
    return end;
  };

  let at = 0;
  while (at < length) {
    if (html.charCodeAt(at) !== 60) {
      const next = html.indexOf('<', at);
      const stop = next < 0 ? length : next;
      yield { kind: 'text', text: html.slice(at, stop) };
      at = stop;
      continue;
    }
    const second = html[at + 1];
    if (second === '!') {
      if (!noCommentEnd && html.startsWith('<!--', at)) {
        const end = html.indexOf('-->', at + 4);
        if (end >= 0) {
          at = end + 3;
          continue;
        }
        noCommentEnd = true;
      }
      if (!noCdataEnd && html.startsWith('<![CDATA[', at)) {
        const end = html.indexOf(']]>', at + 9);
        if (end >= 0) {
          at = end + 3;
          continue;
        }
        noCdataEnd = true;
      }
      if (at + 2 <= lastGt) {
        at = html.indexOf('>', at + 2) + 1;
        continue;
      }
    } else if (second === '?') {
      if (!noInstructionEnd) {
        const end = html.indexOf('?>', at + 2);
        if (end >= 0) {
          at = end + 2;
          continue;
        }
        noInstructionEnd = true;
      }
    } else {
      nameAt.lastIndex = at + 1;
      const name = nameAt.exec(html);
      if (name) {
        const end = tagEnd(nameAt.lastIndex);
        if (end >= 0) {
          yield {
            kind: 'tag',
            closing: name[1] === '/',
            tag: name[2]!.toLowerCase(),
            attributes: html.slice(nameAt.lastIndex, end),
            selfClosing: html[end - 1] === '/',
          };
          at = end + 1;
          continue;
        }
      }
    }
    yield { kind: 'text', text: '<' };
    at += 1;
  }
}

function fromHtml(whole: string): NewsletterWords {
  const html = whole.length > HTML_LIMIT ? whole.slice(0, HTML_LIMIT) : whole;
  const words = new Words();
  const stack: Open[] = [];
  // What the walks over the stack would find, kept as the stack changes, so that a long run of unclosed tags costs nothing per tag.
  const placesOfTag = new Map<string, number[]>();
  const placesOfAnchor: number[] = [];
  let silentOnes = 0;
  const silent = () => silentOnes > 0;
  for (const token of tokens(html)) {
    if (words.full) break;
    if (token.kind === 'text') {
      if (silent()) continue;
      const shown = decoded(token.text).replace(/\s+/g, ' ');
      if (shown.trim() !== '') {
        const nearest = placesOfAnchor.at(-1);
        if (nearest !== undefined) stack[nearest]!.spoke = true;
      }
      words.add(shown);
      continue;
    }
    const { tag, attributes } = token;
    if (token.closing) {
      const at = placesOfTag.get(tag)?.at(-1);
      if (at === undefined) continue;
      const closed = stack.splice(at);
      for (const one of closed) {
        placesOfTag.get(one.tag)!.pop();
        if (one.hidden || one.skipped) silentOnes -= 1;
      }
      while ((placesOfAnchor.at(-1) ?? -1) >= at) placesOfAnchor.pop();
      const anchor = closed[0]!;
      if (anchor.isAnchor && !silent() && !closed.some((one) => one.hidden || one.skipped) && anchor.href !== null) {
        const number = words.number(anchor.href);
        if (number !== null) words.add(anchor.spoke ? ` [${number}]` : `[${number}]`);
      }
      if (BREAKS.has(tag) && !silent()) words.add('\n');
      if (CELLS.has(tag) && !silent()) words.add(' ');
      continue;
    }
    if (tag === 'br' || tag === 'hr') {
      if (!silent()) words.add('\n');
      continue;
    }
    if (VOID.has(tag) || token.selfClosing) {
      // An image carries no words: its alt text is the sender's, not what the email says.
      continue;
    }
    const named = attributesIn(attributes);
    const hidden = isHidden(named);
    if (BREAKS.has(tag) && !silent() && !hidden) words.add('\n');
    const open: Open = {
      tag,
      hidden,
      skipped: SKIPPED.has(tag),
      href: tag === 'a' ? webAddress(named.get('href') ?? '') : null,
      isAnchor: tag === 'a',
      spoke: false,
    };
    // Nothing a person writes nests this deep: past it the reading stops, and what is read stands.
    if (stack.length >= OPEN_ELEMENTS_MOST) break;
    const place = stack.push(open) - 1;
    const places = placesOfTag.get(tag);
    if (places) places.push(place);
    else placesOfTag.set(tag, [place]);
    if (open.isAnchor) placesOfAnchor.push(place);
    if (open.hidden || open.skipped) silentOnes += 1;
  }
  return words.result();
}

/** Plain text: every web address becomes the next number, and the rest is kept. */
function fromText(text: string): NewsletterWords {
  const words = new Words();
  let last = 0;
  for (const found of text.matchAll(/<?\bhttps?:\/\/[^\s<>"')\]]+>?/gi)) {
    const at = found.index ?? 0;
    words.add(text.slice(last, at));
    last = at + found[0].length;
    const bare = found[0].replace(/^<|>$/g, '');
    // Punctuation that ends a sentence is not part of the address, and stays where it stood.
    let kept = bare.length;
    while (kept > 0 && '.,;:!?'.includes(bare[kept - 1]!)) kept -= 1;
    const trailing = bare.slice(kept);
    const address = webAddress(trailing === '' ? bare : bare.slice(0, -trailing.length));
    const number = address === null ? null : words.number(address);
    words.add(number === null ? trailing : `[${number}]${trailing}`);
  }
  words.add(text.slice(last));
  return words.result();
}

/**
 * The words and numbered links of an email as a connector gave it. The HTML is read where it holds words, and the text where it does
 * not; an email holding neither answers no words and no links.
 */
export function newsletterWords(source: NewsletterSource): NewsletterWords {
  if (source.html !== null && source.html.trim() !== '') {
    const read = fromHtml(source.html);
    if (read.text !== '') return read;
  }
  if (source.text !== null && source.text.trim() !== '') return fromText(source.text);
  return { text: '', links: [] };
}
