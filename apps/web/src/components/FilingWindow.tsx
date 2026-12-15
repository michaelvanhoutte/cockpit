import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type KeyboardEvent, type ReactNode, useRef } from 'react';
import {
  descendantIdsOf,
  itemFromASource,
  itemLabel,
  panelTakesFilings,
  filingsThatFile,
  isPhoneWidth,
  parentIdsOf,
  stillOpen,
  workspaceIsDecided,
  type FiledHow,
  type FilingSuggestion,
  type Item,
} from '@cockpit/shared';
import { useLatestSnapshot, useSendCommand } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { DESCRIPTION, TAB, VERB, explanation, type Purpose, type Way } from '../filingWords';
import { canTakeSuggestion, shownSuggestions, suggestionTargets, SURE_LABEL, SURE_PILL, SURE_WORD } from '../shownSuggestions';
import { mergeInto, putInside } from '../topFiling';
import { useUndo } from '../undo';

type Kind = FilingSuggestion['kind'];

/** How long after a note was captured or changed its list is still being worked out; later, nothing is coming. */
const WORKING_IT_OUT_FOR = 3 * 60_000;

/** The ids of the two places a move offers that no Panel is: the Inbox, and the place a child's parent is drawn in. */
const INBOX = '__inbox';
const OUT = '__out';

const rowClass =
  'flex w-full items-baseline gap-2 rounded py-1.5 pr-2 text-left text-sm text-ink hover:bg-accent-tint hover:text-accent-deep focus-visible:bg-accent-tint focus-visible:text-accent-deep focus-visible:outline-none';

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-ink-faint">{children}</h3>;
}

/** A list's group heading as a Panel's and a category's are: the place in small uppercase accent, what leads to it in grey. */
function GroupHeading({ name }: { name: string }) {
  const parts = name.split(' ▸ ');
  const last = parts.pop()!;
  return (
    <h3 className="mt-3 flex items-baseline gap-1.5 border-b border-accent-deep/40 px-2 pb-1 pt-1 text-[11px] first:mt-0">
      {parts.length > 0 && <span className="shrink-0 text-ink-soft">{parts.join(' ▸ ')} ▸{' '}</span>}
      <span className="min-w-0 truncate font-semibold uppercase tracking-[0.07em] text-accent-deep">{last}</span>
    </h3>
  );
}

/**
 * Where an Item goes, asked in one window ("Panels: a new Item can't be added straight inside another Item or under a
 * category heading, the row menu is too long to scan, and filing has three sets of names", issue 2083): *File…* on an
 * Inbox row, *Move to…* on a Panel row or a selection, and *Also show on…*. Three ways, as tabs: on a Panel, a child of
 * an Item, or merged into one. Only *File…* has Claude's ranked suggestions first, drawn from the held copy; this window
 * waits on nothing.
 */
