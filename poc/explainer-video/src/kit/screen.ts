// Cockpit's screens as the running app drew them (capture.mjs, capture-states.mjs). A clip only
// lights a row, folds one in or out, or lays the app's own form over the screen: what a row says
// is always what the app wrote.
import '../snapshot/app.css';
import project from '../snapshot/snapshot.json';

export type Snap = typeof project;
/** Halcyon Health's Platform migration dashboard as seeded: the Inbox, the whiteboard, the board and the Panels. */
export const SNAPS = { project } satisfies Record<string, Snap>;
const dayToDay = project;

export const SCREEN_W = 1600;
export const SCREEN_H = 1000;

export const itemId = (n: number) => `0b000000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;

const UL = '<ul role="list">';
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Where a list's rows start and end in `main`: the Inbox's (`null`) or a Panel's, by its name. */
function bounds(main: string, panel: string | null): [number, number] {
  const from = panel === null ? 0 : main.indexOf(`aria-label="${panel}"`);
  if (from < 0) throw new Error(`No Panel named ${panel} on this screen`);
  const start = main.indexOf(UL, from) + UL.length;
  return [start, main.indexOf('</ul>', start)];
}

/** The rows of a list, in order, each as its `<li>`. */
export function rowsOf(main: string, panel: string | null): string[] {
  const [s, e] = bounds(main, panel);
  return main.slice(s, e).split(/(?=<li data-item-row)/).filter((li) => li.startsWith('<li'));
}

/** Any row on the screen, by its Item's id. */
export function rowById(snap: Snap, id: string): string {
  const at = snap.main.indexOf(`data-item-id="${id}"`);
  if (at < 0) throw new Error(`No row ${id}`);
  const s = snap.main.lastIndexOf('<li ', at);
  return snap.main.slice(s, snap.main.indexOf('</li>', at) + 5);
}

/** `main` with a list's rows replaced, and its count to match where it is a Panel. */
export function withRows(main: string, panel: string | null, rows: string[], count?: number): string {
  const [s, e] = bounds(main, panel);
  let out = main.slice(0, s) + rows.join('') + main.slice(e);
  if (panel !== null && count !== undefined) {
    const at = out.indexOf(`aria-label="${panel}"`);
    const head = out.slice(at).replace(/(tabular-nums text-ink-faint @max-\[200px\]:hidden">)\d+(<)/, `$1${count}$2`);
    out = out.slice(0, at) + head;
  }
  return out;
}

// ---------------------------------------------------------------- one row's parts

export const withId = (li: string, id: string) => li.replace(/data-item-id="[^"]+"/, `data-item-id="${id}"`);
/** The row's title. */
export const retitle = (li: string, title: string) =>
  li.replace(/(<span class="flex min-w-0 items-center gap-1 text-sm"><span class="truncate">)[^<]*(<\/span>)/, `$1${esc(title)}$2`);
/** Something after the title on its line: a chip or a pill. */
export const afterTitle = (li: string, html: string) =>
  li.replace(/(<span class="flex min-w-0 items-center gap-1 text-sm"><span class="truncate">[^<]*<\/span>)/, `$1${html}`);
/** The line under the title, replaced whole. */
export const withLine = (li: string, html: string) =>
  li.replace(/(<span class="flex min-w-0 flex-wrap gap-x-1 text-xs text-ink-faint">)[\s\S]*?(<\/span><\/span><span class="shrink-0 text-xs tabular-nums)/, `$1${html}$2`);
/** The age at the row's end ("4d"), or none for a row that has only just come. */
export const withAge = (li: string, age: string) => li.replace(/(title="Waiting [^"]*">)[^<]*</, `$1${age}<`);
/** The row once filed: its proposed Panel gone from its line. */
export const withoutProposal = (li: string) => li.replace(/<button type="button" class="flex min-w-0 max-w-full items-baseline[\s\S]*?<\/button>/, '');
/** The priority mark: high (red) or none. */
export const withPriority = (li: string, high: boolean) =>
  high
    ? li.replace(
        /<span aria-hidden="true" class="mt-0\.5 flex size-4[^"]*">⚑<\/span>/,
        '<span class="mt-0.5 flex size-4 shrink-0 items-center justify-center self-start rounded-full text-[9px] leading-none text-white bg-priority-high">⚑</span>',
      )
    : li;

/**
 * The row grown to `grow` (0 → 1) of its height, lit by `lit` in the app's "shown row" look
 * (accent outline and tint), and faded by `fade`.
 */
export function styled(li: string, { grow = 1, lit = 0, fade = 1, height = 70 }: { grow?: number; lit?: number; fade?: number; height?: number }) {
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

// ---------------------------------------------------------------- chips, pills and lines, as ItemRow draws them

export const ownLine = (extra = '') => `<span class="truncate">Own</span>${extra}`;
export const dueText = (text: string) => `<span class="shrink-0">${esc(text)}</span>`;
/** A proposed Panel: "→ Dashboard ▸ Panel", which files the row there. */
export const proposal = (dashboard: string, panel: string) =>
  `<button type="button" class="flex min-w-0 max-w-full items-baseline overflow-hidden rounded-full px-1.5 text-accent-deep bg-accent-tint"><span class="shrink-0">→ ${esc(dashboard)} ▸&nbsp;</span><span class="truncate">${esc(panel)}</span></button>`;
export const duplicateChip = '<span class="shrink-0 rounded-full bg-accent-tint px-1.5 text-xs text-accent-deep">Duplicate?</span>';
export const waitingPill = (since: string) =>
  `<button type="button" class="min-w-[2.75rem] shrink-[99] truncate rounded-full bg-shade/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-ink-soft">Waiting since ${esc(since)}</button>`;
/** The conversation line: "Gmail · Els replied just now", with Open ↗ after it. */
export const conversationLine = (words: string) =>
  `<span class="truncate">${esc(words)}</span><a class="shrink-0 underline">Open ↗</a>`;

// ---------------------------------------------------------------- the whole screen

/** The screen's HTML around a rewritten `main`, with the Inbox count to match. */
export function screenHtml(snap: Snap, main: string, inboxCount: number): string {
  const tabs = snap.tabs.replace(/(<span class="text-xs tabular-nums text-ink-faint">)\d+(<\/span>)/, `$1${inboxCount}$2`);
  return `<div class="flex flex-col" style="${snap.rootStyle};width:${SCREEN_W}px;height:${SCREEN_H}px;overflow:hidden">${snap.header}${tabs}${main}</div>`;
}

// ---------------------------------------------------------------- the screens a run through the app saved

import states from '../snapshot/states.json';
export { states };
export type Box = { x: number; y: number; w: number; h: number };
export type StateName = keyof typeof states.screens;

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
  return `<div class="flex flex-col" style="${dayToDay.rootStyle};width:${SCREEN_W}px;height:${SCREEN_H}px;overflow:hidden;position:relative">${dayToDay.header}${screen.tabs}${edit(screen.main)}${over}</div>`;
}

/** A ring in the Workspace's accent around a place on the screen (a whiteboard card), by `shown`. */
export function ringOver(box: Box, shown: number): string {
  if (shown <= 0) return '';
  const pad = 4;
  return `<div style="position:absolute;left:${box.x - pad}px;top:${box.y - pad}px;width:${box.w + pad * 2}px;height:${box.h + pad * 2}px;border-radius:8px;box-shadow:0 0 0 ${(2.5 * shown).toFixed(2)}px var(--color-accent), 0 0 0 ${(10 * shown).toFixed(2)}px color-mix(in srgb, var(--color-accent) 18%, transparent);pointer-events:none"></div>`;
}

/** Where a whiteboard card sat on a saved screen, by its Item's title. */
export const cardBox = (name: StateName, title: string): Box => (states.screens[name].cards as Record<string, Box>)[title];

/** The Item's form as the app drew it open over the screen, dimming what is behind it by `shown`. */
export function formOver(shown: number): string {
  if (shown <= 0) return '';
  const f = states.form;
  // Placed where the app had it: its centring (`translate`) and size (variables the page sets) undone.
  const dialog = f.html.replace(
    'class="',
    `style="position:static;transform:none;translate:none;margin:0;max-width:none;max-height:none;min-height:0;width:${f.w}px;height:${f.h}px" class="`,
  );
  return `<div style="position:absolute;inset:0;background:rgba(22,24,29,${(0.32 * shown).toFixed(3)})"></div><div style="position:absolute;left:${f.x}px;top:${f.y + (1 - shown) * 16}px;width:${f.w}px;opacity:${shown.toFixed(3)}">${dialog}</div>`;
}

/** A row's own markup on a saved screen. */
export function rowIn(name: StateName, id: string): string {
  const main = states.screens[name].main;
  const at = main.indexOf(`data-item-id="${id}"`);
  if (at < 0) throw new Error(`No row ${id} on the ${name} screen`);
  return main.slice(main.lastIndexOf('<li ', at), main.indexOf('</li>', at) + 5);
}

/** A row taken out of `main`, folded away by `gone` (0 → 1). */
export const folding = (main: string, id: string, gone: number) => (gone <= 0 ? main : restyle(main, id, { grow: 1 - gone, height: 72 }));

/** Where a row sat on a saved screen. */
export const rowBox = (name: StateName, id: string): Box => (states.screens[name].rows as Record<string, Box>)[id];

/**
 * Rows on their own, outside the screen: one lifted out to fly between lists. Wrapped as a
 * well's list so it keeps the row's look; `width` is the list's width on screen.
 */
export function floatingRowsHtml(snap: Snap, rows: string[], width: number): string {
  return `<div style="${snap.rootStyle};width:${width}px;font-family:var(--font-sans)"><div class="well-inbox" style="background:var(--color-surface,#fff)"><ul role="list">${rows.join('')}</ul></div></div>`;
}
