import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type KeyboardEvent, type ReactNode, useRef } from 'react';
import {
  descendantIdsOf,
  itemFromASource,
  itemLabel,
  mergedTitle,
  panelTakesItems,
  parentIdsOf,
  stillOpen,
  stitchedDescription,
  uuidv7,
  workspaceIsDecided,
  type FilingSuggestion,
  type Item,
} from '@cockpit/shared';
import { useLatestSnapshot, useSendCommand } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { shownSuggestions } from '../shownSuggestions';
import { useUndo } from '../undo';
import { addAsChildren } from './AddAsChildOf';
import { Segmented } from './Segmented';

type Kind = FilingSuggestion['kind'];

/** Named by what you end up with, not by the command that makes it. */
const VERB = { panel: 'Task on', parent: 'Sub-task of', merge: 'Extra info for' } as const;
const SURE_PILL = {
  sure: 'bg-cat-green-tint text-cat-green',
  likely: 'bg-cat-amber-tint text-cat-amber',
  maybe: 'bg-cat-grey-tint text-cat-grey',
} as const;
const SURE_LABEL = { sure: 'Sure', likely: 'Likely', maybe: 'Guess' } as const;
const SURE_WORD = { sure: 'sure', likely: 'fairly sure', maybe: 'guessing' } as const;
const MODES = [
  { value: 'panel', label: 'Task on a Panel', hint: 'It becomes a task of its own on the Panel you pick' },
  { value: 'parent', label: 'Sub-task of an Item', hint: 'It goes inside the Item you pick, as one of its steps' },
  { value: 'merge', label: 'Extra info for an Item', hint: 'It is not a task: its text is merged into the Item you pick' },
] as const;

/** How long after a note was captured or changed its list is still being worked out; later, nothing is coming. */
const WORKING_IT_OUT_FOR = 3 * 60_000;

const rowClass =
  'flex w-full items-baseline gap-2 rounded py-1.5 pr-2 text-left text-sm text-ink hover:bg-accent-tint hover:text-accent-deep focus-visible:bg-accent-tint focus-visible:text-accent-deep focus-visible:outline-none';

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-ink-faint">{children}</h3>;
}

function GroupHeading({ name }: { name: string }) {
  const square = (x: number, y: number) => <rect x={x} y={y} width="5.5" height="5.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />;
  return (
    <h3 className="mt-2 flex items-center gap-2 border-t border-shade/10 px-2 pb-1 pt-2 text-sm font-semibold text-ink first:mt-0 first:border-t-0">
      <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 shrink-0 text-ink-soft">
        {square(1.5, 1.5)}
        {square(9, 1.5)}
        {square(1.5, 9)}
        {square(9, 9)}
      </svg>
      <span className="min-w-0 flex-1 truncate">{name}</span>
    </h3>
  );
}

/**
 * *File…* on an Inbox row ("Inbox filing suggestions: putting a note inside an
 * Item or merging it is buried in the row menu", issue 2039): *Move to…*'s
 * window with Claude's ranked suggestions across three ways first (a task on a
 * Panel, a sub-task of an Item, extra info merged into one), and below them a
 * switch for which of the three you choose yourself, whose list and search
 * follow it. The suggestions are the list stored on the note, drawn from the
 * held copy; this window waits on nothing.
 */
