# Design system

What each colour, size and shape in Cockpit is for, so a new screen looks like the rest. The values are in `apps/web/src/styles.css` and the Workspace themes in `packages/shared/src/domain/workspace-themes.ts`.

## Principles

- **Neutral first.** The page, the header and every list are the same greys in every Workspace. Only the accent changes.
- **A fill means something**: picked, pressed, under the pointer. A row at rest has none.
- **Colour never stands alone.** A word or an icon says the same thing, since a screen reader cannot read a colour.
- **Text is at least 4.5:1 on what it is written on**, in light and in dark. `appearanceTokens.test.ts` and `workspace-themes.test.ts` hold this for the pairs they list, so add a new pair there.

## One token set

Every colour, radius and shadow is a name from `styles.css`. No hex, `rgb(`, `black`, opaque `bg-white`, or arbitrary Tailwind colour, radius or shadow is written anywhere else; `scripts/lib/theme-tokens.test.mjs` fails on one.

Give a value without a name one, light and dark. A value known only at run time arrives as a variable: `bg-[var(--tab-on)]`. Font sizes are outside this rule.

## The fixed palette

These are the same in every Workspace. The accent is in "Workspace themes".

**Surfaces**

| Token | Use it for |
|---|---|
| `ground` | the page behind everything, the logon page included |
| `card` | the header and every Panel |
| `surface` | dialogs, menus, notices |
| `field` | the inside of a text box |
| `well` | a list or column sunk into the page; `well-fill` for a heading pinned over it |
| `well-inbox` | the Inbox only, a shade apart from other lists |
| `scrim` | dimming behind a dialog (`bg-scrim/30`); never `shade`, which turns light in dark |
| `toast` | the undo bar and tips: dark in both appearances, with white text |
| `mark-tile` | the tile behind another product's logo, white in both appearances |

**Ink and lines**

| Token | Use it for |
|---|---|
| `ink-strong` | headings and names |
| `ink` | body text |
| `ink-soft` | secondary text, labels of quiet buttons |
| `ink-faint` | counts, dates, hints, empty fields |
| `shade` at low alpha | hairlines (`border-shade/10`) and quiet fills (`bg-shade/5`); never black, so it can turn light in dark |

**Deadlines and errors**

| Token | Use it for |
|---|---|
| `due-ink` | amber text: due today or within a week |
| `due`, `due-soft`, `due-deep` | amber as a solid fill, as a soft fill, and the text on the solid fill |
| `over-deep-ink` | red text: late, or failed |
| `over-ink` | an error message, and a menu entry that deletes |
| `over-deep` | a red fill with white text on it |
| `over` | a red mark or faint wash; white text on it is under 4.5:1 |
| `priority-*` | a priority's flag, drawn only where a priority is set |

A deadline colours one word or one pill, never the row. A list row says it as coloured text at its right end. Where the date is a chip (the Item form, a whiteboard card) it is a pill that fills as the date nears (`apps/web/src/dueDate.ts`).

**Categories**

The eight `cat-*` colours are slate, teal, green, amber, rose, violet, sky and grey, always offered in that order (`SWATCHES`). Write `cat-<name>` on `cat-<name>-tint`.

Where a person picks one, it means what they decide and has one fixed place:

- **An Item's colour** is a stripe down the left edge of its row or card, never a fill, since the fill says picked.
- **A Panel's colour** is its frame, its heading's fill and its name. Its rows are never tinted.

## Workspace themes

There are eight, designed as sets: Violet (the default), Blue, Terracotta, Teal, Magenta, Amber, Cyan and Olive. Nobody picks a free colour, because each set is checked for contrast.

A Workspace's colour shows in the stripe along the top of the header, its tab, the logo's fourth square, and the accent:

| Token | Use it for |
|---|---|
| `accent` | a filled button, a pressed toggle, the focus ring, the line under the open Dashboard |
| `on-accent` | text on a fill of `accent`; never `text-white` |
| `accent-hover` | that fill under the pointer |
| `accent-deep` | the accent as text or as a rule across the page |
| `accent-tint` | the quiet chosen or hovered fill, with `accent-deep` text |
| `accent-soft` | the soft ring round a focused field |

