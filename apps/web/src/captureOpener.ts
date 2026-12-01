import { createContext, useContext } from 'react';
import type { FiledOn } from './components/FileOnLine';

/**
 * Opens Capture with *File on* already holding one Panel ("Add an Item to a
 * Panel from a + on its header, through Capture", issue 1105), or with the Item
 * the note goes inside ("Panels: a new Item can't be added straight inside
 * another Item or under a category heading", issue 2088): the window at a desk
 * and the page on a phone, which the shell (pages/Layout.tsx) chooses between.
 *
 * A context rather than a prop, since the Panel's header is drawn several
 * layers below the shell. Null where nothing provides it, and a Panel then
 * offers no way in.
 */
export type OpenCaptureOn = (opening: CaptureOpening) => void;

/**
 * The Panel a + opened Capture for, and the Dashboard it is on. Capture opened
 * this way closes once one note is kept, and the page on a phone returns to
 * that Dashboard rather than to wherever history says.
 *
 * A category heading's + also says the category, and on a board the status of
 * its column: each a chip or a setting Capture sends with the note, which taking
 * the chip off drops.
 */
export interface PanelOpening extends FiledOn {
  dashboardId: string;
  /** The category the note takes, as a removable chip *Category <name>*. */
  category?: string | undefined;
  /** The status of the board column the + was pressed in: In progress, or a stage; none for To do. */
  column?: { stageId?: string | undefined } | undefined;
}

/**
 * *Add a child item…* on a row: Capture with *File on* empty and a removable chip
 * *Child of <parent>*, in the parent's Workspace. Closes once a note is kept, as a
 * Panel's + does.
 */
export interface ChildOpening {
  workspaceId: string;
  dashboardId: string;
  parent: { id: string; name: string };
}

export type CaptureOpening = PanelOpening | ChildOpening;

/** The Panel an opening holds *File on* with, or none: a note made inside an Item starts filed on nothing. */
export function filedOnOf(opening: CaptureOpening | FiledOn | null | undefined): (FiledOn & Partial<Pick<PanelOpening, 'category' | 'column'>>) | null {
  return opening && 'panelId' in opening ? opening : null;
}

/** The parent an opening names, or none. */
export function parentOf(opening: CaptureOpening | FiledOn | null | undefined): ChildOpening['parent'] | null {
  return opening && 'parent' in opening ? opening.parent : null;
}

export const CaptureOpenerContext = createContext<OpenCaptureOn | null>(null);

export const useOpenCaptureOn = () => useContext(CaptureOpenerContext);
