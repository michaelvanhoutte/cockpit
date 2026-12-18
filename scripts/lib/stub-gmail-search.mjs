//
// Gmail's search box, for the stand-in mailbox (stub-issuer.mjs).
//
// **It understands a small set of words and refuses the rest.** Real Gmail
// understands many more; answering an unknown word with an empty list would let
// code written against this mailbox quietly find nothing, so the word is named in
// an error instead ("Local development: the made-up mailbox has no newsletters…",
// issue 2440). Pure: the present moment is passed in, never read here.
//
// The words:
//
//   after:  before:      a date (2026/12/18 or 2026-12-18, at midnight UTC) or epoch seconds;
//                        after is on or after it, before is strictly earlier
//   newer_than: older_than:   Nd, Nm or Ny (a month is 30 days, a year 365)
//   from:                part of the From header, name or address, any case
//   subject:             a word or a "quoted phrase" of the subject, any case
//   in:                  inbox, sent, drafts, spam, trash or anywhere
//
// Terms next to each other must all hold. `OR` joins the terms either side of
// it and binds tighter than that, as Gmail does: `a b OR c` is `a` and (`b` or
// `c`). `-` before a term or a bracket turns it round. A field takes a bracket
// too: `from:(a OR b)`.
//

/** A search the mailbox does not understand, naming the term it stopped at. */
export class UnsupportedSearch extends Error {
  constructor(term) {
    super(`Unsupported search term "${term}"`);
    this.term = term;
  }
}

const FIELDS = new Set(['after', 'before', 'newer_than', 'older_than', 'from', 'subject', 'in']);
const FOLDERS = { inbox: 'INBOX', sent: 'SENT', drafts: 'DRAFT', spam: 'SPAM', trash: 'TRASH' };
const DAY = 86_400_000;
const AGE_UNITS = { d: DAY, m: 30 * DAY, y: 365 * DAY };

/** The tree a search is, or an UnsupportedSearch naming what it could not read. */
export function parseSearch(text) {
  const reading = { text, at: 0 };
  const tree = readAll(reading, null);
  if (reading.at < text.length) throw new UnsupportedSearch(')');
  return tree;
}

/** Whether a message answers the search. `now` is epoch milliseconds. */
export function matchesSearch(tree, message, now) {
  switch (tree.type) {
    case 'all':
      return tree.of.every((one) => matchesSearch(one, message, now));
    case 'any':
      return tree.of.some((one) => matchesSearch(one, message, now));
    case 'not':
      return !matchesSearch(tree.of, message, now);
    default:
      return termMatches(tree, message, now);
  }
}

/**
 * Whether the search asks for the bin or spam, which Gmail leaves out of a
 * search unless it does: `in:spam`, `in:trash` or `in:anywhere`, not turned round.
 */
export function asksForBin(tree, turnedRound = false) {
  if (tree.type === 'term') return !turnedRound && tree.field === 'in' && ['spam', 'trash', 'anywhere'].includes(tree.value);
  if (tree.type === 'not') return asksForBin(tree.of, !turnedRound);
  return (tree.of ?? []).some((one) => asksForBin(one, turnedRound));
}

/** The words typed after `field:` in the header, as a message holds them. */
function header(message, name) {
  return message.payload?.headers?.find((one) => one.name.toLowerCase() === name)?.value ?? '';
}

function termMatches({ field, value, at }, message, now) {
  const sent = Number(message.internalDate);
  switch (field) {
    case 'after':
      return sent >= at;
    case 'before':
      return sent < at;
    case 'newer_than':
      return sent > now - at;
    case 'older_than':
      return sent < now - at;
    case 'from':
      return header(message, 'from').toLowerCase().includes(value.toLowerCase());
    case 'subject':
      return new RegExp(`(?<![\\p{L}\\p{N}])${escapeForPattern(value)}(?![\\p{L}\\p{N}])`, 'iu').test(header(message, 'subject'));
    default:
      return value === 'anywhere' || message.labelIds.includes(FOLDERS[value]);
  }
}

function escapeForPattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The reading below is a recursive descent over the text: all (terms side by
// side), any (terms joined by OR), then one term, a bracket or a turned-round one.

function skipSpace(reading) {
  while (/\s/.test(reading.text[reading.at] ?? '')) reading.at += 1;
}

function readAll(reading, field) {
  const of = [];
  for (;;) {
    skipSpace(reading);
    if (reading.at >= reading.text.length || reading.text[reading.at] === ')') break;
    of.push(readAny(reading, field));
  }
  return of.length === 1 ? of[0] : { type: 'all', of };
}

function readAny(reading, field) {
  const of = [readOne(reading, field)];
  for (;;) {
    skipSpace(reading);
    const next = /^OR(?=[\s(-]|$)/.exec(reading.text.slice(reading.at));
    if (!next) break;
    reading.at += 2;
    skipSpace(reading);
    if (reading.at >= reading.text.length || reading.text[reading.at] === ')') throw new UnsupportedSearch('OR');
    of.push(readOne(reading, field));
  }
  return of.length === 1 ? of[0] : { type: 'any', of };
}

function readOne(reading, field) {
  const { text } = reading;
  if (text[reading.at] === '-') {
    reading.at += 1;
    if (/\s/.test(text[reading.at] ?? ' ')) throw new UnsupportedSearch('-');
    return { type: 'not', of: readOne(reading, field) };
  }
  if (text[reading.at] === '(') return readBracket(reading, field);
  if (text[reading.at] === '"') {
    const quoted = readQuoted(reading);
    return term(field, quoted, `"${quoted}"`);
  }
  const start = reading.at;
  while (reading.at < text.length && !/[\s()"]/.test(text[reading.at])) reading.at += 1;
  const word = text.slice(start, reading.at);
  if (word.endsWith(':') && text[reading.at] === '(') {
    return readBracket(reading, fieldNamed(word, field));
  }
  if (word.endsWith(':') && text[reading.at] === '"') {
    const name = fieldNamed(word, field);
    const quoted = readQuoted(reading);
    return term(name, quoted, `${word}"${quoted}"`);
  }
  const colon = word.indexOf(':');
  if (colon < 0) return term(field, word, word);
  if (field) throw new UnsupportedSearch(word);
  return term(word.slice(0, colon), word.slice(colon + 1), word);
}

/** The field a `name:` opens, which has to be known and cannot sit inside another's bracket. */
function fieldNamed(word, inside) {
  const name = word.slice(0, -1);
  if (inside || !FIELDS.has(name)) throw new UnsupportedSearch(word);
  return name;
}

function readBracket(reading, field) {
  reading.at += 1;
  const inside = readAll(reading, field);
  if (reading.text[reading.at] !== ')') throw new UnsupportedSearch('(');
  reading.at += 1;
  return inside;
}

function readQuoted(reading) {
  const end = reading.text.indexOf('"', reading.at + 1);
  if (end < 0) throw new UnsupportedSearch(reading.text.slice(reading.at));
  const quoted = reading.text.slice(reading.at + 1, end);
  reading.at = end + 1;
  return quoted;
}

/** One checked term; `named` is what to say if it cannot be read. */
function term(field, value, named) {
  if (!field || !FIELDS.has(field) || value === '') throw new UnsupportedSearch(named);
  if (field === 'from' || field === 'subject') return { type: 'term', field, value };
  if (field === 'in') {
    const folder = value.toLowerCase();
    if (!(folder in FOLDERS) && folder !== 'anywhere') throw new UnsupportedSearch(named);
    return { type: 'term', field, value: folder };
  }
  if (field === 'after' || field === 'before') return { type: 'term', field, value, at: moment(value, named) };
  const age = /^(\d+)([dmy])$/.exec(value);
  if (!age) throw new UnsupportedSearch(named);
  return { type: 'term', field, value, at: Number(age[1]) * AGE_UNITS[age[2]] };
}

/** Epoch milliseconds of a date at midnight UTC, or of epoch seconds. */
function moment(value, named) {
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = /^(\d{4})[/-](\d{2})[/-](\d{2})$/.exec(value);
  const at = date ? Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3])) : Number.NaN;
  // A day that does not exist (the 31st of February) rolls over into the next month, so reading it back catches it.
  if (!date || new Date(at).getUTCDate() !== Number(date[3])) throw new UnsupportedSearch(named);
  return at;
}