export default function FilingWindow({
  workspaceId,
  item,
  onClose,
  onPanel,
  returnFocusTo,
}: {
  workspaceId: string;
  /** The Inbox row being filed, as the list holds it. */
  item: Item;
  onClose: () => void;
  /** Taken as a task on a Panel, under a category where one was named: the list's own move. */
  onPanel: (panelId: string, category: string | null) => void;
  /** Where the focus goes back to, the row's menu button when it was opened from there. */
  returnFocusTo?: HTMLElement | null | undefined;
}) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  const latest = useLatestSnapshot();
  const queryClient = useQueryClient();
  const offerToUndo = useUndo();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<Kind>('panel');
  const box = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());

  // The note as the held copy has it now, which is where its list lands.
  const note = data?.items.find((one) => one.id === item.id) ?? item;
  const rows = data?.children ?? [];
  // An Item waiting in every Inbox belongs to no Workspace to hold anything in, so it is no target.
  const open = (data?.items ?? []).filter((one) => stillOpen(one) && one.id !== item.id && workspaceIsDecided(one));
  // One inside the note is no place to put the note, which would put it inside itself; merging into it is no loop.
  const inside = descendantIdsOf(rows, item.id);
  const items = new Map(open.map((one) => [one.id, one]));
  const dashboards = data?.dashboards ?? [];
  const panels = (data?.panels ?? []).filter(panelTakesItems);
  const panelById = new Map(panels.map((p) => [p.id, p]));
  const dashboardName = new Map(dashboards.map((d) => [d.id, d.name]));
  const filings = (data?.filings ?? []).filter((f) => panelById.has(f.panelId));

  /**
   * An Item's place below its Workspace: Dashboard ▸ Panel for its first Panel, or the Inbox. One inside another has its
   * parent's place, since it is drawn there.
   */
  const placeOf = (id: string, depth = 0): string[] => {
    const filed = filings.find((one) => one.itemId === id);
    if (filed) {
      const panel = panelById.get(filed.panelId)!;
      return [dashboardName.get(panel.dashboardId) ?? '?', panel.name];
    }
    const parent = depth < 8 ? parentIdsOf(rows, id)[0] : undefined;
    return parent ? placeOf(parent, depth + 1) : ['Inbox'];
  };
  /** The Panel an Item is on, or null for the Inbox, for the list's groups. */
  const panelOf = (id: string, depth = 0): string | null => {
    const filed = filings.find((one) => one.itemId === id);
    if (filed) return filed.panelId;
    const parent = depth < 8 ? parentIdsOf(rows, id)[0] : undefined;
    return parent ? panelOf(parent, depth + 1) : null;
  };

  // A copy with no readable time has nothing to wait out.
  const workedOutUntil = Date.parse(note.updatedAt > note.createdAt ? note.updatedAt : note.createdAt) + WORKING_IT_OUT_FOR || 0;
  useEffect(() => {
    if (note.filingSuggestions != null || now >= workedOutUntil) return;
    const timer = window.setTimeout(() => setNow(Date.now()), workedOutUntil - now + 1);
    return () => window.clearTimeout(timer);
  }, [note.filingSuggestions, now, workedOutUntil]);

  /** Merging is refused for an Item that finishes from a source, on either side. */
  const noteIsFromASource = itemFromASource([note]) !== undefined;
  const canTake = (one: FilingSuggestion): boolean => {
    if (one.kind === 'panel') return panelById.has(one.panelId);
    const target = items.get(one.itemId);
    return target !== undefined && (one.kind === 'parent' ? !inside.has(one.itemId) : !noteIsFromASource && itemFromASource([target]) === undefined);
  };
  // A list not stored yet is being worked out only for a while after the note was captured or changed. Past that nothing is
  // running for it (it came before lists, the job had no key or failed, or a filing cleared it), so it reads as empty.
  const waiting = note.filingSuggestions == null && now < workedOutUntil;
  const suggestions = shownSuggestions(note.filingSuggestions, canTake);

  const q = query.trim().toLowerCase();
  const matches = (text: string) => !q || text.toLowerCase().includes(q);

  /** Files it the way it says, drawn at once with its Undo, as the menu entries it replaces did. */
  const take = (kind: Kind, id: string, category: string | null = null) => {
    onClose();
    if (kind === 'panel') return onPanel(id, category);
    const target = items.get(id);
    if (!target || !data) return;
    if (kind === 'parent') {
      addAsChildren(
        {
          workspaceId,
          send,
          latest,
          offerToUndo,
          data,
          where: { panelId: null, heldBy: null, dashboardId: null, selection: false },
        },
        [note],
        target,
      );
      return;
    }
    // Extra info: a Merge that keeps the existing Item's title and says which Item the note went into.
    const mergedId = uuidv7();
    const originalIds = [target.id, note.id];
    const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId });
    // An Item in no Workspace yet is drawn in every Inbox, so the others' reads are stale once it is merged.
    const everyInbox = <T,>(answer: Promise<T>): Promise<T> => {
      if (!workspaceIsDecided(note) || !workspaceIsDecided(target)) {
        void answer.then(() => queryClient.invalidateQueries({ queryKey: ['snapshot'] }), () => undefined);
      }
      return answer;
    };
    const answer = everyInbox(
      send({
        name: 'merge_items',
        payload: {
          ...envelope(),
          itemId: mergedId,
          originalIds,
          into: target.id,
          title: mergedTitle([target, note]),
          description: stitchedDescription([target, note], ''),
        },
      }),
    );
    offerToUndo({
      what: `Merged into “${itemLabel(target)}”`,
      unlessRefused: answer,
      undo: () => everyInbox(send({ name: 'unmerge_items', payload: { ...envelope(), itemId: mergedId, originalIds } })),
    });
  };
  const takeSuggestion = (one: FilingSuggestion) =>
    take(one.kind, one.kind === 'panel' ? one.panelId : one.itemId, one.kind === 'panel' ? one.category : null);

  /** ↓ and ↑ walk the rows, as in Move to…; Enter in the field takes the top suggestion, or the first match once something is typed. */
  const onKeyDown = (e: KeyboardEvent) => {
    const targets = [...(box.current?.querySelectorAll<HTMLElement>('[data-target]') ?? [])];
    const at = targets.indexOf(document.activeElement as HTMLElement);
    // The mode switch's own radios step with the arrows; only the search box and the rows are walked.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !(e.target instanceof HTMLInputElement && e.target.type === 'radio')) {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? at + 1 : at - 1;
      (next < 0 ? document.getElementById('filing-search') : targets[Math.min(next, targets.length - 1)])?.focus();
    } else if (e.key === 'Enter' && e.nativeEvent.isComposing === false && e.target instanceof HTMLInputElement && e.target.type === 'search') {
      e.preventDefault();
      // Nothing typed takes the first suggestion, and never a row of the list below, which is a choice not yet made.
      box.current?.querySelector<HTMLElement>(q ? '[data-choice]' : '[data-suggestion]')?.click();
    }
  };

  /** Panels by Dashboard, or open Items by the Panel they are on and then the Inbox. */
  const choosable = (one: Item) => (mode === 'merge' ? !noteIsFromASource && itemFromASource([one]) === undefined : !inside.has(one.id));
  const groups: { name: string; rows: { id: string; label: string }[] }[] =
    mode === 'panel'
      ? dashboards.map((d) => ({
          name: d.name,
          rows: panels.filter((p) => p.dashboardId === d.id && (matches(p.name) || matches(d.name))).map((p) => ({ id: p.id, label: p.name })),
        }))
      : [
          ...panels.map((p) => ({
            name: `${dashboardName.get(p.dashboardId) ?? '?'} ▸ ${p.name}`,
            rows: open
              .filter((one) => panelOf(one.id) === p.id && choosable(one) && matches(itemLabel(one)))
              .map((one) => ({ id: one.id, label: itemLabel(one) })),
          })),
          {
            name: 'Inbox',
            rows: open
              .filter((one) => panelOf(one.id) === null && choosable(one) && matches(itemLabel(one)))
              .map((one) => ({ id: one.id, label: itemLabel(one) })),
          },
        ];
  const shownGroups = groups.filter((g) => g.rows.length > 0);
  const cannotMerge = mode === 'merge' && noteIsFromASource;

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          onKeyDown={onKeyDown}
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          className="fixed left-1/2 top-1/2 z-floating flex max-h-[min(40rem,calc(100vh_-_2rem_-_2_*_max(var(--edge-top),var(--edge-bottom))))] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-shade/10 bg-surface p-5 shadow-lg"
        >
          <Dialog.Title className="text-base font-semibold [overflow-wrap:anywhere]">File “{itemLabel(item)}”</Dialog.Title>
          <Dialog.Description className="sr-only">Suggested places first; or choose a Panel, or an Item to put it inside or merge it into.</Dialog.Description>
          <div ref={box} className="flex min-h-0 flex-1 flex-col">
            <section>
              <Heading>Suggested</Heading>
              {waiting && <p className="px-2 py-1.5 text-sm text-ink-faint">Working it out…</p>}
              {!waiting && suggestions.length === 0 && <p className="px-2 py-1.5 text-sm text-ink-faint">Nothing to suggest</p>}
              {suggestions.map((s, i) => {
                const target = s.kind === 'panel' ? undefined : items.get(s.itemId);
                const name = s.kind === 'panel' ? panelById.get(s.panelId)!.name : itemLabel(target!);
                // Where the target lives, always from the Workspace down: a Panel's Dashboard, or an Item's Dashboard ▸ Panel (or the Inbox).
                const path =
                  s.kind === 'panel' ? [dashboardName.get(panelById.get(s.panelId)!.dashboardId) ?? '?'] : placeOf(s.itemId);
                const category = s.kind === 'panel' ? s.category : null;
                return (
                  <button
                    key={`${s.kind}-${s.kind === 'panel' ? s.panelId : s.itemId}`}
                    type="button"
                    data-target
                    data-suggestion
                    title={`${VERB[s.kind]} ${name}: ${s.reason} (Claude is ${SURE_WORD[s.sureness]})`}
                    onClick={() => takeSuggestion(s)}
                    className={`${rowClass} items-center py-2.5 pl-3 ${i === 0 ? 'bg-accent-tint' : ''}`}
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate">
                        <span className="text-ink-soft">{VERB[s.kind]} </span>
                        {name}
                        {category ? <span className="text-ink-soft"> · under {category}</span> : null}
                      </span>
                      <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-faint">
                        <span>in</span>
                        <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: data?.workspace.color }} />
                        <span className="truncate">{[data?.workspace.name ?? '', ...path].join(' ▸ ')}</span>
                      </span>
                    </span>
                    <span className={`w-16 shrink-0 rounded-full py-0.5 text-center text-xs font-semibold ${SURE_PILL[s.sureness]}`}>{SURE_LABEL[s.sureness]}</span>
                    <span className="w-9 shrink-0 text-right text-xs text-ink-faint">{i === 0 ? 'Enter' : ''}</span>
                  </button>
                );
              })}
            </section>

            <section className="mt-3 flex min-h-0 flex-1 flex-col border-t border-shade/10 pt-3">
              <Heading>Or choose yourself</Heading>
              <Segmented label="How to file it" name="filing-mode" options={MODES} value={mode} onChange={(m) => setMode(m)} className="max-w-full flex-wrap self-start" />
              <p className="px-1 pt-1.5 text-xs text-ink-soft">{MODES.find((m) => m.value === mode)!.hint}.</p>
              <input
                id="filing-search"
                type="search"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={mode === 'panel' ? 'Find a panel or dashboard…' : 'Find an item…'}
                aria-label={mode === 'panel' ? 'Find a panel or dashboard' : 'Find an item'}
                className="mt-3 w-full rounded-md border border-shade/15 bg-field px-3 py-2 text-sm placeholder:text-ink-faint focus:border-accent focus:outline-none"
              />
              <div className="-mx-1 mt-2 min-h-[8rem] flex-1 overflow-y-auto px-1 pb-1 [scrollbar-width:thin]">
                {cannotMerge && <p className="px-2 py-3 text-sm text-ink-faint">A note that finishes from a source cannot be merged.</p>}
                {!cannotMerge && shownGroups.length === 0 && (
                  <p className="px-2 py-3 text-sm text-ink-faint">{q ? `Nothing matches “${query}”` : 'Nothing here yet'}</p>
                )}
                {!cannotMerge &&
                  shownGroups.map((g) => (
                    <section key={g.name}>
                      <GroupHeading name={g.name} />
                      {g.rows.map((r) => (
                        <button key={r.id} type="button" data-target data-choice onClick={() => take(mode, r.id)} className={`${rowClass} pl-7`}>
                          <span className="min-w-0 flex-1 truncate">{r.label}</span>
                        </button>
                      ))}
                    </section>
                  ))}
              </div>
            </section>
          </div>
          <div className="flex justify-end pt-4">
            <Dialog.Close className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep">
              Cancel
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
