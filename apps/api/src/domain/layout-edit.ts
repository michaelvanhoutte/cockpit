import { DEFAULT_CELL_SPAN, drawnRows, rowIsSection, type LayoutRow, type Panel, type RowInput } from '@cockpit/shared';
import { foldName } from './names.js';

/**
 * A change to a Dashboard's Layout worked out from a place named relative to
 * what is already there ("MCP structure tools: a connected app can't add, rename
 * or reorder a Dashboard or its Sections", issue 2314): add, rename, move and
 * delete a Section, placed before or after a named Panel or Section.
 *
 * **Pure, and run by the account's store inside the transaction that applies
 * it**, on the Layout as it stands there (`accounts/layout-edit.ts`), never by
 * the Worker from an earlier read: a tab that saves its own Layout between the
 * read and the apply is built on, not overwritten. What it makes is the Layout
 * the app would save, from the rows the board draws (`drawnRows`): a Panel the
 * Layout has never heard of in a row of its own, heights kept, and a Dashboard
 * nobody has arranged with its Panels one to a row in the order drawn (the
 * in-app Add Panel keeps them as drawn, several across). A Section is told apart from another by its title and, where
 * several share one, by how many come before it (`nth`).
 */

/** A Section named by its title; `nth` (1 for the first from the top) tells apart Sections that share one. */
export interface SectionRef {
  title: string;
  nth?: number;
}

/** What a place is relative to: a Panel by id, or a Section. */
export type Anchor = { panelId: string } | { section: SectionRef };

/** Before or after an anchor, in a row of its own; no place is the foot, where *Add Panel* puts a Panel. */
export interface Place {
  side: 'before' | 'after';
  anchor: Anchor;
}

export type LayoutEdit =
  | { kind: 'add_section'; title: string; place: Place | null }
  | { kind: 'rename_section'; section: SectionRef; title: string }
  | { kind: 'move_section'; section: SectionRef; place: Place | null }
  | { kind: 'delete_section'; section: SectionRef };

export type Edited = { ok: true; rows: RowInput[] } | { ok: false; refusal: string };

const quoted = (name: string) => JSON.stringify(name);
const refuse = (refusal: string): { ok: false; refusal: string } => ({ ok: false, refusal });

/** The rows a Dashboard is drawn with, which a save is built on: its stored rows (or none, for a Dashboard nobody has arranged) with its Panels, one to a row where there are no rows. */
export function rowsAsDrawn(stored: readonly LayoutRow[] | null, panels: readonly Panel[]): LayoutRow[] {
  if (stored) return drawnRows({ id: '', tenantId: '', dashboardId: '', rows: [...stored] }, panels, 1200);
  return drawnRows(null, panels, 1200).flatMap((row) => row.cells.map((cell) => ({ height: null, cells: [{ panelId: cell.panelId, span: DEFAULT_CELL_SPAN }] })));
}

/** What a Dashboard holds, for a refusal: its Panels and its Sections by name. */
export function describeContents(panels: readonly Pick<Panel, 'name'>[], rows: readonly LayoutRow[]): string {
  const sections = rows.filter(rowIsSection).map((row) => quoted(row.title));
  return `Its Panels are ${panels.length ? panels.map((panel) => quoted(panel.name)).join(', ') : 'none'}; its Sections are ${sections.length ? sections.join(', ') : 'none'}.`;
}

const toSave = (rows: readonly LayoutRow[]): RowInput[] =>
  rows.map((row) =>
    rowIsSection(row) ? { height: null, title: row.title, cells: [] } : { height: row.height, cells: row.cells.map((cell) => ({ panelId: cell.panelId, span: cell.span })) },
  );

/** Which row a Section ref means, or why none does. */
function sectionAt(rows: readonly LayoutRow[], ref: SectionRef, panels: readonly Panel[]): { at: number } | { refusal: string } {
  const matches = rows.flatMap((row, at) => (rowIsSection(row) && foldName(row.title) === foldName(ref.title) ? [at] : []));
  if (matches.length === 0) return { refusal: `no Section is called ${quoted(ref.title)} on this Dashboard. ${describeContents(panels, rows)}` };
  if (ref.nth !== undefined) {
    const at = matches[ref.nth - 1];
    if (at === undefined) return { refusal: `there ${matches.length === 1 ? 'is 1 Section' : `are ${matches.length} Sections`} called ${quoted(ref.title)}, so there is no number ${ref.nth}.` };
    return { at };
  }
  if (matches.length > 1) return { refusal: `${matches.length} Sections are called ${quoted(ref.title)}. Say which with nth: 1 for the first from the top, up to ${matches.length}.` };
  return { at: matches[0]! };
}

/** The index a row placed relative to `place` would be inserted at, in `rows`. */
function insertionAt(rows: readonly LayoutRow[], place: Place | null, panels: readonly Panel[]): { at: number } | { refusal: string } {
  if (!place) return { at: rows.length };
  let anchorAt: number;
  if ('panelId' in place.anchor) {
    const panelId = place.anchor.panelId;
    anchorAt = rows.findIndex((row) => row.cells.some((cell) => cell.panelId === panelId));
    if (anchorAt < 0 || !panels.some((panel) => panel.id === panelId)) {
      return { refusal: `the Panel ${quoted(panelId)} is not on this Dashboard. ${describeContents(panels, rows)}` };
    }
  } else {
    const found = sectionAt(rows, place.anchor.section, panels);
    if ('refusal' in found) return found;
    anchorAt = found.at;
  }
  return { at: place.side === 'before' ? anchorAt : anchorAt + 1 };
}

/**
 * The rows `edit` leaves, from the rows as they are, or the refusal. A Section
 * is a row of its own: placed before a Panel that shares a row it goes above that
 * whole row, and after it below; moving one changes the order of the rows and
 * nothing else; deleting one takes its row and leaves the rows around it.
 */
export function editedRows(rows: readonly LayoutRow[], edit: LayoutEdit, panels: readonly Panel[]): Edited {
  const next = rows.map((row) => ({ ...row }));
  switch (edit.kind) {
    case 'add_section': {
      const at = insertionAt(next, edit.place, panels);
      if ('refusal' in at) return refuse(at.refusal);
      next.splice(at.at, 0, { height: null, title: edit.title, cells: [] });
      return { ok: true, rows: toSave(next) };
    }
    case 'rename_section': {
      const found = sectionAt(next, edit.section, panels);
      if ('refusal' in found) return refuse(found.refusal);
      next[found.at] = { ...next[found.at]!, title: edit.title };
      return { ok: true, rows: toSave(next) };
    }
    case 'move_section': {
      const found = sectionAt(next, edit.section, panels);
      if ('refusal' in found) return refuse(found.refusal);
      const at = insertionAt(next, edit.place, panels);
      if ('refusal' in at) return refuse(at.refusal);
      if (edit.place && 'section' in edit.place.anchor) {
        const anchor = sectionAt(next, edit.place.anchor.section, panels);
        if ('at' in anchor && anchor.at === found.at) return refuse(`the Section ${quoted(edit.section.title)} cannot be placed before or after itself.`);
      }
      const [moved] = next.splice(found.at, 1);
      next.splice(at.at > found.at ? at.at - 1 : at.at, 0, moved!);
      return { ok: true, rows: toSave(next) };
    }
    case 'delete_section': {
      const found = sectionAt(next, edit.section, panels);
      if ('refusal' in found) return refuse(found.refusal);
      next.splice(found.at, 1);
      return { ok: true, rows: toSave(next) };
    }
  }
}
