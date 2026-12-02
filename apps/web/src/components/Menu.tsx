import { Fragment, useCallback, useRef, useState } from 'react';
import { chooseMenuPlacement, type MenuPlacement } from '../menuPlacement';
import { useRoomForTheInbox } from '../roomForTheInbox';
import * as ContextMenu from '@radix-ui/react-context-menu';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';

/**
 * The control that opens a menu, wherever a menu is opened ("Open every menu
 * from the same control", issue 115).
 *
 * **Three dots mean a menu opens here, with one deliberate exception.**
 * Before this, the header's was a bordered pill, an item row's was faint and
 * unbordered, and the one at the right of the dashboard bar was not a menu at
 * all - it was a link to a settings page wearing a menu's clothes. Same
 * glyph, three meanings, and the next feature would have added a fourth: the
 * functional definition's "Dashboards and Panels" promises every Panel a menu
 * of its own.
 *
 * **Vertical, and drawn rather than typed.** `···` is a horizontal ellipsis -
 * punctuation, whose size and baseline are the font's to decide, and which
 * reads as an abbreviation rather than as a control. The vertical triplet is
 * what a browser and a phone use for this, and as an icon it is the size this
 * file says it is.
 *
 * **The exception: the profile** (`pages/Layout.tsx`), a circle carrying your
 * initial, since two identical triplets side by side on the chrome read as one
 * undifferentiated pair rather than two controls. It is its own
 * `DropdownMenu.Trigger` and does not come through here.
 *
 * One component rather than one class string, so a call site cannot take the
 * look without the behaviour: the trigger carries its own accessible name,
 * which is what the walks and the tests reach for.
 */
export function MenuTrigger({
  label,
  className,
  onChrome = false,
  disabled = false,
  ref,
}: {
  label: string;
  className?: string;
  /**
   * Whether this one sits on the chrome rather than on the sheet. The chrome is
   * near-black in every theme, so the ink and the accent tint that a menu wears
   * everywhere else are both invisible on it.
   *
   * A flag rather than a class passed in, because the two sets have to replace
   * each other whole: `text-ink-faint` and `text-chrome-ink-faint` are
   * utilities of the same specificity, so which one won would be decided by
   * their order in the generated stylesheet rather than by the call site.
   */
  onChrome?: boolean;
  /**
   * Unavailable while a row's menu has to step aside for something else on the
   * row ("Pick a row by ctrl/shift-click instead of aiming for a checkbox, and
   * suspend single-row actions while a selection is held", issue 438) - a
   * selection suspends every row's own menu, so acting on one row while
   * several are picked cannot happen through it.
   *
   * `aria-disabled` rather than native `disabled`, the same reason `RowMenu`'s
   * own entries carry below and `MoveAStep` restates: native `disabled` takes
   * a control out of Tab order with no explanation, where this stays reachable
   * and dimmed. Refusing to *open* while unavailable is the caller's, since
   * that also has to close a menu already open when a selection starts
   * elsewhere - `aria-disabled` alone tells nobody that.
   */
  disabled?: boolean | undefined;
  /** Held where something has to put the focus back on this control afterwards. */
  ref?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <DropdownMenu.Trigger
      ref={ref}
      aria-label={label}
      {...(disabled ? { 'aria-disabled': true } : {})}
      className={`${menuButtonClassName(onChrome, className)}${disabled ? ' opacity-40' : ''}`}
    >
      <MenuDots />
    </DropdownMenu.Trigger>
  );
}

/**
 * The look alone, shared by `MenuTrigger` (a `DropdownMenu.Trigger`) and
 * `SurfaceMenuButton` (a plain button that fires a `SurfaceMenu` instead) -
 * one component could not wrap both, Radix requiring its own trigger
 * primitive for each, but the class string is the whole of what makes the two
 * read as one control. An Item row's ✓ wears it too, sitting beside the dots.
 *
 * **The open highlight reads two different elements' state.** `MenuTrigger`
 * is itself the thing Radix marks `data-state="open"` on. `SurfaceMenuButton`
 * is not - its `SurfaceMenu` is open on the header beside it (found in
 * review: without this, the button never highlighted while its own menu was
 * open) - so it reads its ancestor's state instead, through Tailwind's
 * `group-*` variant, which needs that ancestor to carry the literal class
 * `group` (`PanelCard.tsx`'s header does).
 *
 * **Every `data-[state=open]:...`/`group-data-[state=open]:...` utility is
 * written out whole, in every branch, rather than built by interpolating the
 * variant prefix in** (found in review). Tailwind's scanner greps source
 * text for a complete class name; it does not evaluate the template
 * literal, so `` `${open}:bg-accent-tint` `` never appears as one and no
 * utility is generated for it - silently, since nothing here fails to
 * compile or render, the class attribute just carries a string with no
 * matching CSS rule. The four-branch, fully-literal form costs repetition;
 * the alternative costs a highlight nobody sees.
 */
