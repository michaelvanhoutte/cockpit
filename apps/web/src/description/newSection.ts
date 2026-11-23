import { TextSelection } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';

/** Where a new section goes in a description: its very top or its very bottom. */
export type NewSectionPlace = 'top' | 'bottom';

/**
 * *New section* ("Description notebook: today's notes need a heading typed by
 * hand", issue 1959): a heading with `heading` as its words at the very top or
 * the very bottom of the document, and the cursor in the empty line under it.
 *
 * A description holding nothing but an empty line is replaced rather than added
 * to, so an empty description becomes the heading alone. Pressed twice the same
 * day it makes two headings: nothing asks for them to merge.
 */
export function insertNewSection(view: EditorView, place: NewSectionPlace, heading: string): void {
  const { state } = view;
  const { schema, doc } = state;
  const headingNode = schema.nodes.heading!.create({ level: 2 }, schema.text(heading));
  const lineUnder = schema.nodes.paragraph!.create();
  const holdsNothing = doc.childCount === 1 && doc.firstChild!.isTextblock && doc.firstChild!.content.size === 0;

  const isEmptyLine = (node: typeof doc.firstChild) => !!node && node.isTextblock && node.type === lineUnder.type && node.content.size === 0;
  // An empty line already at the edge becomes the line under the heading, so no
  // stray `<br />` is written between the heading and the text.
  const reuseFirst = place === 'top' && !holdsNothing && isEmptyLine(doc.firstChild);
  const reuseLast = place === 'bottom' && !holdsNothing && isEmptyLine(doc.lastChild);
  const from = holdsNothing || place === 'top' ? 0 : reuseLast ? doc.content.size - doc.lastChild!.nodeSize : doc.content.size;
  const to = holdsNothing ? doc.content.size : reuseLast ? doc.content.size : reuseFirst ? doc.firstChild!.nodeSize : from;
  const tr = state.tr.replaceWith(from, to, [headingNode, lineUnder]);
  // Inside the empty line: past the heading's opening and closing and the line's own opening.
  tr.setSelection(TextSelection.create(tr.doc, from + headingNode.nodeSize + 1));
  view.dispatch(tr.scrollIntoView());
  view.focus();
}
