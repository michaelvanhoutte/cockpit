// Cockpit's screens as the running app drew them (capture.mjs, capture-states.mjs). A clip only
// lights a row, folds one in or out, lays the app's own form over the screen or rings a
// whiteboard card: what a row says is always what the app wrote.
import '../snapshot/app.css';
import project from '../snapshot/snapshot.json';
import states from '../snapshot/states.json';
import follow from '../snapshot/follow.json';

export { follow, states };
export type Snap = typeof project;
/** Halcyon Health's Platform migration dashboard as seeded: the Inbox, the whiteboard, the board and the Panels. */
export const SNAPS = { project } satisfies Record<string, Snap>;

export const SCREEN_W = 1600;
export const SCREEN_H = 1000;

export type Box = { x: number; y: number; w: number; h: number };
export type StateName = keyof typeof states.screens;

/**
 * The row grown to `grow` (0 → 1) of its height, lit by `lit` in the app's "shown row" look
 * (accent outline and tint), and faded by `fade`.
 */
function styled(li: string, { grow = 1, lit = 0, fade = 1, height = 70 }: { grow?: number; lit?: number; fade?: number; height?: number }) {
  const l = Math.max(0, Math.min(1, lit));
  const style = [
    grow < 1 ? `max-height:${(grow * height).toFixed(2)}px;overflow:hidden` : '',
    `background:color-mix(in srgb, var(--color-accent-tint) ${(l * 100).toFixed(1)}%, transparent)`,
    `box-shadow:inset 0 0 0 2px color-mix(in srgb, var(--color-accent) ${(l * 100).toFixed(1)}%, transparent)`,
    fade < 1 ? `opacity:${fade.toFixed(3)}` : '',
  ]
    .filter(Boolean)
    .join(';');
  return li.replace('<li ', `<li style="${style}" `);
}

/** A row in `main`, by its Item's id, restyled as `styled` does. */
export function restyle(main: string, id: string, opts: Parameters<typeof styled>[1]): string {
  const at = main.indexOf(`data-item-id="${id}"`);
  if (at < 0) throw new Error(`No row ${id} on this screen`);
  const s = main.lastIndexOf('<li ', at);
  const e = main.indexOf('</li>', at) + 5;
  return main.slice(0, s) + styled(main.slice(s, e), opts) + main.slice(e);
}

/**
 * A saved screen whole, as the app drew it at that step, with `edit` applied to its main and
 * `over` laid on top (a form open over it).
 */
export function stateHtml(name: StateName, edit: (main: string) => string = (m) => m, over = ''): string {
  const screen = states.screens[name];
  return `<div class="flex flex-col" style="${project.rootStyle};width:${SCREEN_W}px;height:${SCREEN_H}px;overflow:hidden;position:relative">${project.header}${screen.tabs}${edit(screen.main)}${over}</div>`;
}

/**
 * A screen of the followed-email capture (capture-follow.mjs), whole, with its own top bar: it ran
 * as a signed-in account, since the guest connects no mailbox.
 */
export type FollowScreen = keyof typeof follow.screens;
export function followHtml(name: FollowScreen, edit: (main: string) => string = (m) => m, over = ''): string {
  const screen = follow.screens[name];
  return `<div class="flex flex-col" style="${project.rootStyle};width:${SCREEN_W}px;height:${SCREEN_H}px;overflow:hidden;position:relative">${screen.header}${screen.tabs}${edit(screen.main)}${over}</div>`;
}
export const followRowBox = (name: FollowScreen, id: string): Box => (follow.screens[name].rows as Record<string, Box>)[id];

/** Follow an email… as the app drew it open over the screen; `ring` rings the email picked. */
export function pickerOver(shown: number, ring = 0): string {
  const f = follow.picker;
  const pick = { x: f.x + f.pick.x, y: f.y + f.pick.y, w: f.pick.w, h: f.pick.h };
  return windowOver(f, shown) + (shown > 0 ? ringOver(pick, ring) : '');
}

/** A row's own markup on a saved screen. */
export function rowIn(name: StateName, id: string): string {
  const main = states.screens[name].main;
  const at = main.indexOf(`data-item-id="${id}"`);
  if (at < 0) throw new Error(`No row ${id} on the ${name} screen`);
  return main.slice(main.lastIndexOf('<li ', at), main.indexOf('</li>', at) + 5);
}

/** Where a row sat on a saved screen. */
export const rowBox = (name: StateName, id: string): Box => (states.screens[name].rows as Record<string, Box>)[id];

/** Where a whiteboard card sat on a saved screen, by its Item's title. */
export const cardBox = (name: StateName, title: string): Box => (states.screens[name].cards as Record<string, Box>)[title];

/** A ring in the Workspace's accent around a place on the screen (a whiteboard card), by `shown`. */
export function ringOver(box: Box, shown: number): string {
  if (shown <= 0) return '';
  const pad = 4;
  return `<div style="position:absolute;left:${box.x - pad}px;top:${box.y - pad}px;width:${box.w + pad * 2}px;height:${box.h + pad * 2}px;border-radius:8px;box-shadow:0 0 0 ${(2.5 * shown).toFixed(2)}px var(--color-accent), 0 0 0 ${(10 * shown).toFixed(2)}px color-mix(in srgb, var(--color-accent) 18%, transparent);pointer-events:none"></div>`;
}

/** A window the app drew open over the screen, saved with its place and size. */
export type SavedWindow = { html: string; x: number; y: number; w: number; h: number };

/** The Item's form as the app drew it open over the screen, dimming what is behind it by `shown`. */
export function formOver(shown: number): string {
  return windowOver(states.form, shown);
}

/** The File… window as the app drew it open over the screen, Claude's suggestions first; `ring` rings the top one. */
export function fileOver(shown: number, ring = 0): string {
  const f = states.fileWindow;
  const top = { x: f.x + f.top.x, y: f.y + f.top.y, w: f.top.w, h: f.top.h };
  return windowOver(f, shown) + (shown > 0 ? ringOver(top, ring) : '');
}

/** A saved window laid over the screen where the app had it, dimming what is behind it by `shown`. */
export function windowOver(f: SavedWindow, shown: number): string {
  if (shown <= 0) return '';
  // Placed where the app had it: its centring (`translate`) and size (variables the page sets) undone.
  const dialog = f.html.replace(
    'class="',
    `style="position:static;transform:none;translate:none;margin:0;max-width:none;max-height:none;min-height:0;width:${f.w}px;height:${f.h}px" class="`,
  );
  return `<div style="position:absolute;inset:0;background:rgba(22,24,29,${(0.32 * shown).toFixed(3)})"></div><div style="position:absolute;left:${f.x}px;top:${f.y + (1 - shown) * 16}px;width:${f.w}px;opacity:${shown.toFixed(3)}">${dialog}</div>`;
}

/**
 * A row on its own, outside the screen: one lifted out and carried. Wrapped as a well's list so
 * it keeps the row's look; `width` is the list's width on screen.
 */
export function floatingRowsHtml(snap: Snap, rows: string[], width: number): string {
  return `<div style="${snap.rootStyle};width:${width}px;font-family:var(--font-sans)"><div class="well-inbox" style="background:var(--color-surface,#fff)"><ul role="list">${rows.join('')}</ul></div></div>`;
}