export function menuButtonClassName(
  onChrome: boolean,
  className?: string,
  ownState: 'self' | 'ancestor' = 'self',
) {
  const colors =
    ownState === 'self'
      ? onChrome
        ? 'text-chrome-ink-faint hover:bg-white/10 hover:text-chrome-ink focus-visible:outline-chrome-ink-soft data-[state=open]:bg-white/10 data-[state=open]:text-chrome-ink'
        : 'text-ink-faint hover:bg-accent-tint hover:text-accent-deep focus-visible:outline-accent data-[state=open]:bg-accent-tint data-[state=open]:text-accent-deep'
      : onChrome
        ? 'text-chrome-ink-faint hover:bg-white/10 hover:text-chrome-ink focus-visible:outline-chrome-ink-soft group-data-[state=open]:bg-white/10 group-data-[state=open]:text-chrome-ink'
        : 'text-ink-faint hover:bg-accent-tint hover:text-accent-deep focus-visible:outline-accent group-data-[state=open]:bg-accent-tint group-data-[state=open]:text-accent-deep';
  // 36px, comfortably past the 24px minimum target size and reachable with a
  // thumb, in a bar whose other controls are smaller than that: the control
  // is what has to be hittable, not the text beside it.
  return `inline-flex size-9 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 ${colors}${className ? ` ${className}` : ''}`;
}

/** The vertical triplet itself - see `MenuTrigger`'s doc comment for why this glyph. */
function MenuDots() {
  return (
    <svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden="true">
      <circle cx="8" cy="3.2" r="1.5" />
      <circle cx="8" cy="8" r="1.5" />
      <circle cx="8" cy="12.8" r="1.5" />
    </svg>
  );
}

/**
 * The same "···" control, wired to open a `SurfaceMenu` instead of a
 * `DropdownMenu.Root` - for a Panel, whose header is already `SurfaceMenu`'s
 * trigger but is also the drag handle, right-click and the menu key being
 * easy to miss under a gesture with a more obvious job. Fires the same faked
 * `contextmenu` event `opensOnKey`/`opensOnActivate` already do
 * (`opensCentredOn`), centred on the button itself rather than the header, so
 * the menu opens under the hand that asked for it.
 *
 * A plain button rather than `ContextMenu.Trigger`: `SurfaceMenu` already has
 * one trigger, the header, and Radix's context menu supports exactly one -
 * this only has to make the same event the header's other ways in already
 * make.
 */
