import type { Node as ProseNode } from '@milkdown/prose/model';

/** One heading of a description, as the Sections outline lists it. */
export interface OutlineEntry {
  text: string;
  /** The heading's own level, 1 to 6. */
  level: number;
  /** How far in it is drawn: 0 for the highest level present, one more for each level below. */
  depth: number;
  /** Where the heading sits in the document, to find its drawn element again. */
  pos: number;
}

/**
 * The headings of a description, in order, for the Sections outline ("Description
 * notebook: a long description has no room to write and no way to jump between
 * sections", issue 1960).
 *
 * Fewer than two listed headings is no outline at all: one heading is not
 * something to jump between. A heading of only spaces says nothing to jump to
 * and is not listed.
 */
export function outlineOf(doc: ProseNode): OutlineEntry[] {
  const found: Omit<OutlineEntry, 'depth'>[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return true;
    const text = node.textContent.trim();
    if (text) found.push({ text, level: Number(node.attrs.level) || 1, pos });
    return false;
  });
  if (found.length < 2) return [];
  const top = Math.min(...found.map((entry) => entry.level));
  return found.map((entry) => ({ ...entry, depth: entry.level - top }));
}

/**
 * Which heading is current: the last one whose top has reached `line`, or the
 * first while none has. `tops` are the headings' distances from the top of the
 * window in order, `line` the distance at which text counts as being read.
 */
export function currentSection(tops: number[], line: number): number {
  let current = 0;
  tops.forEach((top, index) => {
    if (top <= line) current = index;
  });
  return current;
}
