import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  SPLIT_ITEMS_AT_ONCE,
  TITLE_LENGTH,
  cutTo,
  additionsOf,
  itemLabel,
  partsOfProposal,
  splitBlocksOf,
  uuidv7,
  workspaceIsDecided,
  wordsOfBlocks,
  type Item,
  type SplitBlock,
  type SplitCard,
} from '@cockpit/shared';
import { attachmentUrl } from '../api/client';
import { momentDayMonthLabel } from '../dateFormat';
import { useSendCommand } from '../api/queries';
import { proposeASplit } from '../api/split';
import { useSnapshot } from '../api/useSnapshot';
import { useUndo } from '../undo';

/** What a part with no title of its own is called, from the words of the first block in it. */
const firstWords = (text: string) => {
  // A bullet or number a list line starts with is not part of what it is called.
  const words = cutTo(text.replace(/^\s*(?:[-+]|\d+[.)])\s+/, '').replace(/[#*_>`]/g, '').trim().split(/\s+/).slice(0, 6).join(' '), TITLE_LENGTH);
  return words.length > 0 ? words.replace(/[.,;:]$/, '') : 'New Item';
};

/** One part of the note: the Item it becomes. The first part is the original. */
interface Part {
  key: string;
  /** What the new Item is called: Claude's, or the person's. Absent, it is named from the words of its first block. */
  title?: string;
  ids: string[];
}

/** What is being dragged: a cut (the one above part `s`) or a paragraph. */
type Dragging = { cut: number } | { block: string } | null;

/**
 * *Split* ("Brainstorming: a note holding several ideas can't be taken apart", issue 1828; "Split: the window shows
 * every paragraph twice and is unusable on a long note", issue 2118): the note itself, cut into parts. Every block is
 * drawn once, in its own order, at once; Claude's cuts land when its answer does (`proposeASplit`), and a part that
 * is not a whole consecutive run of blocks discards the answer, so the note stays uncut. Each part becomes one Item,
 * its title in a field above it; the first part stays the original. Click a gap to cut, × to remove a cut, drag a cut
 * (or ↑/↓ on a focused one) to move it; drag a paragraph by ⠿ (or Alt+↑/↓) to another part.
 *
 * Pressing Split sends one change (`split_item`) naming the blocks of each part in the order shown, never their
 * words, and offers Undo (`unsplit_item`). The new Items go beside the original, or inside it where the tickbox says so.
 */
export default function SplitDialog({
  workspaceId,
  itemId,
  onClose,
  onSplit,
  returnFocusTo,
}: {
  workspaceId: string;
  itemId: string;
  onClose: () => void;
  /** Called once the change is on its way: the Item's form, which holds the words from before it, closes. */
  onSplit?: (() => void) | undefined;
  /** Where the focus goes back to once it closes: the row's menu button, when it was opened from one. */
  returnFocusTo?: HTMLElement | null | undefined;
}) {
  const { data } = useSnapshot(workspaceId);
  const item = data?.items.find((one) => one.id === itemId);
  // Drawn once, from what the Item held when the window opened: the store checks the words are still those.
  const [read, setRead] = useState<{ item: Item; blocks: SplitBlock[] } | null>(null);
  useEffect(() => {
    if (read || !item || !data) return;
    setRead({
      item,
      blocks: splitBlocksOf(
        item,
        additionsOf(data.additions, item.id),
        (data.attachments ?? []).filter((attachment) => attachment.itemId === item.id),
      ),
    });
  }, [read, item, data]);

  /** The parts, in order: the whole note as one part until Claude's cuts arrive or the person cuts. */
  const [parts, setParts] = useState<Part[] | null>(null);
  /** Whether Claude's answer is still awaited. */
  const [reading, setReading] = useState(true);
  /** Whether the cuts shown first are Claude's. */
  const [claudeCut, setClaudeCut] = useState(false);
  /** The person has cut or moved something, so a late answer from Claude is not drawn over it. */
  const touched = useRef(false);
  /** Whether the new Items are made inside the original, as its children, or beside it, where it is. */
  const [inside, setInside] = useState(false);
  /** Whether Claude tidies the description of every Item of the Split once it is made; on unless the person says otherwise. */
  const [tidy, setTidy] = useState(true);
  const [dragging, setDragging] = useState<Dragging>(null);
  /** What is in hand, set the moment the drag starts: the state above only redraws a moment later. */
  const held = useRef<Dragging>(null);
  /** Where what is dragged would land: before paragraph `b` of part `t`. */
  const [aim, setAimState] = useState<{ t: number; b: number } | null>(null);
  const aimNow = useRef<{ t: number; b: number } | null>(null);
  const setAim = (to: { t: number; b: number } | null) => {
    aimNow.current = to;
    setAimState(to);
  };
  const send = useSendCommand();
  const offerToUndo = useUndo();

  const blocks = useMemo(() => read?.blocks ?? [], [read]);
  const byId = useMemo(() => new Map(blocks.map((block) => [block.id, block])), [blocks]);
  const hasBlocks = read !== null;
  useEffect(() => {
    if (!hasBlocks) return;
    setParts([{ key: uuidv7(), ids: blocks.map((block) => block.id) }]);
  }, [hasBlocks, blocks]);

  useEffect(() => {
    if (!hasBlocks) return;
    const ask = new AbortController();
    let gone = false;
    const arrive = (proposed: SplitCard[] | null) => {
      if (gone) return;
      setReading(false);
      // Discarded, never repaired, and never drawn over what the person has done meanwhile.
      const cut = proposed && !touched.current ? partsOfProposal(blocks.map((block) => block.id), proposed) : null;
      if (!cut || cut.length < 2) return;
      setClaudeCut(true);
      setParts(
        cut.map((card, n) => ({
          key: uuidv7(),
          ...(n > 0 && card.title.trim() !== '' ? { title: card.title.trim() } : {}),
          ids: card.blockIds,
        })),
      );
    };
    // Nothing to propose from fewer than two blocks.
    if (blocks.length < 2) arrive(null);
    else proposeASplit(workspaceId, itemId, ask.signal).then((proposal) => arrive(proposal.cards), () => arrive(null));
    return () => {
      gone = true;
      ask.abort();
    };
  }, [hasBlocks, blocks, workspaceId, itemId]);

  if (!item || !read) return null;
  const label = itemLabel(read.item);
  const wordsOf = (part: Part) => firstWords(byId.get(part.ids[0]!)?.text ?? '');
  const titleOf = (part: Part) => part.title ?? wordsOf(part);
  const change = (edit: (was: Part[]) => Part[]) => {
    touched.current = true;
    setParts((was) => (was ? edit(was.map((part) => ({ ...part, ids: [...part.ids] }))) : was));
  };
  /** Drops every new part left empty; the original stays even when empty. */
  const dropEmpty = (all: Part[]) => all.filter((part, s) => s === 0 || part.ids.length > 0);
  const newItems = Math.max(0, (parts?.length ?? 1) - 1);
  const atTheMost = newItems >= SPLIT_ITEMS_AT_ONCE;

  const cutAt = (s: number, b: number) => {
    if (atTheMost) return;
    change((all) => {
      const part = all[s]!;
      all.splice(s + 1, 0, { key: uuidv7(), ids: part.ids.splice(b) });
      return all;
    });
  };
  const removeCut = (s: number) =>
    change((all) => {
      all[s - 1]!.ids.push(...all[s]!.ids);
      all.splice(s, 1);
      return all;
    });
  /** Moves the cut above part `s` to before paragraph `b` of part `t` (t is s-1 or s), never emptying either. */
  const moveCutTo = (s: number, t: number, b: number) =>
    change((all) => {
      const above = all[s - 1]!;
      const below = all[s]!;
      if (t === s - 1 && b > 0 && b < above.ids.length) below.ids.unshift(...above.ids.splice(b));
      if (t === s && b > 0 && b < below.ids.length) above.ids.push(...below.ids.splice(0, b));
      return all;
    });
  /** Moves a paragraph to before paragraph `b` of part `t` (b may be the part's length: its end). */
  const moveBlockTo = (id: string, t: number, b: number) =>
    change((all) => {
      const from = all.findIndex((part) => part.ids.includes(id));
      const at = all[from]!.ids.indexOf(id);
      if (from === t) return all;
      all[from]!.ids.splice(at, 1);
      all[t]!.ids.splice(b, 0, id);
      return dropEmpty(all);
    });
  /** Alt+arrow: to the end of the part above, or the start of the part below. */
  const stepBlock = (id: string, up: boolean) => {
    if (!parts) return;
    const s = parts.findIndex((part) => part.ids.includes(id));
    if (up && s > 0) moveBlockTo(id, s - 1, parts[s - 1]!.ids.length);
    if (!up && s < parts.length - 1) moveBlockTo(id, s + 1, 0);
    requestAnimationFrame(() => (document.querySelector(`[data-para="${id}"]`) as HTMLElement | null)?.focus());
  };
  /** Whether a gap (before paragraph `b` of part `t`) takes what is being dragged. */
  const takes = (t: number, b: number) => {
    const inHand = held.current;
    if (!inHand || !parts) return false;
    // A paragraph moves to another Item only: its own part's order stays the note's.
    if ('block' in inHand) return !parts[t]!.ids.includes(inHand.block);
    const s = inHand.cut;
    if (t === s - 1 || t === s) return b > 0 && b < parts[t]!.ids.length;
    return false;
  };
  const drop = (t: number, b: number) => {
    const inHand = held.current;
    if (!inHand) return;
    if ('block' in inHand) moveBlockTo(inHand.block, t, b);
    else moveCutTo(inHand.cut, t, b);
    held.current = null;
    setDragging(null);
    setAim(null);
  };
  /**
   * Anywhere over a part, its cut line and title included, as a list in any other app: it aims at the gap nearest
   * the pointer, before the first paragraph whose middle is below it. A cut aims at the nearest gap it may take.
   */
  const overPart = (t: number) => (event: React.DragEvent) => {
    if (!held.current || !parts) return;
    const middles = [...event.currentTarget.querySelectorAll('[data-para]')].map((one) => {
      const box = one.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    const want = middles.findIndex((middle) => event.clientY < middle);
    const near = want === -1 ? middles.length : want;
    const at = Array.from({ length: middles.length + 1 }, (_, b) => b)
      .filter((b) => takes(t, b))
      .sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0];
    if (at === undefined) {
      // Over a part that takes nothing (its own): a drop here lands nowhere.
      if (aimNow.current) setAim(null);
      return;
    }
    event.preventDefault();
    if (aimNow.current?.t !== t || aimNow.current.b !== at) setAim({ t, b: at });
  };

  const split = () => {
    if (!parts || newItems === 0) return;
    const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId });
    const children = parts.slice(1).map((part) => ({
      itemId: uuidv7(),
      title: cutTo(titleOf(part).trim() || wordsOf(part), TITLE_LENGTH),
      blockIds: part.ids,
    }));
    const keptWords = parts[0]!.ids.map((id) => byId.get(id)!).filter((block) => block.kind === 'paragraph');
    const was = read.item.description ?? '';
    const answer = send({ name: 'split_item', payload: { ...envelope(), itemId, was, children, originalBlockIds: parts[0]!.ids, placement: inside ? 'inside' : 'beside', tidy } });
    offerToUndo({
      what: `“${label}” split into ${children.length} ${children.length === 1 ? 'Item' : 'Items'}`,
      unlessRefused: answer,
      // **No way back once it belonged to no Workspace**: a Split settles it in this one, as going inside another Item does.
      ...(workspaceIsDecided(read.item)
        ? {
            undo: () =>
              send({
                name: 'unsplit_item',
                payload: {
                  ...envelope(),
                  itemId,
                  description: read.item.description ?? null,
                  kept: keptWords.length === 0 ? null : wordsOfBlocks(keptWords),
                  children: children.map((child) => ({
                    itemId: child.itemId,
                    additionIds: child.blockIds.filter((id) => id.startsWith('a-')).map((id) => id.slice(2)),
                    attachmentIds: child.blockIds.filter((id) => id.startsWith('f-')).map((id) => id.slice(2)),
                  })),
                },
              }),
          }
        : {}),
    });
    onClose();
    onSplit?.();
  };

  const intro = reading
    ? 'Claude is reading it…'
    : claudeCut && !touched.current
      ? `Claude suggests cutting it into ${parts?.length ?? 1} Items. Click between paragraphs to cut; drag a cut or a paragraph to move it.`
      : newItems > 0
        ? 'Click between paragraphs to cut; drag a cut or a paragraph to move it.'
        : 'Click between two paragraphs to cut it there.';

  /** A gap: between paragraphs it also cuts; at a part's top or end it only shows while a paragraph is dragged. */
  const gap = (t: number, b: number, between: boolean) => {
    const landing = takes(t, b);
    const aimed = landing && aim?.t === t && aim.b === b;
    if (!between && !dragging) return null;
    const full = between && atTheMost;
    return (
      <button
        type="button"
        onClick={() => between && cutAt(t, b)}
        onDragEnter={(event) => {
          if (!takes(t, b)) return;
          event.preventDefault();
          setAim({ t, b });
        }}
        onDragOver={(event) => {
          if (!takes(t, b)) return;
          event.preventDefault();
          if (!aimed) setAim({ t, b });
        }}
        onDrop={(event) => {
          event.preventDefault();
          drop(t, b);
        }}
        // Not `disabled`: a disabled button takes no drag events, and a gap is also where a paragraph is dropped.
        aria-disabled={full || undefined}
        title={between ? (full ? `Split makes at most ${SPLIT_ITEMS_AT_ONCE} Items` : 'Cut here') : undefined}
        className={`group relative flex h-3 w-full items-center gap-2 text-[11px] ${full ? 'cursor-not-allowed text-ink-faint' : 'text-accent-deep'}`}
      >
        {aimed ? (
          <span className="h-0.5 flex-1 rounded bg-accent" />
        ) : (
          <>
            <span className={`h-px flex-1 border-t border-dashed ${dragging || full ? 'border-transparent' : 'border-transparent group-hover:border-accent'}`} />
            <span className={dragging ? 'opacity-0' : 'opacity-0 group-hover:opacity-100'}>
              {full ? `Split makes at most ${SPLIT_ITEMS_AT_ONCE} Items` : '✂ cut here'}
            </span>
            <span className={`h-px flex-1 border-t border-dashed ${dragging || full ? 'border-transparent' : 'border-transparent group-hover:border-accent'}`} />
          </>
        )}
      </button>
    );
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          data-sheet=""
          aria-describedby={undefined}
          // The window itself, not the first paragraph: a focus ring on one paragraph of the note reads as it being chosen, and
          // Claude's cuts, when they land, draw the parts again and would drop the focus to the window with its ring anyway.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          className="fixed z-floating left-1/2 top-1/2 flex h-[min(46rem,calc(100vh-4rem))] w-[min(52rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg outline-none border border-shade/10 bg-surface p-5 shadow-lg"
        >
          <Dialog.Title className="text-base font-semibold">Split “{label}”</Dialog.Title>
          <p className="-mt-2 text-sm text-ink-soft" role="status">
            {intro}
          </p>

          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-shade/10 bg-field">
            {blocks.length === 0 && <p className="m-3 text-sm text-ink-faint">Nothing written in it to split.</p>}
            {parts?.map((part, s) => (
              <div
                key={part.key}
                data-part={s}
                onDragEnter={overPart(s)}
                onDragOver={overPart(s)}
                onDrop={(event) => {
                  event.preventDefault();
                  if (aimNow.current) drop(aimNow.current.t, aimNow.current.b);
                }}
              >
                {s > 0 && (
                  // The cut: drag it to another gap, arrow keys move it, × removes it.
                  <div
                    draggable
                    tabIndex={0}
                    data-cut={part.key}
                    aria-label="Cut. Drag or use the arrow keys to move it."
                    onDragStart={(event) => {
                      event.dataTransfer.setData('text/plain', 'cut');
                      event.dataTransfer.effectAllowed = 'move';
                      // After the drag has begun: Chrome drops a drag whose page changes as it starts.
                      held.current = { cut: s };
                      setTimeout(() => held.current && setDragging(held.current), 0);
                    }}
                    onDragEnd={() => {
                      held.current = null;
                      setDragging(null);
                      setAim(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        moveCutTo(s, s - 1, parts[s - 1]!.ids.length - 1);
                      }
                      if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        moveCutTo(s, s, 1);
                      }
                      if (event.key === 'Delete' || event.key === 'Backspace') removeCut(s);
                    }}
                    className={`group flex cursor-grab items-center gap-2 px-3 py-1 text-xs text-accent-deep outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing ${
                      dragging && 'cut' in dragging && dragging.cut === s ? 'opacity-40' : ''
                    }`}
                  >
                    <span aria-hidden="true" className="select-none">✂</span>
                    <span className="h-0.5 flex-1 bg-accent/70" />
                    <span aria-hidden="true" className="select-none text-ink-faint opacity-0 group-hover:opacity-100">
                      drag to move
                    </span>
                    <button
                      type="button"
                      onClick={() => removeCut(s)}
                      className="rounded px-1.5 py-0.5 text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
                    >
                      × Remove cut
                    </button>
                  </div>
                )}
                <div className="px-3 pb-2 pt-1.5">
                  {s === 0 ? (
                    <p className="truncate px-1 py-1 text-sm font-semibold text-ink-strong" title={label}>
                      {label} <span className="font-normal text-ink-faint">· the original{inside ? ', their parent' : ''}</span>
                    </p>
                  ) : (
                    <label className="flex items-center gap-2 rounded-md border border-shade/20 bg-surface px-2 py-1 hover:border-shade/40 focus-within:border-accent">
                      <span className="shrink-0 text-xs text-ink-faint">New Item title</span>
                      <input
                        value={titleOf(part)}
                        maxLength={200}
                        aria-label={`Title of new Item ${s}`}
                        onChange={(event) => change((all) => all.map((one) => (one.key === part.key ? { ...one, title: event.target.value } : one)))}
                        className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-ink-strong outline-none"
                      />
                      <span aria-hidden="true" className="shrink-0 text-ink-faint">✎</span>
                    </label>
                  )}
                  <div className="px-1">
                    {gap(s, 0, false)}
                    {part.ids.length === 0 && <p className="py-2 text-xs text-ink-faint">Nothing stays in the original.</p>}
                    {part.ids.map((id, b) => (
                      <div key={id}>
                        {b > 0 && gap(s, b, true)}
                        <div
                          draggable
                          tabIndex={0}
                          data-para={id}
                          aria-label="Paragraph. Drag, or Alt and the arrow keys, to move it."
                          onDragStart={(event) => {
                            event.dataTransfer.setData('text/plain', id);
                            event.dataTransfer.effectAllowed = 'move';
                            held.current = { block: id };
                            setTimeout(() => held.current && setDragging(held.current), 0);
                          }}
                          onDragEnd={() => {
                            held.current = null;
                            setDragging(null);
                            setAim(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                              event.preventDefault();
                              stepBlock(id, event.key === 'ArrowUp');
                            }
                          }}
                          className={`group/para relative -ml-5 flex gap-1 rounded pl-5 outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                            dragging && 'block' in dragging && dragging.block === id ? 'opacity-40' : ''
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            title="Drag to move this paragraph"
                            className="absolute left-0 top-1 cursor-grab select-none text-ink-faint opacity-0 group-hover/para:opacity-100"
                          >
                            ⠿
                          </span>
                          <SplitText block={byId.get(id)!} />
                        </div>
                      </div>
                    ))}
                    {gap(s, part.ids.length, false)}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-shade/10 pt-3">
            <div className="flex flex-col gap-1">
              <label className="flex items-center gap-2 text-sm text-ink-soft">
                <input type="checkbox" checked={inside} onChange={(event) => setInside(event.target.checked)} className="accent-[var(--color-accent)]" />
                Make the new Items children of “{label}”
              </label>
              <label className="flex items-center gap-2 text-sm text-ink-soft">
                <input type="checkbox" checked={tidy} onChange={(event) => setTidy(event.target.checked)} className="accent-[var(--color-accent)]" />
                Let Claude tidy each Item’s text
              </label>
            </div>
            <div data-sheet-actions="" className="flex shrink-0 gap-2">
              <Dialog.Close className="rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep">
                Cancel
              </Dialog.Close>
              <button
                type="button"
                onClick={split}
                disabled={!parts || newItems === 0}
                className="milled rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
              >
                {newItems === 0 ? 'Split' : `Split off ${newItems} ${newItems === 1 ? 'Item' : 'Items'}`}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** One block of the note. */
function SplitText({ block }: { block: SplitBlock }) {
  return (
    <div className="min-w-0 flex-1 py-1 text-sm text-ink">
      {block.kind === 'attachment' ? (
        <span className="flex min-w-0 items-center gap-2">
          {block.contentType.startsWith('image/') ? (
            <img src={attachmentUrl(block.id.slice('f-'.length))} alt="" draggable={false} className="size-10 rounded object-cover" />
          ) : (
            <span className="flex size-10 items-center justify-center rounded bg-cat-grey-tint text-[10px] font-semibold text-cat-grey uppercase">
              {block.text.split('.').at(-1)?.slice(0, 4)}
            </span>
          )}
          <span className="truncate">{block.text}</span>
        </span>
      ) : (
        <>
          {block.kind === 'addition' && (
            <span className="mr-1 text-xs font-medium text-ink-faint">Added {momentDayMonthLabel(block.createdAt, new Date())} ·</span>
          )}
          <span className="whitespace-pre-wrap">{block.text}</span>
        </>
      )}
    </div>
  );
}