export function SurfaceMenuButton({
  label,
  onChrome = false,
  className,
}: {
  label: string;
  onChrome?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="menu"
      onKeyDown={(event) => {
        // Otherwise Enter or Space bubbles to the header's own `opensOnKey`
        // first, which reads `event.currentTarget` as the header rather than
        // this button - opening the menu off-centre - and its own
        // `preventDefault` swallows the key before the browser turns it into
        // this button's own click, so `onClick` below never runs at all
        // (found in review).
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
      onClick={(event) => {
        // Otherwise this also reads, wrongly, as a click on the header
        // beneath it - `opensOnActivate`'s own `detail` check already leaves
        // a real click alone, but stopping here says so rather than relying
        // on it.
        event.stopPropagation();
        opensCentredOn(event.currentTarget);
      }}
      className={menuButtonClassName(onChrome, className, 'ancestor')}
    >
      <MenuDots />
    </button>
  );
}

const SIDE_OFFSET_PX = 4;

/** The panel a menu opens into, portalled so no bar can clip it. */
export function MenuContent({
  children,
  onCloseAutoFocus,
  align = 'end',
  long = false,
}: {
  children: React.ReactNode;
  onCloseAutoFocus?: (event: Event) => void;
  /** Whether it can hold more entries than a screen, as a Status offering stages can: it scrolls rather than running off the screen. */
  long?: boolean;
  /** Which edge of the control the panel lines up with: a chip at the start of a row opens from its own left. */
  align?: 'start' | 'end';
}) {
  const onAPhone = !useRoomForTheInbox();
  const [placement, setPlacement] = useState<MenuPlacement>('below');
  // Measured once, before the first paint, from the entries' whole height (`scrollHeight` counts what a cap would hide).
  const place = useCallback(
    (panel: HTMLDivElement | null) => {
      const button = panel?.id ? document.querySelector(`[aria-controls="${CSS.escape(panel.id)}"]`) : null;
      if (!panel || !button) return;
      const at = button.getBoundingClientRect();
      const edge = 8 + SIDE_OFFSET_PX;
      setPlacement(
        chooseMenuPlacement({
          menuHeight: panel.scrollHeight + (panel.offsetHeight - panel.clientHeight),
          roomBelow: window.innerHeight - at.bottom - edge,
          roomAbove: at.top - edge,
          long,
          onAPhone,
        }),
      );
    },
    [long, onAPhone],
  );
  const beside = placement === 'beside';
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        ref={place}
        // Beside its button the menu is lined up with the button's top and Radix shifts it up along the screen
        // until all of it is in view.
        side={beside ? 'left' : placement === 'above' ? 'top' : 'bottom'}
        align={beside ? 'start' : align}
        sideOffset={SIDE_OFFSET_PX}
        // Never taller than the room on the side it opens to: a menu taller than the whole screen scrolls rather
        // than running off it, where its first entries could not be reached.
        collisionPadding={8}
        onCloseAutoFocus={onCloseAutoFocus}
        className={`z-floating min-w-44 overflow-y-auto rounded-md border border-shade/10 bg-surface p-1 shadow-lg ${long ? 'max-h-[min(60vh,var(--radix-dropdown-menu-content-available-height))]' : 'max-h-(--radix-dropdown-menu-content-available-height)'}`}
      >
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
}

/**
 * The panel a right-click opens, for a surface that already has a button-opened
 * `MenuContent` of its own - the item row, whose entries are one list drawn
 * into either primitive (`ItemRow`). Portalled and looking the same as
 * `MenuContent`, so the two ways in are one menu.
 */
export function ContextMenuContent({
  label,
  children,
  onCloseAutoFocus,
}: {
  label: string;
  children: React.ReactNode;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <ContextMenu.Portal>
      <ContextMenu.Content
        aria-label={label}
        // As `MenuContent`: scrolls on a short screen rather than running off it.
        collisionPadding={8}
        onCloseAutoFocus={onCloseAutoFocus}
        className="z-floating max-h-(--radix-context-menu-content-available-height) min-w-44 overflow-y-auto rounded-md border border-shade/10 bg-surface p-1 shadow-lg"
      >
        {children}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}

/** One entry. Exported as a class because entries are `asChild` as often as not. */
export const menuItemClass =
  'block cursor-default rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-accent-tint data-[highlighted]:text-accent-deep';

/** An entry with something at its far end - a tag, a state, a tick. */
export const menuItemSplitClass =
  'flex cursor-default items-center justify-between gap-6 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-accent-tint data-[highlighted]:text-accent-deep';

/** An entry that deletes something, which is the one kind that is coloured. */
export const destructiveItemClass =`${menuItemClass} text-over-ink data-[highlighted]:bg-over/10 data-[highlighted]:text-over-ink`;

/**
 * An entry that cannot be chosen. It stays visible, reachable and says why,
 * rather than going - so it still highlights as the focus moves over it, and
 * looks unavailable rather than looking like nothing.
 */
export const unavailableItemClass = `${menuItemClass} text-ink-faint data-[highlighted]:bg-shade/5 data-[highlighted]:text-ink-faint`;

export interface MenuEntry {
  label: string;
  /**
   * What choosing it does. It is handed the control the menu was opened from,
   * because whatever it opens has to be able to put the focus back there when
   * it closes - a dialog opened this way has no trigger of its own to return
   * to, and dropping the focus to the top of the page is how a keyboard user
   * loses their place in a list.
   */
  onSelect: (openedFrom: HTMLElement | null) => void;
  /**
   * That choosing it opens nothing, so the focus belongs back on the control
   * the menu was opened from.
   *
   * The default is the opposite because most entries open something - a name
   * field, a question - and putting the focus back would take it straight off
   * whatever had just opened. An entry that only *does* a thing has nowhere
   * else for the focus to go, and dropping it to the top of the page is how a
   * keyboard user loses their place in the list - which is worst for exactly
   * the entry that wants choosing several times in a row ("Reorder
   * workspaces", issue 31).
   */
  keepsFocus?: boolean | undefined;
  /** Why this cannot be chosen. Present means unavailable; it is said, not hidden. */
  unavailable?: string | undefined;
  destructive?: boolean | undefined;
  /**
   * A separator above it, for an entry that is a different kind from the ones
   * before it - the account's entries change what this session shows, and one
   * that changes something for everybody stands apart from them.
   */
  separatorBefore?: boolean | undefined;
  /**
   * That the entry is a setting which is on or off, drawn as a checkbox entry
   * with a tick at its far end when on. Absent on an entry that is an action.
   * Drawn by `SurfaceMenu` alone, the one menu that offers a setting so far.
   */
  checked?: boolean | undefined;
}

/** The tick a setting's entry carries at its far end while it is on. */
function Tick({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className="w-3 text-accent-deep">
      {on ? '✓' : ''}
    </span>
  );
}

/**
 * The menu a row carries, holding what can be done to that row ("Ask before
 * deleting in a dialog, from the row's own menu", issue 116), on an Item in a list.
 *
 * One component rather than the same dozen lines in each: what they offer
 * differs, how a row offers it does not. A workspace, a dashboard and a panel
 * open a `SurfaceMenu` on the tab or header itself, a workspace and a
 * dashboard because they are tabs rather than rows and a panel because its
 * header is the trigger already, under the pointer. **The open one also gets
 * this component** - a visible "…" elsewhere, fed the same entries
 * (`WorkspaceTabs.tsx`, `DashboardBar.tsx`), since a menu reachable only by
 * gesture was invisible until found ("Give the open workspace and dashboard
 * their own "…", and split the header's menu into settings and you", issue
 * 567).
 *
 * The entries are named for the action alone - "Rename", "Delete" - because the
 * control that opened them is named for the row, so a reader who cannot see the
 * screen has already been told which one this is.
 */
export function RowMenu({
  label,
  entries,
  onChrome = false,
}: {
  label: string;
  entries: MenuEntry[];
  /** Whether this one sits on the chrome rather than on the sheet - see `MenuTrigger`. */
  onChrome?: boolean;
}) {
  const chose = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <DropdownMenu.Root>
      <MenuTrigger label={label} onChrome={onChrome} ref={trigger} />
      <MenuContent
        onCloseAutoFocus={(event) => {
          // Choosing an entry usually opens something that takes the focus
          // itself: the name field, or the question. Radix puts the focus back
          // on this control as the menu closes, which would take it straight
          // back off whatever had just opened - so the restore is skipped
          // exactly when something else is claiming the focus, and kept when
          // the menu was simply dismissed, or when the entry chosen opens
          // nothing and said so (`keepsFocus`).
          const claimed = chose.current;
          chose.current = false;
          if (!claimed) return;
          event.preventDefault();
        }}
      >
        {entries.map((entry, at) => (
          <Fragment key={entry.label}>
            {entry.separatorBefore && at > 0 && (
              <DropdownMenu.Separator className="my-1 h-px bg-shade/10" />
            )}
            <DropdownMenu.Item
              // `aria-disabled` rather than `disabled`, which is not a smaller
              // way of saying the same thing: Radix takes `disabled` out of the
              // menu's roving focus, so arrow keys, Home/End and typeahead all
              // skip it and a keyboard reader never reaches the entry at all -
              // which is worse than the offered-then-refused it replaced, and
              // only for the people who could not see it was there. It stays
              // reachable, says why it cannot be chosen, and does nothing when
              // it is; `preventDefault` on the choice also leaves the menu open,
              // so choosing it does not read as having worked.
              {...(entry.unavailable
                ? { 'aria-disabled': true, 'aria-label': `${entry.label}: ${entry.unavailable}` }
                : {})}
              className={
                entry.unavailable
                  ? unavailableItemClass
                  : entry.destructive
                    ? destructiveItemClass
                    : menuItemClass
              }
              onSelect={(event) => {
                if (entry.unavailable) {
                  event.preventDefault();
                  return;
                }
                chose.current = !entry.keepsFocus;
                entry.onSelect(trigger.current);
              }}
            >
              {entry.label}
              {entry.unavailable && (
                // Inside the entry rather than beside it, so it is part of what
                // the entry is called: an entry that cannot be chosen and gives
                // no reason is indistinguishable from one that is broken.
                <span className="block text-xs">{entry.unavailable}</span>
              )}
            </DropdownMenu.Item>
          </Fragment>
        ))}
      </MenuContent>
    </DropdownMenu.Root>
  );
}

/**
 * The menu a tab or a panel carries, holding what can be done to the
 * workspace, dashboard or panel it names ("Change a workspace or a dashboard
 * on the tab it is", issue 267).
 *
 * **The tab is its own trigger, and carries no button.** A strip of tabs is
 * the thing you use all day, and a three-dot button on every one would be
 * permanent chrome for something done a few times a month - and it would
 * have to fit beside the name in a strip that already scrolls. A dashboard
 * or workspace tab opens its menu:
 *
 * - **a right-click**, anywhere on the tab, which is what a pointer has;
 * - **a press on the tab you are already on**, which is what a finger has:
 *   that press has no other job, since you are looking at what it would
 *   switch to, and it is the only way in that needs no gesture at all
 *   (`opensOnPress`);
 * - **the keyboard's own menu key**, on the focused tab, which the browser
 *   turns into the same event a right-click makes, so the keyboard costs
 *   nothing to support.
 *
 * **A panel's header opens two of those same three ways - right-click and
 * the menu key, not a press on itself - and also carries a visible button
 * (`SurfaceMenuButton`).** The header is under the pointer for a
 * different reason than a tab is: it is already the handle you drag to move
 * the panel, so right-click and the menu key answer a target that is mostly
 * asked to do something else - which is why this one surface earns the
 * button the rest of the app already keeps off permanent chrome for
 * ("Open a Panel's menu the way a tab opens its, not from a button", pull
 * request 305, tried removing it; restored because it went unfound often
 * enough to be worth the pixel back). A panel has no "already open" state to
 * repurpose `opensOnPress`'s way, so it never passes one.
 *
 * (A long press may open either as well, which is Radix's own doing on a
 * touchscreen. A tab relies on it for nothing, since a press already opens
 * it; a panel's long press is what a touchscreen has left once its plain tap
 * is spent on the drag, driven by `choosePanelAction`'s `holdPanelHeader` -
 * the button is what a touchscreen actually reaches for.)
 *
 * **The menu is the row menu's, in a context menu's clothes.** Same entries,
 * same look, same rules about an entry that cannot be chosen: only the way it
 * is opened differs, and that is the whole reason this is a second component
 * rather than a flag on `RowMenu` - Radix keeps context menus and dropdowns in
 * separate primitives because what opens them is different.
 */
export function SurfaceMenu({
  label,
  entries,
  children,
  disabled = false,
}: {
  /** What the menu is called to somebody who cannot see the tab or panel it belongs to. */
  label: string;
  entries: MenuEntry[];
  /** The tab or the panel itself, which is the trigger. */
  children: React.ReactNode;
  /**
   * Shut while something else on the trigger already owns right-click and the
   * keyboard menu key - a panel being renamed edits its name in place, on the
   * same header this opens from, so the menu has to step aside rather than
   * fight the rename box for them.
   */
  disabled?: boolean;
}) {
  const chose = useRef(false);
  const tab = useRef<HTMLElement>(null);

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger ref={tab} asChild disabled={disabled}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenuContent
        label={label}
        onCloseAutoFocus={(event) => {
          // The row menu's reasoning, and the same code: an entry that opens
          // something has to keep the focus it just took.
          const claimed = chose.current;
          chose.current = false;
          if (!claimed) return;
          event.preventDefault();
        }}
      >
        {entries.map((entry, at) => (
          <Fragment key={entry.label}>
            {entry.separatorBefore && at > 0 && (
              <ContextMenu.Separator className="my-1 h-px bg-shade/10" />
            )}
            {entry.checked !== undefined ? (
              // A setting rather than an action: a checkbox entry, so a reader
              // hears whether it is on before choosing it.
              <ContextMenu.CheckboxItem
                checked={entry.checked}
                className={menuItemSplitClass}
                onSelect={() => {
                  chose.current = !entry.keepsFocus;
                  entry.onSelect(tab.current);
                }}
              >
                {entry.label}
                <Tick on={entry.checked} />
              </ContextMenu.CheckboxItem>
            ) : (
              <ContextMenu.Item
                {...(entry.unavailable
                  ? { 'aria-disabled': true, 'aria-label': `${entry.label}: ${entry.unavailable}` }
                  : {})}
                className={
                  entry.unavailable
                    ? unavailableItemClass
                    : entry.destructive
                      ? destructiveItemClass
                      : menuItemClass
                }
                onSelect={(event) => {
                  if (entry.unavailable) {
                    event.preventDefault();
                    return;
                  }
                  chose.current = !entry.keepsFocus;
                  entry.onSelect(tab.current);
                }}
              >
                {entry.label}
                {entry.unavailable && <span className="block text-xs">{entry.unavailable}</span>}
              </ContextMenu.Item>
            )}
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu.Root>
  );
}

/**
 * What a press on the tab you are already on does: open that tab's
 * `SurfaceMenu` instead of going where you already are.
 *
 * Tab-only: a panel has no "already open" state to repurpose this way, so it
 * never passes one (see `SurfaceMenu`'s own doc comment).
 *
 * It opens the menu by making the event the trigger is listening for, rather
 * than by holding the menu open in state, because Radix's context menu has no
 * open of its own to set - which is also what keeps this one behaviour rather
 * than a second, parallel way for a tab menu to be open.
 *
 * The coordinates are the press's own, so the menu appears under the finger
 * that asked for it rather than at a corner of the tab.
 */
export function opensOnPress(here: boolean) {
  return (event: React.MouseEvent<HTMLElement>) => {
    if (!here) return;
    // A press, rather than a keyboard's Enter on the focused tab: that arrives
    // as a click with no pointer behind it (`detail` 0, and coordinates of
    // zero), so opening the menu on it would put the menu in the corner of the
    // window. The keyboard has the menu key for this, which arrives as the
    // event below rather than as a click.
    if (event.detail === 0) return;
    event.preventDefault();
    event.currentTarget.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        button: 2,
      }),
    );
  };
}

/**
 * Fakes a context menu centred on `target`, the same trick `opensOnPress`
 * plays from a pointer's own coordinates - shared because `opensOnKey`,
 * `opensOnActivate` and `SurfaceMenuButton` above all need it and none of
 * them has a pointer to read coordinates off.
 */
function opensCentredOn(target: HTMLElement) {
  const box = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
      button: 2,
    }),
  );
}

