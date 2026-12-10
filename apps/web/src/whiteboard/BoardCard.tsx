import { useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { asNextAction, doneOfHeld, holdsItems, itemLabel, itemStatus, thumbnailAddress, type Item } from '@cockpit/shared';
import { DEADLINE_PILLS, deadlineOf } from '../dueDate';
import { capturingApp, sourceOnARow, type SourceNames } from '../itemSource';
import { PRIORITY_FLAG_COLOURS, PRIORITY_LABELS } from '../priority';
import { swatchInk } from '../panelColour';
import { CARD_H, CARD_W, GRID, THUMB, THUMB_GAP } from './layout';

/** The space above an unfolded card's list of children, in points (`mt-1.5`). */
const LIST_GAP = 6;

const STATUS_WORDS = { to_do: null, in_progress: 'In progress', waiting: 'Waiting', done: 'Done' } as const;

/**
 * A card on a whiteboard ("Brainstorming: give every Dashboard a whiteboard of
 * its own", issue 1829): the Item's row in a card's width - its flag, title,
 * status, *Next:*, due pill and source line, from the row's own fields and
 * helpers so the two never say different things - with ⋮ on hover for the
 * Item's one menu. A finished Item keeps its card, drawn done.
 *
 * **A parent's card unfolds to its children** in a grid inside it, in their own
 * order; they are not placed, and each is drawn as a card of its own.
 *
 * **A card whose Item has a thumbnail draws it at its left** ("Whiteboard: cards
 * stay text only even when an Item has a thumbnail", issue 1864): a square of
 * `THUMB` px cropped to fill, read from the small copy and never the original,
 * and only where that attachment is among the Item's own, since a Merge can
 * leave the id naming a file now on another Item. The card is that much wider
 * and no taller; the picture is part of the card, so it handles no pointer
 * event of its own; a copy that does not load is left out.
 *
 * **Every folded card is `CARD_H` tall** ("Whiteboard cards: every card is one height", issue 2301), whatever it holds, so cards
 * snapped to the grid line up. An unfolded parent adds its children's list rounded up to whole grid steps. **Every card is its
 * board's width**, Standard or Wide ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302).
 */
export function BoardCard({
  item,
  sourceNames,
  now,
  children = [],
  unfolded = false,
  onUnfold,
  onMenu,
  onOpenChild,
  nested = false,
  renaming = null,
  titleProps,
  attachmentIdsOf,
  statusName = null,
  picked = false,
  childDots,
  width = CARD_W,
}: {
  /** How wide the card is drawn, its board's card size (`cardWidthFor`, issue 2302); a thumbnail adds its own. */
  width?: number;
  /** The dots drawn on each Item inside the unfolded card ("Whiteboard lines: ends don't snap to dots…", issue 2065). */
  childDots?: (childId: string) => ReactNode;
  /** The Item is picked on its Dashboard: the card is filled as a picked row is. */
  picked?: boolean;
  /** What its status is called, which the card says in place of *In progress* or *Done*: the stage or the ending it is at (`itemStatusLabel`, issue 2135). */
  statusName?: string | null;
  item: Item;
  sourceNames: SourceNames | undefined;
  /** The clock the due pill is read against. */
  now: number;
  /** A parent's children, in their own order: what it unfolds to. */
  children?: readonly Item[];
  unfolded?: boolean;
  onUnfold?: () => void;
  /** ⋮ pressed: the Item's menu, at the press. */
  onMenu?: (at: { x: number; y: number }) => void;
  /** A child card double-clicked: that child opened. */
  onOpenChild?: (itemId: string) => void;
  /** Drawn inside a parent's card, which has no ⋮ or unfolding of its own. */
  nested?: boolean;
  /** The field the title is typed in while it is renamed in place, drawn in the title's place (issue 1830). */
  renaming?: ReactNode;
  /** What the board listens for on the title: a click on a selected card's title renames it. */
  titleProps?: HTMLAttributes<HTMLSpanElement> | undefined;
  /** The ids of the files an Item owns, which a thumbnail must be among; none given draws no pictures. */
  attachmentIdsOf?: (itemId: string) => readonly string[];
}) {
  const status = itemStatus(item);
  const done = status === 'done';
  const label = itemLabel(item);
  const nextAction = asNextAction(item.nextAction);
  const deadline = done ? null : deadlineOf(item.dueDate, now);
  const holds = holdsItems(item);
  const statusWord = status === 'to_do' ? null : (statusName ?? STATUS_WORDS[status]);
  const thumbnailId = item.thumbnailAttachmentId ?? null;
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const [listHeight, setListHeight] = useState(0);
  const open = holds && unfolded && !nested;
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    const read = () => setListHeight(el.offsetHeight);
    read();
    if (typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);
  // The list and its top margin, rounded up to whole grid steps so the card stays on the grid.
  const grown = open && listHeight > 0 ? Math.ceil((listHeight + LIST_GAP) / GRID) * GRID : 0;
  const picture = thumbnailId !== null && thumbnailId !== unreadable && (attachmentIdsOf?.(item.id) ?? []).includes(thumbnailId) ? thumbnailId : null;
  return (
    <div
      data-card={label}
      data-done={done ? '' : undefined}
      data-picked={picked ? '' : undefined}
      data-item-colour={item.colour ?? undefined}
      className={`group/card flex flex-col overflow-hidden rounded-md border border-shade/10 ${picked ? 'card-picked' : 'bg-field'} px-2.5 py-1.5 text-left shadow-panel ${done ? 'opacity-60' : ''}`}
      style={{
        width: nested ? undefined : width + (picture ? THUMB + THUMB_GAP : 0),
        ...(nested ? {} : { height: CARD_H + grown }),
        // The Item's colour, a stripe down the card's left edge ("Item colour", issue 2152): painted in the card's own
        // background, where a row's is an element of its own, because a card that is positioned is drawn over the dots
        // a line is dragged from, which come before it in its node.
        ...(item.colour && {
          backgroundImage: `linear-gradient(${swatchInk(item.colour)}, ${swatchInk(item.colour)})`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: '3px calc(100% - 8px)',
          backgroundPosition: '2px 4px',
        }),
      }}
    >
      <div className="flex min-w-0 items-start" style={{ gap: THUMB_GAP }}>
        {picture && (
          <img
            data-thumbnail=""
            src={thumbnailAddress(picture)}
            alt=""
            draggable={false}
            onError={() => setUnreadable(picture)}
            className="shrink-0 self-start rounded object-cover"
            style={{ width: THUMB, height: THUMB }}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-start gap-1.5">
            <Flag priority={item.priority} />
            {holds && !nested && (
              <button
                type="button"
                aria-label={unfolded ? `Fold ${label}` : `Unfold ${label}`}
                aria-expanded={unfolded}
                onClick={(event) => {
                  event.stopPropagation();
                  onUnfold?.();
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                className="nodrag flex size-4 shrink-0 items-center justify-center rounded text-xs text-ink-soft hover:bg-accent-tint"
              >
                {unfolded ? '▾' : '▸'}
              </button>
            )}
            {renaming ?? (
              <span {...titleProps} className={`line-clamp-2 min-w-0 flex-1 text-[13px] leading-tight font-medium ${done ? 'text-ink-faint line-through' : 'text-ink-strong'}`}>
                {label}
              </span>
            )}
            {onMenu && !nested && (
              <button
                type="button"
                aria-label={`Actions for ${label}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onMenu({ x: event.clientX, y: event.clientY });
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                className="nodrag -mr-1 flex size-5 shrink-0 items-center justify-center rounded text-ink-soft opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 hover:bg-accent-tint"
              >
                ⋮
              </button>
            )}
          </div>
          {nextAction && (
            <span className="truncate text-xs text-ink">
              <span className="font-semibold text-accent-deep">Next:</span> {nextAction}
            </span>
          )}
          {/* One line on a card, whose height has room for one: a long stage and the source are cut with an ellipsis (issue 2301). */}
          <span data-card-status="" className={`flex min-w-0 items-center gap-1 text-[11px] text-ink-faint ${nested ? 'flex-wrap' : 'flex-nowrap'}`}>
            {statusWord && <span className="min-w-0 truncate rounded-full bg-accent-tint px-1.5 text-accent-deep">{statusWord}</span>}
            {deadline && <span className={`shrink-0 rounded-full px-1.5 font-medium whitespace-nowrap ${DEADLINE_PILLS[deadline.level]}`}>{deadline.label}</span>}
            {holds && <span className="shrink-0 whitespace-nowrap">{doneOfHeld(item)}</span>}
            <span className="min-w-0 truncate">
              {sourceOnARow(item, sourceNames ?? {})}
              {item.sender && !capturingApp(item) ? ` · ${item.sender}` : ''}
            </span>
          </span>
        </div>
      </div>
      {open && (
        <ul ref={list} aria-label={`Inside ${label}`} className="mt-1.5 grid grid-cols-2 gap-1.5">
          {children.map((child) => (
            <li
              key={child.id}
              data-nested-item={child.id}
              className="relative"
              onDoubleClick={(event) => {
                if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
                event.stopPropagation();
                onOpenChild?.(child.id);
              }}
            >
              {childDots?.(child.id)}
              <BoardCard item={child} sourceNames={sourceNames} now={now} nested {...(attachmentIdsOf ? { attachmentIdsOf } : {})} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The priority flag the row leads with: named where there is a level, a faint decoration where there is none. */
function Flag({ priority }: { priority: Item['priority'] }) {
  if (!priority) {
    return (
      <span aria-hidden="true" className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-shade/5 text-[9px] leading-none text-shade/15">
        ⚑
      </span>
    );
  }
  const name = `${PRIORITY_LABELS[priority]} priority`;
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full text-[9px] leading-none text-white ${PRIORITY_FLAG_COLOURS[priority]}`}
    >
      ⚑
    </span>
  );
}
