import { z } from 'zod';

/**
 * The colors a Workspace can be dressed in, and the rule that only these are
 * allowed (functional-definition.md, "Container hierarchy"; architecture.md
 * §4.4, "packages/shared: schema and command rationale", for the full design
 * rationale). Shared, because both the workspaces window and the server need
 * the same list for different halves of one rule.
 */

/** `#rrggbb`, the one form every color here is written and stored in. */
export const hexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/, 'a color is #rrggbb, lower case');

/** The neutral page every workspace shares, a little warmer than white so the cards on it read as lighter: the Inbox's well is mixed from it, so no hollow carries a hue. */
export const NEUTRAL_GROUND = '#f4f4f2';

/** The header colour every theme still stores; the header itself is drawn as a card now (`--color-card`, styles.css). */
export const NEUTRAL_HEADER = '#2d2e35';

/**
 * One workspace theme: what a workspace wears, designed together
 * (architecture.md §4.4).
 *
 * - `tint` is the saturated one: the accent, the tab dot, the logo's dot.
 * - `bar` is the dashboard band, a deep shade of the tint that near-white text
 *   reads on, chosen per theme rather than mixed.
 * - `ground` and `header` are the same two neutrals in every theme - the page,
 *   and the top of the graphite chrome. A Workspace still stores them, but only
 *   the tint is read back: the rest are looked up from the theme it names.
 * - `deep` is the tint where it is text: dark enough to read on the page and on
 *   a list's well and on the selected chip's fill. Not stored; found by tint
 *   like the rest.
 * - `onAccent` is the text on a fill of the tint (a button): white, or dark ink
 *   where white reads under 4.5:1. Not stored either.
 */
export const workspaceThemeSchema = z.object({
  name: z.string(),
  tint: hexColorSchema,
  bar: hexColorSchema,
  ground: hexColorSchema,
  header: hexColorSchema,
  deep: hexColorSchema,
  onAccent: hexColorSchema,
});
export type WorkspaceTheme = z.infer<typeof workspaceThemeSchema>;

const GROUND = NEUTRAL_GROUND;
const HEADER = NEUTRAL_HEADER;

/** The two inks text is written in on a fill of a theme's tint: white, or the brand's strongest ink where white falls short of 4.5:1. */
export const ON_ACCENT_LIGHT = '#ffffff';
export const ON_ACCENT_INK = '#16181d';

/**
 * The palette: designed sets rather than a free color wheel, so the
 * legibility every theme was checked for cannot be picked away from
 * (architecture.md §4.4). Order is the order colors are handed out to new
 * workspaces.
 */
export const WORKSPACE_THEMES = [
  { name: 'Violet', tint: '#6f62b5', bar: '#594e91', ground: GROUND, header: HEADER, deep: '#665aa6', onAccent: ON_ACCENT_LIGHT },
  { name: 'Blue', tint: '#3a72c8', bar: '#2e5ba0', ground: GROUND, header: HEADER, deep: '#3364b0', onAccent: ON_ACCENT_LIGHT },
  { name: 'Terracotta', tint: '#c06a45', bar: '#9a5537', ground: GROUND, header: HEADER, deep: '#965336', onAccent: ON_ACCENT_INK },
  { name: 'Teal', tint: '#3f8f78', bar: '#327260', ground: GROUND, header: HEADER, deep: '#316f5d', onAccent: ON_ACCENT_INK },
  { name: 'Magenta', tint: '#a8548c', bar: '#864370', ground: GROUND, header: HEADER, deep: '#954b7c', onAccent: ON_ACCENT_LIGHT },
  { name: 'Amber', tint: '#b58a2f', bar: '#866623', ground: GROUND, header: HEADER, deep: '#7e6020', onAccent: ON_ACCENT_INK },
  { name: 'Cyan', tint: '#4f8fa8', bar: '#3f7286', ground: GROUND, header: HEADER, deep: '#3b6b7e', onAccent: ON_ACCENT_INK },
  { name: 'Olive', tint: '#7d8f3f', bar: '#637132', ground: GROUND, header: HEADER, deep: '#5d6a2f', onAccent: ON_ACCENT_INK },
] as const satisfies readonly WorkspaceTheme[];

/** The tints, in the order they are handed out - one per theme, so a theme added to the palette is a colour handed out. */
export const WORKSPACE_PALETTE: readonly string[] = WORKSPACE_THEMES.map((theme) => theme.tint);

/**
 * The first colour no live Workspace is using, so Workspaces are distinguishable
 * for as long as the palette lasts. **Shared because both halves pick it**: the
 * server when it makes a Workspace, and the tab when it draws one before the
 * server has answered ("Open a new Workspace the moment you add it", issue 1366).
 *
 * Past the palette there is nothing left to be distinct from, and refusing a
 * ninth Workspace over a colour would be absurd, so it wraps. Wrapping on the
 * *count* rather than restarting at the first entry keeps two made one after the
 * other from matching, the only part of "distinguishable" still available.
 */
export function nextColor(taken: readonly string[]): string {
  const unused = WORKSPACE_PALETTE.find((color) => !taken.includes(color));
  // In range by construction; the fallback is for `noUncheckedIndexedAccess`.
  return unused ?? WORKSPACE_PALETTE.at(taken.length % WORKSPACE_PALETTE.length) ?? WORKSPACE_THEMES[0].tint;
}

/**
 * The tint of a theme in the palette, as a type. `themeOf` answers an unknown
 * tint with the default rather than refusing it, which is right for a column
 * read out of a store; it makes a tint *written down in source* a silent
 * mistake, so anything naming one names it as this.
 */
export type WorkspaceTint = (typeof WORKSPACE_THEMES)[number]['tint'];

/** What a workspace wears when nothing else fits — an unrecognised tint's fallback, not a refusal (architecture.md §4.4). */
export const DEFAULT_WORKSPACE_THEME: WorkspaceTheme = WORKSPACE_THEMES[0]!;

/** The theme a workspace is wearing, found by its tint — the one color a workspace has always had — or the default. */
export function themeOf(tint: string): WorkspaceTheme {
  return WORKSPACE_THEMES.find((theme) => theme.tint === tint) ?? DEFAULT_WORKSPACE_THEME;
}

/** Whether this accent is one the palette has: the only thing a theme pick has to get right, since the accent alone is what is stored for it. */
export function isPaletteTint(tint: string): boolean {
  return WORKSPACE_THEMES.some((theme) => theme.tint === tint);
}