- **`on-accent` is dark ink on Terracotta, Teal, Amber, Cyan and Olive** and white on the other three, because white on those five is under 4.5:1.
- **Text and rules take `accent-deep`, never `accent`**, which is too pale on the lighter themes.
- **Menus and dialogs wear the default violet in every Workspace.** They are drawn outside the element that sets the accent (`apps/web/src/pages/Layout.tsx`).
- **Choose a theme's `deep` by hand and test it**: a fixed darkening that reads on Violet fails on Amber.
- **Do not change a `tint`.** It is stored, and it is how a Workspace finds its theme: the old value would get Violet's text shades. `deep` and `onAccent` are not stored and can change.
- **Do not use `bar` or `header`.** They are still stored and tested, but the app does not draw them.

## Typography

Inter Variable, served by the app itself from the `@fontsource-variable/inter` package: the installed app has to paint offline.

| Role | Size and weight |
|---|---|
| Name of a page that stands alone (logon) | `text-xl`, semibold |
| Title of a dialog or window | `text-base`, semibold, `ink-strong` |
| Name of a Panel | `text-[15px]`, semibold, `ink-strong` |
| Body text | 15px at a 1.55 line height, the default |
| Rows, buttons, menu entries, fields | `text-sm` |
| Counts, dates, sources, hints | `text-xs`, `ink-faint` |
| Heading of a group or label of a field | `text-xs` or `text-[11px]`, semibold, uppercase, letter-spaced |

- **An uppercase heading is `accent-deep` when it names a place** (a Section, a Dashboard, a group of rows) and `ink-faint` when it labels a field.
- Buttons are medium, names semibold.
- **Numbers that change or line up** take `tabular-nums`.

## Spacing and shape

Spacing is Tailwind's scale: `p-5` in a dialog, `px-3 py-1.5` in a button, `p-1` in a menu with `px-2 py-1.5` entries, `gap-2` between controls.

| Radius | Use it for |
|---|---|
| `rounded` or `rounded-sm` | marks, and things inside a control or menu |
| `rounded-md` | buttons, fields, menus |
| `rounded-lg` | dialogs, popovers, notices, toasts |
| `rounded-xl` | a Panel, a settings card |
| `rounded-full` | chips and pills |
| none | a well |

A hairline or a change of tone sets a box apart. A filled accent button takes `milled`, a faint sheen over its colour.

## Elevation

A Panel is a flat card with a hairline. A shadow is for what lies over the page or stands alone on it.

- `shadow-lg` is for what floats: dialogs, menus, popovers, toasts.
- `shadow-panel` is for a single card on an empty page, such as the logon card, and for a card on a whiteboard.

Layers stack in one order, lowest first:

1. The page's content.
2. Bars pinned to it: the Dashboard filter and the selection bar (`z-20`).
3. Menus, submenus and dialogs with their dimming (`z-floating`).
4. The undo toast and the "Updating" notice (`z-50`).

## States

| State | How it looks |
|---|---|
| Hover, on a row | `row-hover`, a grey, so it never reads as picked |
| Hover, on a menu entry or quiet button | `accent-tint` with `accent-deep` text |
| Hover, on a filled button | `accent-hover` |
| Picked row | `row-picked`, and `row-picked-hover` under the pointer |
| Chosen one of a few (tab, segment, section) | `accent-tint` with `accent-deep` text |
| Pressed toggle, such as a filter option | filled `accent` with `on-accent`; unpressed has no fill |
| Filter field holding a value | a 2px `accent` border |
| Keyboard focus | a 2px `accent` outline or ring; a text box takes an `accent` border and a soft ring |
| Empty field shown as a chip | an outline with the field's own name in `ink-faint`; once set it is filled and says its value |
| Disabled | half opacity; a menu entry stays in place, goes `ink-faint` and says why |
| Just arrived at (Go to panel, Show) | a 2px `accent` outline for a moment |
| Refused | the reason in `over-ink` next to the control, with what was typed kept |

