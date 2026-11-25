import { useState, type RefObject } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQuery } from '@tanstack/react-query';
import { categoryKey } from '@cockpit/shared';
import { changes } from '../api/changes';
import { snapshotQuery } from '../api/queries';
import { categoryChoices, enterPicks } from '../categories';
import { categoryChipClass } from './StripChoices';

/**
 * Setting an Item's category ("Item categories: an Item can't be given a
 * category", issue 1997; "D · Setting the category on an Item" on the parent's
 * mockup canvas): a box to type in, the categories used on the Item's Panels
 * with their counts narrowed as you type, *+ New category "…"* for anything
 * else, and *No category*. Opened from the row and card menu's *Category…* and
 * from the form's chip. What a choice does - written at once from a row, held
 * until Save or written at once docked in the form - is the caller's, so this
 * only reports it.
 */

/** Whether a choice is the category the Item already carries, in whatever spelling, so picking it writes nothing. */
const sameCategory = (a: string | null, b: string | null) => (a === null || b === null ? a === b : categoryKey(a) === categoryKey(b));

const CATEGORY_POPOVER =
  'z-floating w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-shade/10 bg-surface p-3 text-sm text-ink shadow-lg';

export interface CategoryChoice {
  /** The Workspace the Item is drawn in, whose held copy the suggestions come from. */
  workspaceId: string;
  itemId: string;
  /** What names the Item, for the picker's subtitle. */
  label: string;
  /** The category it carries now, or the form's choice not yet saved. */
  category: string | null;
  /** A category chosen, trimmed and within the limit, or `null` for none. */
  onCategory: (category: string | null) => void;
}

/** The picker itself. */
export function CategoryChoices({ workspaceId, itemId, label, category, onCategory }: CategoryChoice) {
  const [typed, setTyped] = useState('');
  // With this tab's changes drawn over it, so a category just set elsewhere is counted before it is read back.
  const { data: held } = useQuery({ ...snapshotQuery(workspaceId), enabled: false, select: (read) => changes.drawnOver(read) });
  const choices = categoryChoices(held ?? { items: [], filings: [], panels: [] }, itemId, typed);
  /** Every line Enter and the arrow keys move over: the suggestions, then the new one. */
  const lines = [...choices.suggestions.map((one) => one.name), ...(choices.offerNew ? [choices.offerNew] : [])];
  const [moved, setMoved] = useState<number | null>(null);
  /** The line Enter picks: the one the arrows moved to, else what is typed or the current category (`enterPicks`). */
  const active = lines.length === 0 ? -1 : moved !== null ? Math.min(moved, lines.length - 1) : enterPicks(lines, typed, category);
  const choose = onCategory;
  return (
    <div className="flex flex-col gap-2">
      <div className="truncate text-xs text-ink-faint">Category of “{label}”</div>
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
        Category
        <input
          autoFocus
          value={typed}
          placeholder="Type a category"
          aria-invalid={choices.refused !== null}
          onChange={(event) => {
            setTyped(event.target.value);
            setMoved(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (lines.length === 0) return;
              const step = event.key === 'ArrowDown' ? 1 : -1;
              // From no line, Down goes to the first and Up to the last.
              setMoved(active < 0 ? (step > 0 ? 0 : lines.length - 1) : (active + step + lines.length) % lines.length);
              return;
            }
            // An Enter that only confirms a word an input method is composing picks nothing.
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (active >= 0) choose(lines[active]!);
          }}
          className="rounded-md border border-shade/10 bg-field px-2 py-1.5 text-sm font-normal text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40"
        />
      </label>
      {choices.refused !== null && (
        <p role="alert" className="text-sm text-over-ink">
          {choices.refused}
        </p>
      )}
      {choices.suggestions.length > 0 && (
        <>
          <div className="mt-1 text-xs font-semibold tracking-[0.06em] text-ink-faint uppercase">
            Used on {choices.panels.join(', ')}
          </div>
          <div role="group" aria-label="Categories in use" className="flex flex-col">
            {choices.suggestions.map((one, at) => (
              <button
                key={one.name}
                type="button"
                aria-pressed={category !== null && categoryKey(one.name) === categoryKey(category)}
                onClick={() => choose(one.name)}
                onMouseEnter={() => setMoved(at)}
                className={`flex items-center justify-between rounded-md px-2 py-1.5 text-left text-sm text-ink ${at === active ? 'bg-accent-tint' : ''}`}
              >
                <span className="truncate">{one.name}</span>
                <span className="shrink-0 text-xs text-ink-faint">
                  {one.count === 1 ? '1 item' : `${one.count} items`}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {choices.offerNew && (
        <button
          type="button"
          onClick={() => choose(choices.offerNew)}
          onMouseEnter={() => setMoved(lines.length - 1)}
          className={`truncate rounded-md border-t border-shade/10 px-2 py-1.5 text-left text-sm text-accent-deep ${active === lines.length - 1 ? 'bg-accent-tint' : ''}`}
        >
          + New category “{choices.offerNew}”
        </button>
      )}
      <div className="flex items-center justify-between border-t border-shade/10 pt-2">
        <button type="button" onClick={() => choose(null)} className="py-1 text-sm text-ink-soft hover:text-ink">
          No category
        </button>
        <span className="text-xs text-ink-faint">Enter picks · Esc closes</span>
      </div>
    </div>
  );
}

/**
 * The chip on the form's fields line right after Status ("E1 · A chip on the
 * fields line, after Status"): *Natuur ▾*, or *Category ▾* in grey with none,
 * opening the picker. On a phone's page the same chip in its chips' look.
 */
export function CategoryChip({
  disabled,
  className,
  arrow = true,
  ...choice
}: CategoryChoice & { disabled: boolean; className?: ((set: boolean) => string) | undefined; arrow?: boolean }) {
  const [open, setOpen] = useState(false);
  const set = choice.category !== null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        disabled={disabled}
        title="Category"
        className={className ? className(set) : categoryChipClass(set)}
      >
        <span className="truncate">{choice.category ?? 'Category'}</span>
        {arrow && <span aria-hidden="true">▾</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className={CATEGORY_POPOVER}>
          <CategoryChoices
            {...choice}
            onCategory={(category) => {
              setOpen(false);
              if (!sameCategory(category, choice.category)) choice.onCategory(category);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The same picker opened from a row's or card's menu, beside the control the menu was opened from. */
export function CategoryPopover({
  anchor,
  onClose,
  ...choice
}: CategoryChoice & { anchor: RefObject<HTMLElement | null>; onClose: () => void }) {
  return (
    <Popover.Root open onOpenChange={(open) => !open && onClose()}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className={CATEGORY_POPOVER}
          // Back to the control the menu was opened from, there being no trigger of its own.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const now = document.activeElement;
            if (now === null || now === document.body) anchor.current?.focus();
          }}
          // Drawn in a portal but inside the row in React's tree: what is pressed or typed here is the picker's, never a
          // click, key or swipe on the row.
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <CategoryChoices
            {...choice}
            onCategory={(category) => {
              onClose();
              if (!sameCategory(category, choice.category)) choice.onCategory(category);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
