//
// Reading a line a person has to have written in a pull request's body, shared
// by the limits only the engineer raises (test-time-limit.mjs, document-limits.mjs).
//

/** What may stand before the label: a quotation, a list mark, bold. */
export const BULLET = String.raw`^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?[*_]*`;

const PLACEHOLDER = /^(?:<[^>]*>|\[[^\]]*\]|\.{3}|…|\?+|todo|tbd|pending|n\/a)\.?$/i;

/** Whether somebody filled the text in, rather than leaving the template's placeholder. */
export const real = (text) => text !== '' && !PLACEHOLDER.test(text);

/** The words quoted after `label` (a pattern whose first group is the rest of the line), straight or curly quotes; null where there are none. */
export function quotedWords(body, label) {
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const rest = label.exec(line)?.[1]?.trim();
    if (rest === undefined) continue;
    const words = /^["“”](.*)["“”][.]?\s*$/.exec(rest)?.[1]?.trim();
    if (words !== undefined && real(words)) return words;
  }
  return null;
}