Controls that appear only under the pointer are for a mouse. They stay in the tab order, and a touch screen always shows them (`pointer-fine:`).

## Components to reuse

All are in `apps/web/src/components/`.

| Need | Use |
|---|---|
| A menu, from ⋮ or a right-click | `Menu.tsx` |
| A yes-or-no question, deleting included | `DeleteQuestion.tsx` |
| Asking for a name | `NameQuestion.tsx` |
| A window with a list or settings in it | `ManageWindow.tsx`; with sections, `SettingsModal.tsx` |
| One choice of a few that stays visible | `Segmented.tsx` |
| Priority and due date buttons | `StripChoices.tsx` |
| A heading across a Dashboard | `SectionBand.tsx` |
| The mark | `Logo.tsx`; never a letter C, which is Conselit's own mark |

A dialog ends with the way out, outlined, then its answer, filled.

## Phone

A phone is any window under 768px (`isPhoneWidth`).

- **A form fills the screen**, with the way out as plain text at the top left and the answer at the top right, so the keyboard covers neither. Mark the dialog `data-sheet` and its buttons `data-sheet-actions`; `styles.css` does the rest.
- **A short yes-or-no question stays a small centred card**: mark neither.
- **Settings turns full screen at 640px**, not 768px.
- **A bar of controls becomes one summary line and a bottom sheet**, as the Dashboard filter does.
- **Targets are at least 36px, and 44px in the bars** a thumb uses.
- **A text box that takes focus is `text-base`**: iOS zooms into anything smaller and does not zoom back.
- **Anything that touches a screen edge adds `--edge-top`, `--edge-right`, `--edge-bottom` or `--edge-left`**, which hold the space of the notch and the home bar.

## The dark appearance

The same names take a second set of values under `html[data-app-dark]` in `styles.css`.

- **Dimmed, not inverted**: a near-black page, grey text, cards a notch lighter than the page, wells darker than it. A dialog is the cards' colour, so its ring and shadow set it apart.
- **A new colour keeps its light value in dark until you give it one there.**
- **The accent is computed, not listed**: `shellColours` lifts the tint towards white for text and mixes it into the page for the chosen fill. A theme needs no dark values.
- `widget-*` is for the Android widget's picture in Settings only, and is the same in both, since the real widget follows the phone and not Cockpit.

## The dark Car view

The Car view has a night look of its own, switched from inside it and always on while the app is dark. Its tokens are `night*`, used nowhere else.

`night-faint` is the one text colour allowed at 3:1, for placeholder and provisional words. A new surface under Capture stays light there until it gets a rule under `html[data-car-dark]` in `styles.css`.

## The Harness Monitor

The Monitor shares Cockpit's type, inks, wells and violet, and shares no code with it. `apps/harness-monitor/src/look.ts` holds its own copy of the values, so **a token changed in `styles.css` is changed there by hand**. Its graphite top bar, violet band and page greys are its own.

**Every page and every chart, tile or table explains itself.** A page opens with the question it answers. Each chart has an (i) beside its heading, not in it, drawn by `src/explain.ts`. That text is fixed; a note worked out from the figures goes under the chart.

**Charts use a palette of their own**, `--series-1` to `--series-8` and `--series-grey`, since one hue shows how much but not which:

- **Red means bad and green means a verdict that is fine.** Neither is ever a series.
- **A series keeps its colour by what it is, never by its rank.** The ninth and later fold into a grey *Other*; no chart starts the colours again.
- **Grey sits at one end of a stacked bar, next to violet, orange or blue**, the only hues it stands apart from.
- **A step of the process has one colour on every page**: take it from `STEP` in `src/palette.ts`, never pick a slot.
- **Stacked parts keep a hairline between them**, and a line chart fades the other lines when one is pointed at, because no palette tells every pair apart past six.
- **A colour that names nothing is not drawn.**

`apps/harness-monitor/tests/unit/chart-palette.test.ts` holds each mark to 3:1 against the chart and neighbouring colours apart, for colour-blind readers too.
