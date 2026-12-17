//
// How long a document, and a paragraph in it, may be. Rules against length were
// already written down and did not stop it: each edit adds a little, and no
// single one looks wrong. The numbers are in scripts/document-limits.json.
//
// `node --test scripts/lib/document-limits.test.mjs` fails on a document over
// them. scripts/merge-recheck.mjs refuses a pull request that raises one
// without the engineer's words in its body.
//

import { BULLET, quotedWords } from './pull-request-lines.mjs';

export const LIMITS_FILE = 'scripts/document-limits.json';

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** A text's words; list marks, heading marks and table rules are not words. */
const words = (text) => text.replace(LIST_ITEM, '').split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/**
 * The paragraphs, list items and table cells of a Markdown source, as
 * `{ line, words }`. Fenced code is left out, since a command is as long as it is.
 */
export function measuredBlocks(source) {
  const found = [];
  let open = null;
  let fence = null;
  const close = () => {
    if (open) found.push({ line: open.line, words: words(open.text) });
    open = null;
  };
  source.split(/\r?\n/).forEach((text, index) => {
    const mark = /^\s*(```+|~~~+)/.exec(text)?.[1];
    if (fence !== null) {
      if (mark?.startsWith(fence)) fence = null;
      return;
    }
    if (mark) {
      close();
      fence = mark;
      return;
    }
    const line = index + 1;
    if (!text.trim()) return close();
    if (/^\s*\|/.test(text)) {
      close();
      for (const cell of text.split(/(?<!\\)\|/)) if (cell.trim()) found.push({ line, words: words(cell) });
      return;
    }
    if (/^\s{0,3}#{1,6}\s/.test(text)) {
      close();
      found.push({ line, words: words(text) });
      return;
    }
    if (LIST_ITEM.test(text)) close();
    if (open) open.text += ` ${text}`;
    else open = { line, text };
  });
  close();
  return found;
}

/** A document's words, fenced code left out. */
export const wordsIn = (source) => measuredBlocks(source).reduce((sum, block) => sum + block.words, 0);

/**
 * What each document has over its limits, as sentences to print. `documents` is
 * `[{ file, source }, ...]`, as scripts/lib/writing-rules.mjs takes them.
 */
export function overLimits(documents, limits) {
  return documents.flatMap(({ file, source }) => {
    const blocks = measuredBlocks(source);
    const long = blocks.filter((block) => block.words > limits.paragraphWords);
    const allowed = limits.longParagraphs[file] ?? 0;
    const total = blocks.reduce((sum, block) => sum + block.words, 0);
    const most = limits.documentWords[file] ?? limits.newDocumentWords;
    return [
      ...(long.length > allowed
        ? [
            `${file}: ${long.length} paragraphs, list items or table cells are over ${limits.paragraphWords} words, and ${allowed} may be. ` +
              `Split or shorten: ${long.map((block) => `line ${block.line} (${block.words})`).join(', ')}`,
          ]
        : []),
      ...(total > most ? [`${file}: ${total} words, and it may hold ${most}. Cut ${total - most} that somebody who reads the code does not need`] : []),
    ];
  });
}

const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * The limits `headText` raises above `mainText`, by name. A document `main`
 * does not list has the new document's limit. Empty where `main` has no file.
 */
export function raisedLimits(mainText, headText) {
  const main = parsed(mainText ?? '');
  const head = parsed(headText ?? '');
  if (!main) return [];
  if (!head) return ['the whole file, which cannot be read any more'];
  const raised = (name, kind, before) =>
    Object.entries(head[kind] ?? {})
      .filter(([file, value]) => value > (main[kind]?.[file] ?? before))
      .map(([file]) => `${name} of ${file}`);
  return [
    ...['paragraphWords', 'newDocumentWords'].filter((key) => !(head[key] <= main[key])),
    ...raised('the words', 'documentWords', main.newDocumentWords),
    ...raised('the long paragraphs', 'longParagraphs', 0),
  ];
}

const DECISION = new RegExp(`${BULLET}engineer['’]s decision on the document limits[*_]*\\s*:[*_]*\\s*(.*)$`, 'i');

/** Why a pull request may not merge, or null: it raises a limit and its body does not quote the engineer. */
export function refusedRaise({ mainText, headText, body }) {
  const raised = raisedLimits(mainText, headText);
  if (raised.length === 0 || quotedWords(body, DECISION) !== null) return null;
  return (
    `Refused: this pull request raises a document limit (${LIMITS_FILE}: ${raised.join(', ')}) and its body does not quote the engineer's decision. ` +
    `Cut the document instead. Where the engineer did decide it, put their words in the body as:\n  Engineer's decision on the document limits: "<their words>"`
  );
}