/**
 * What Enter or the space bar does on a panel's header: open its
 * `SurfaceMenu` the way a right-click would (found in review).
 *
 * Panel-only, and the reverse of `opensOnPress`'s carve-out: a tab is a
 * `Link`, which the browser already opens or activates on Enter, so a
 * second handler there would fight it for the key rather than fill a gap. A
 * panel's header activates nothing, and the browser's own menu key - the
 * fallback everywhere else in `SurfaceMenu` - does not exist on macOS, so
 * without this a keyboard-only user on that platform has no way to reach a
 * panel's menu at all, and therefore no way to Rename, Move or Delete one.
 */
export function opensOnKey(disabled: boolean) {
  return (event: React.KeyboardEvent<HTMLElement>) => {
    if (disabled) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    opensCentredOn(event.currentTarget);
  };
}

/**
 * What a screen reader's own activation gesture does on a panel's header -
 * VoiceOver's VO+Space, or the double-tap it stands in for on iOS (found in
 * review, on `opensOnKey` above).
 *
 * `role="group"` names the header without hiding what is inside it
 * (`SurfaceMenu`'s own doc comment), but it is not a widget role, so an
 * activation gesture is not delivered as the `keydown` `opensOnKey` reads -
 * it lands as a `click` carrying no pointer of its own, which is the same
 * `detail` 0 `opensOnPress` already reads to tell a keyboard's Enter on a
 * tab from a real press. A real mouse click carries at least 1: the
 * header's own drag owns that one, and opens nothing on its own.
 */
export function opensOnActivate(disabled: boolean) {
  return (event: React.MouseEvent<HTMLElement>) => {
    if (disabled || event.detail !== 0) return;
    opensCentredOn(event.currentTarget);
  };
}