export default function FilingWindow({
  workspaceId,
  item,
  onClose,
  onPanel,
  returnFocusTo,
  asMove,
  several,
  asAlso,
  afterPlacing,
}: {
  workspaceId: string;
  /** The row being filed, moved or shown, as the list holds it; the first of `several` where there are several. */
  item: Item;
  onClose: () => void;
  /** Taken as a place on a Panel, under a category where one was named: the list's own move, or its add for *Also show on…*. */
  onPanel: (panelId: string, category: string | null, how: FiledHow) => void;
  /** Where the focus goes back to, the row's menu button when it was opened from there. */
  returnFocusTo?: HTMLElement | null | undefined;
  /** Opened as *Move to…*: no suggestions, the Panel the row is on left out, and on a child its parent's place first. */
  asMove?:
    | {
        /** The Panel the row is on, which is no place to move it to. */
        from: string | null;
        /** The whiteboards the Item has a card on, which a move there would change nothing on: not offered. */
        cardsOn?: readonly string[];
        /** Whether the Inbox is offered: not where it would be the place the child already is. */
        inbox: boolean;
        onInbox: () => void;
        onInside: (target: Item) => void;
        outOf?: { parent: string; place: string; onTakeOut: () => void } | undefined;
      }
    | undefined;
  /** A selection's *Move to…* or *Also show on…*, for every picked Item at once, in the order they are to go. */
  several?: readonly Item[] | undefined;
  /** Opened as *Also show on…*: the Item stays where it is, with On a Panel and Child of an Item only. */
  asAlso?: { alreadyOn: readonly string[]; cannotTake: readonly string[]; onChildOf: (target: Item) => void } | undefined;
  /** Called once an Item is placed inside or merged into another, for a selection to end: a Panel's own move ends it itself. */
  afterPlacing?: (() => void) | undefined;
}) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  const latest = useLatestSnapshot();
  const queryClient = useQueryClient();
  const offerToUndo = useUndo();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<Kind>('panel');
  // Whether Claude rewrites the description of the Item merged into ("Merge: an Item merged into another…", issue 2090): off each time the window opens.
  const [rewrite, setRewrite] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());

  const purpose: Purpose = asAlso ? 'also' : asMove ? 'move' : 'file';
  const ways: readonly Way[] = asAlso ? ['panel', 'parent'] : ['panel', 'parent', 'merge'];
  const many = several !== undefined && several.length > 1;

  // The note as the held copy has it now, which is where its list lands.
  const note = data?.items.find((one) => one.id === item.id) ?? item;
  const movers = (several ?? [item]).map((one) => data?.items.find((held) => held.id === one.id) ?? one);
  const rows = data?.children ?? [];
  // An Item waiting in every Inbox belongs to no Workspace to hold anything in, so it is no target.
  const moving = new Set(movers.map((one) => one.id));
  const open = (data?.items ?? []).filter((one) => stillOpen(one) && !moving.has(one.id) && workspaceIsDecided(one));
  // One inside what is placed is no place to put it, which would put it inside itself; merging into it is no loop.
  const inside = new Set([...moving].flatMap((id) => [...descendantIdsOf(rows, id)]));
  const items = new Map(open.map((one) => [one.id, one]));
  const dashboards = data?.dashboards ?? [];
  // A whiteboard is offered with the Panels of items: a card files an Item there (issue 2283).
  const panels = (data?.panels ?? []).filter(panelTakesFilings);
  const panelById = new Map(panels.map((p) => [p.id, p]));
  const dashboardName = new Map(dashboards.map((d) => [d.id, d.name]));
  const filings = filingsThatFile(data?.filings ?? [], data?.panels ?? [], data?.whiteboards?.cards).filter((f) => panelById.has(f.panelId));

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
  const noteIsFromASource = itemFromASource(movers) !== undefined;
  const targets = suggestionTargets(note, data);
  const canTake = (one: FilingSuggestion): boolean => canTakeSuggestion(one, targets);
  // A list not stored yet is being worked out only for a while after the note was captured or changed. Past that nothing is
  // running for it (it came before lists, the job had no key or failed, or a filing cleared it), so it reads as empty.
  const waiting = note.filingSuggestions == null && now < workedOutUntil;
  const suggestions = shownSuggestions(note.filingSuggestions, canTake);

  const q = query.trim().toLowerCase();
  const matches = (text: string) => !q || text.toLowerCase().includes(q);

  /**
   * Files it the way it says, drawn at once with its Undo, as the menu entries it replaces did. A merge asks Claude to
   * rewrite only while the tickbox is shown ticked, which is on the merge's own tab.
   */
  const take = (kind: Kind, id: string, category: string | null = null, how: FiledHow = 'chosen') => {
    onClose();
    if (kind === 'panel' && id === INBOX && asMove) return asMove.onInbox();
    if (kind === 'panel' && id === OUT && asMove?.outOf) return asMove.outOf.onTakeOut();
    if (kind === 'panel') return onPanel(id, category, how);
    const target = items.get(id);
    if (!target || !data) return;
    afterPlacing?.();
    if (kind === 'parent' && asAlso) return asAlso.onChildOf(target);
    if (kind === 'parent' && asMove) return asMove.onInside(target);
    const filing = {
      workspaceId,
      send,
      latest,
      offerToUndo,
      data,
      readEveryInboxAgain: () => void queryClient.invalidateQueries({ queryKey: ['snapshot'] }),
      // How the rewrite the tickbox asked for ended, so a merge whose rewrite did not run says so. Fetched as the stream fetches it.
      rewriteEnded: (itemId: string, attemptId: string) => import('../api/rewriteReads').then((reads) => reads.whenARewriteEnds(queryClient, itemId, attemptId)),
    };
    if (kind === 'parent') putInside(filing, target, movers, how);
    // A merge into the existing Item, which stays itself, naming which Item the note went into.
    else mergeInto(filing, target, movers, { rewrite: rewrite && mode === 'merge', how });
  };
  const takeSuggestion = (one: FilingSuggestion) =>
    take(one.kind, one.kind === 'panel' ? one.panelId : one.itemId, one.kind === 'panel' ? one.category : null, 'suggestion');

  /** ↓ and ↑ walk the rows, as in Move to…; Enter in the field takes the top suggestion, or the first match once something is typed. */
  const onKeyDown = (e: KeyboardEvent) => {
    const rowsToWalk = [...(box.current?.querySelectorAll<HTMLElement>('[data-target]') ?? [])];
    const at = rowsToWalk.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? at + 1 : at - 1;
      (next < 0 ? document.getElementById('filing-search') : rowsToWalk[Math.min(next, rowsToWalk.length - 1)])?.focus();
    } else if (e.key === 'Enter' && e.nativeEvent.isComposing === false && e.target instanceof HTMLInputElement && e.target.type === 'search') {
      e.preventDefault();
      // Nothing typed takes the first suggestion, and never a row of the list below, which is a choice not yet made.
      box.current?.querySelector<HTMLElement>(q ? '[data-choice]' : '[data-suggestion]')?.click();
    }
  };

  /** The tabs step with the arrows, Home and End, and the one arrived at opens. */
  const onTabKey = (e: KeyboardEvent) => {
    const at = ways.indexOf(mode);
    const next =
      e.key === 'ArrowRight'
        ? ways[(at + 1) % ways.length]
        : e.key === 'ArrowLeft'
          ? ways[(at - 1 + ways.length) % ways.length]
          : e.key === 'Home'
            ? ways[0]
            : e.key === 'End'
              ? ways[ways.length - 1]
              : undefined;
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    setMode(next);
    document.getElementById(`filing-tab-${next}`)?.focus();
  };

  /** Panels by Dashboard, or open Items by the Panel they are on and then the Inbox. */
  const choosable = (one: Item) => (mode === 'merge' ? !noteIsFromASource && itemFromASource([one]) === undefined : !inside.has(one.id));
  const groups: { name: string; rows: { id: string; label: string }[] }[] =
    mode === 'panel'
      ? [
          ...(asMove?.outOf && matches(asMove.outOf.place)
            ? [{ name: `Out of ${asMove.outOf.parent}`, rows: [{ id: OUT, label: asMove.outOf.place }] }]
            : []),
          ...dashboards.map((d) => ({
            name: d.name,
            rows: panels
              .filter(
                (p) =>
                  p.dashboardId === d.id &&
                  p.id !== asMove?.from &&
                  !asMove?.cardsOn?.includes(p.id) &&
                  !asAlso?.alreadyOn.includes(p.id) &&
                  !asAlso?.cannotTake.includes(p.id) &&
                  (matches(p.name) || matches(d.name)),
              )
              .map((p) => ({ id: p.id, label: p.name })),
          })),
          ...(asMove?.inbox && matches('Inbox') ? [{ name: 'Inbox', rows: [{ id: INBOX, label: 'Inbox' }] }] : []),
        ]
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

  const title = many
    ? asAlso
      ? `Also show ${several!.length} Items on…`
      : `Move ${several!.length} Items`
    : asAlso
      ? `Also show “${itemLabel(item)}” on…`
      : `${asMove ? 'Move' : 'File'} “${itemLabel(item)}”`;

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          data-sheet=""
          onKeyDown={onKeyDown}
          // A phone keeps focus on the window itself: neither the keyboard nor a first button takes it.
          onOpenAutoFocus={(event) => {
            if (typeof window === 'undefined' || !isPhoneWidth(window.innerWidth)) return;
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          // One size, whichever tab is open and however long its list: the list scrolls inside.
          className="fixed left-1/2 top-1/2 z-floating flex h-[min(40rem,calc(100vh_-_2rem_-_2_*_max(var(--edge-top),var(--edge-bottom))))] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-shade/10 bg-surface p-5 shadow-lg"
        >
          <Dialog.Title className="text-base font-semibold [overflow-wrap:anywhere]">{title}</Dialog.Title>
          <Dialog.Description className="sr-only">{DESCRIPTION[purpose]}</Dialog.Description>
          {/* The list under Or choose yourself shrinks to the room left, down to a floor; below it, on a very short screen, this scrolls instead, so nothing is drawn outside its box ("File… window: with three suggestions the Panel list spills over the window's bottom edge and Cancel", issue 2186). */}
          <div ref={box} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {purpose === 'file' && (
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
                      className={`${rowClass} items-center pl-3 ${i === 0 ? 'bg-accent-tint' : ''}`}
                    >
                      {/* One line: the way and name, then the place fainter. The place is cut short first (it shrinks far faster), then the name. */}
                      <span className="flex min-w-0 flex-1 items-baseline gap-2">
                        <span className="min-w-0 truncate">
                          <span className="text-ink-soft">{VERB[s.kind]} </span>
                          {name}
                          {category ? <span className="text-ink-soft"> · under {category}</span> : null}
                        </span>
                        <span style={{ flexShrink: 1000 }} className="flex min-w-0 items-center gap-1.5 text-xs text-ink-faint">
                          <span className="shrink-0">in</span>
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
            )}

            <section className={purpose === 'file' ? 'mt-3 flex min-h-[20rem] flex-1 flex-col border-t border-shade/10 pt-3' : 'flex min-h-[20rem] flex-1 flex-col pt-1'}>
              {purpose === 'file' && <Heading>Or choose yourself</Heading>}
              {/* Folder tabs: the open one filled, with an accent bar along its top, joined to the panel below; the others sit back in grey. */}
              <div role="tablist" aria-label="Where it goes" onKeyDown={onTabKey} className="relative z-[1] mt-3 flex gap-1 overflow-x-auto overflow-y-hidden text-sm">
                {ways.map((way) => (
                  <button
                    key={way}
                    id={`filing-tab-${way}`}
                    type="button"
                    role="tab"
                    aria-selected={mode === way}
                    aria-controls="filing-tabpanel"
                    tabIndex={mode === way ? 0 : -1}
                    onClick={() => setMode(way)}
                    className={`-mb-px shrink-0 whitespace-nowrap rounded-t-md border px-4 py-2 ${
                      mode === way
                        ? 'border-shade/15 border-b-field border-t-2 border-t-accent bg-field font-semibold text-ink'
                        : 'border-transparent bg-shade/5 text-ink-soft hover:bg-shade/10 hover:text-ink'
                    }`}
                  >
                    {TAB[way]}
                  </button>
                ))}
              </div>
              <div
                id="filing-tabpanel"
                role="tabpanel"
                aria-labelledby={`filing-tab-${mode}`}
                className="flex min-h-0 flex-1 flex-col rounded-b-lg rounded-tr-lg border border-shade/15 bg-field p-4"
              >
                <p className="text-sm text-ink">{explanation(mode, purpose, many)}.</p>
                {/* On one line at the same left edge as the line above and the search below ("Merge: an Item merged into another…", issue 2090). */}
                {mode === 'merge' && (
                  <label className="flex items-center gap-2 pt-2 text-sm text-ink-soft">
                    <input type="checkbox" checked={rewrite} onChange={(e) => setRewrite(e.target.checked)} className="accent-[var(--color-accent)]" />
                    Let Claude rewrite that description to include them
                  </label>
                )}
                {/* The search and the list sit together in a well, apart from the explanation and the choice above them. */}
                <div className="mt-3 flex min-h-0 flex-1 flex-col rounded-lg border border-shade/10 bg-shade/5 p-2">
                  <input
                    id="filing-search"
                    type="search"
                    // A phone does not open the keyboard over the list it picks from: it comes up when the box is tapped.
                    autoFocus={typeof window === 'undefined' || !isPhoneWidth(window.innerWidth)}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={mode === 'panel' ? 'Find a panel or dashboard…' : 'Find an item…'}
                    aria-label={mode === 'panel' ? 'Find a panel or dashboard' : 'Find an item'}
                    className="w-full rounded-md border border-shade/15 bg-field px-3 py-2 text-sm placeholder:text-ink-faint focus:border-accent focus:outline-none"
                  />
                  <div className="mt-2 min-h-0 flex-1 overflow-y-auto pb-1 [scrollbar-width:thin]">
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
                </div>
              </div>
            </section>
          </div>
          <div data-sheet-actions="" className="flex justify-end pt-4">
            <Dialog.Close className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep">
              Cancel
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
