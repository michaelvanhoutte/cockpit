import { useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { TITLE_LENGTH, panelPlace, panelTakesFilings, panelsInBoardOrder } from '@cockpit/shared';
import type { AssistantCardPart, AssistantChange, AssistantKeptItem, AssistantListPart } from '@cockpit/shared/assistant';
import { snapshotQuery } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { weekdayDayLabel } from '../dateFormat';

/**
 * What the assistant changed, and the card that asks first ("Assistant: it can
 * talk about your Items but not change them: let it add, change and delete
 * them, asking first before a delete or more than five", issue 2409). **Every
 * word here is Cockpit's**, from the change and the Item's own data, never
 * Claude's: the card is the only guard on a delete.
 */

const FIELD_NAMES: Record<string, string> = {
  title: 'Title',
  dueDate: 'Due date',
  status: 'Status',
  priority: 'Priority',
  panels: 'Panel',
  nextAction: 'Next action',
  description: 'Description',
  category: 'Category',
  colour: 'Colour',
  waiting: 'Waiting for a reply',
  files: 'Files',
};

const valueOf = (field: string, value: string | null): string => {
  if (value === null) return field === 'waiting' ? 'no' : 'none';
  if (field === 'dueDate') return weekdayDayLabel(value);
  if (field === 'priority' || field === 'colour') return value.charAt(0).toUpperCase() + value.slice(1);
  return value;
};

/** What a change did, or would do, by how it stands. */
const VERBS: Record<AssistantChange['what'], Record<AssistantChange['state'], string>> = {
  add: { asked: 'Add', making: 'Adding', done: 'Added', refused: "Couldn't add", declined: 'Not added', unknown: 'May have added' },
  change: { asked: 'Change', making: 'Changing', done: 'Changed', refused: "Couldn't change", declined: 'Not changed', unknown: 'May have changed' },
  delete: { asked: 'Delete', making: 'Deleting', done: 'Deleted', refused: "Couldn't delete", declined: 'Not deleted', unknown: 'May have deleted' },
  restore: { asked: 'Put back', making: 'Putting back', done: 'Put back', refused: "Couldn't put back", declined: 'Not put back', unknown: 'May have put back' },
  layout: { asked: 'Change', making: 'Changing', done: 'Changed', refused: "Couldn't change", declined: 'Not changed', unknown: 'May have changed' },
};

const MARKS: Record<AssistantChange['state'], string> = { asked: '•', making: '●', done: '✓', refused: '✕', declined: '–', unknown: '?' };

/** One change: what it was, the Item by its title, and each field's old and new value. A refused one says why. */
export function ChangeLine({ change }: { change: Omit<AssistantChange, 'id'> }) {
  const { what, state, title, fields, why, lines } = change;
  return (
    <div className="text-xs">
      <p className={state === 'refused' || state === 'declined' ? 'text-ink-faint' : 'text-ink-soft'}>
        <span aria-hidden="true" className={state === 'making' ? 'motion-safe:animate-pulse' : undefined}>
          {MARKS[state]}
        </span>{' '}
        {VERBS[what][state]} <span className="font-medium text-ink">{title || (what === 'layout' ? 'the layout' : 'an Item')}</span>
        {state === 'unknown' && <span>: it may have been made</span>}
      </p>
      {lines && lines.length > 0 && (
        <ul className="mt-0.5 list-disc space-y-0.5 pl-8 text-ink-soft marker:text-ink-faint">
          {lines.map((line, at) => (
            <li key={at} className="wrap-anywhere">
              {line}
            </li>
          ))}
        </ul>
      )}
      {fields.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 pl-4 text-ink-soft">
          {fields.map(({ field, from, to }) => (
            <li key={field} className="wrap-anywhere">
              {FIELD_NAMES[field] ?? field}: {from === null && what === 'add' ? '' : <span className="text-ink-faint line-through">{valueOf(field, from)}</span>}
              {from === null && what === 'add' ? '' : ' → '}
              <span className="text-ink">{valueOf(field, to)}</span>
            </li>
          ))}
        </ul>
      )}
      {why && <p className="pl-4 text-over-ink">{why}</p>}
    </div>
  );
}

const button = 'rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50';
const quiet = `${button} text-ink-soft hover:bg-shade/5`;

/** The question and the confirm button's words, from what the card holds. */
export function askedOf(changes: readonly Pick<AssistantChange, 'what' | 'lines'>[]): { question: string; confirm: string } {
  // A list of changes to the layout counts each change in it, which is what Yes makes.
  const count = changes.reduce((sum, change) => sum + (change.lines?.length ?? 1), 0);
  const deletes = changes.every((change) => change.what === 'delete');
  if (deletes) return { question: count === 1 ? 'Delete this Item?' : `Delete these ${count} Items?`, confirm: count === 1 ? 'Delete it' : `Delete ${count} Items` };
  return { question: count === 1 ? 'Make this change?' : `Make these ${count} changes?`, confirm: count === 1 ? 'Yes, make it' : `Yes, make all ${count}` };
}

/** Changes held for Yes or No, each named from Cockpit's own data. Answered, it shows what became of each. */
export function ChangeCard({ card, onAnswer }: { card: AssistantCardPart; onAnswer: ((yes: boolean) => void) | undefined }) {
  const { question, confirm } = askedOf(card.changes);
  return (
    // A card of many changes keeps its question and its buttons in view and scrolls its list: a fixed height, not one that grows with what it holds.
    <div className="my-2 flex max-h-[min(30rem,65dvh)] flex-col overflow-hidden rounded-xl border border-shade/10 bg-card text-sm text-ink">
      <p className="shrink-0 px-3 pt-3 font-medium text-ink-strong">{question}</p>
      <ul aria-label="The changes" tabIndex={0} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 pt-2 focus-visible:outline-2 focus-visible:outline-accent">
        {card.changes.map((change) => (
          <li key={change.id}>
            <ChangeLine change={change} />
          </li>
        ))}
      </ul>
      <div className="flex shrink-0 justify-end gap-2 p-3">
        {card.answer === 'waiting' ? (
          <>
            <button type="button" className={quiet} disabled={!onAnswer} onClick={() => onAnswer?.(false)}>
              Cancel
            </button>
            <button type="button" className={`${button} bg-over-deep text-white`} disabled={!onAnswer} onClick={() => onAnswer?.(true)}>
              {confirm}
            </button>
          </>
        ) : (
          <span className="text-xs text-ink-faint">{card.answer === 'yes' ? 'You said yes' : 'You cancelled this'}</span>
        )}
      </div>
    </div>
  );
}

/** What a person may do with a list of new Items: add what is kept, or cancel it. `undefined` where the list cannot be answered now. */
export interface ListAnswer {
  add: (items: AssistantKeptItem[]) => void;
  cancel: () => void;
}

interface PanelChoice {
  id: string;
  label: string;
  workspaceId: string;
}

/** The Panels that take Items in the Workspaces a list's Items may go to, as this tab has them, each named as it is told apart. */
function usePanelChoices(): { choices: PanelChoice[]; ready: boolean } {
  const workspacesRead = useWorkspaces();
  const workspaces = workspacesRead.data?.workspaces ?? [];
  const reads = useQueries({ queries: workspaces.map((workspace) => snapshotQuery(workspace.id)) });
  const several = workspaces.length > 1;
  const choices = reads.flatMap(({ data }, at) => {
    if (!data) return [];
    const panels = panelsInBoardOrder(data).filter(panelTakesFilings);
    const dashboards = new Map(data.dashboards.map((dashboard) => [dashboard.id, dashboard.name]));
    const shared = (name: string) => panels.filter((panel) => panel.name.trim().toLowerCase() === name.trim().toLowerCase()).length > 1;
    return panels.map((panel) => ({
      id: panel.id,
      workspaceId: workspaces[at]!.id,
      label: [several ? workspaces[at]!.name : null, shared(panel.name) ? panelPlace(dashboards.get(panel.dashboardId) ?? '', panel.name) : panel.name].filter(Boolean).join(' ▸ '),
    }));
  });
  // A Panel is called gone only once every Workspace's Panels are here.
  return { choices, ready: !workspacesRead.isPending && reads.every((read) => !read.isPending) };
}

/** A text box a thumb can hit and iOS does not zoom into (`text-base` is the design system's rule for one that takes focus). */
const field = 'rounded border border-transparent bg-transparent px-1 py-0.5 hover:border-shade/15 focus:border-accent focus:outline-none max-md:min-h-9 max-md:text-base';
const primary = `${button} bg-accent text-on-accent hover:bg-accent-hover`;

type Edit = Partial<Pick<AssistantKeptItem, 'title' | 'dueDate' | 'priority' | 'panelId'>>;

/**
 * New Items the assistant proposes ("Assistant: turning a page of pasted notes
 * into Items means adding them one by one: propose a list you edit before any is
 * added", issue 2410), in the proof of concept's own words and layout. Each row
 * can be unticked and its title, date, priority and Panel changed; Add says how
 * many, and **sends the Items as they were left**, which the Worker adds itself.
 * Once added, each row says what became of it.
 */
export function ListCard({ list: held, answer, adding }: { list: AssistantListPart; answer: ListAnswer | undefined; adding: boolean }) {
  // While its reply adds, an Item not yet reached is on its way, not one still to be edited.
  const list = adding ? { ...held, items: held.items.map((item) => (item.state === 'asked' ? { ...item, state: 'making' as const } : item)) } : held;
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const { choices: panels, ready } = usePanelChoices();
  const waiting = list.items.filter((item) => item.state === 'asked');
  const rows = waiting.map((item) => ({ item, ...edits[item.id] }));
  const keeping = rows.filter(({ item }) => !left.has(item.id));
  const titled = keeping.every((row) => (row.title ?? row.item.title).trim() !== '');
  const edit = (id: string, change: Edit) => setEdits((was) => ({ ...was, [id]: { ...was[id], ...change } }));
  const added = list.items.filter((item) => item.state === 'done').length;
  const kept = list.items.filter((item) => item.state !== 'declined').length;

  const keptOf = (row: (typeof rows)[number]): AssistantKeptItem => ({
    id: row.item.id,
    title: (row.title ?? row.item.title).trim(),
    description: row.item.proposal?.description ?? null,
    nextAction: row.item.proposal?.nextAction ?? null,
    priority: row.priority === undefined ? (row.item.proposal?.priority ?? null) : row.priority,
    dueDate: row.dueDate === undefined ? (row.item.proposal?.dueDate ?? null) : row.dueDate,
    panelId: row.panelId === undefined ? (row.item.proposal?.panelId ?? null) : row.panelId,
  });

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-shade/10 bg-card text-sm text-ink">
      <div className="border-b border-shade/10 px-3 py-2 font-medium text-ink-strong">New Items to add</div>
      <ul>
        {list.items.map((item) => {
          const row = rows.find((one) => one.item.id === item.id);
          if (!row) {
            return (
              <li key={item.id} className="border-b border-shade/5 px-3 py-2 last:border-0">
                <ChangeLine change={item} />
              </li>
            );
          }
          const dropped = left.has(item.id);
          const proposal = item.proposal;
          const title = row.title ?? item.title;
          const panelId = row.panelId === undefined ? (proposal?.panelId ?? null) : row.panelId;
          const choices = panels.filter((panel) => proposal?.workspaceId == null || panel.workspaceId === proposal.workspaceId);
          return (
            <li key={item.id} className={`flex gap-2 border-b border-shade/5 px-3 py-2 last:border-0 ${dropped ? 'opacity-40' : ''}`}>
              <label className="-mx-1 mt-0.5 flex h-fit shrink-0 p-1 max-md:-mx-2 max-md:mt-0 max-md:p-2">
                <input
                  type="checkbox"
                  aria-label={`Keep ${title}`}
                  className="accent-[var(--color-accent)] max-md:size-5"
                  disabled={!answer}
                  checked={!dropped}
                  onChange={() =>
                    setLeft((was) => {
                      const next = new Set(was);
                      if (!next.delete(item.id)) next.add(item.id);
                      return next;
                    })
                  }
                />
              </label>
              <div className="min-w-0 flex-1">
                {/* A textarea so a long title wraps and the row grows, instead of running off a phone's edge; it is still one line, so Enter adds none. */}
                <textarea
                  aria-label="Title"
                  aria-invalid={!dropped && title.trim() === ''}
                  rows={1}
                  className={`${field} field-sizing-content block w-full resize-none text-ink-strong`}
                  maxLength={TITLE_LENGTH}
                  disabled={!answer}
                  value={title}
                  onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && event.preventDefault()}
                  onChange={(event) => edit(item.id, { title: event.target.value.replace(/[\t\r\n]/g, ' ') })}
                />
                <div className="flex flex-wrap items-center gap-1 text-xs text-ink-soft">
                  <input
                    aria-label="Due date"
                    type="date"
                    className={field}
                    disabled={!answer}
                    value={row.dueDate === undefined ? (proposal?.dueDate ?? '') : (row.dueDate ?? '')}
                    onChange={(event) => edit(item.id, { dueDate: event.target.value || null })}
                  />
                  <select
                    aria-label="Priority"
                    className={field}
                    disabled={!answer}
                    value={row.priority === undefined ? (proposal?.priority ?? '') : (row.priority ?? '')}
                    onChange={(event) => edit(item.id, { priority: (event.target.value || null) as AssistantKeptItem['priority'] })}
                  >
                    <option value="">No priority</option>
                    <option value="high">High</option>
                    <option value="normal">Normal</option>
                    <option value="low">Low</option>
                  </select>
                  <select aria-label="Panel" className={`${field} max-w-full`} disabled={!answer} value={panelId ?? ''} onChange={(event) => edit(item.id, { panelId: event.target.value || null })}>
                    <option value="">Inbox</option>
                    {panelId !== null && !panels.some((panel) => panel.id === panelId) && (
                      <option value={panelId} disabled>
                        {ready ? 'A Panel that is not there any more' : 'Loading…'}
                      </option>
                    )}
                    {choices.map((panel) => (
                      <option key={panel.id} value={panel.id}>
                        {panel.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {waiting.length > 0 ? (
        <>
          {!titled && <p className="px-3 pt-2 text-xs text-over-ink">Give each Item you keep a title, or untick it.</p>}
          <div className="flex justify-end gap-2 p-3">
            <button type="button" className={quiet} disabled={!answer} onClick={() => answer?.cancel()}>
              Cancel
            </button>
            <button type="button" className={primary} disabled={!answer || keeping.length === 0 || !titled} onClick={() => answer?.add(keeping.map(keptOf))}>
              Add {keeping.length}
            </button>
          </div>
        </>
      ) : (
        <p className="px-3 py-2 text-right text-xs text-ink-faint">{list.items.some((item) => item.state === 'making') ? 'Adding…' : kept === 0 ? 'None added' : `Added ${added} of ${kept}`}</p>
      )}
    </div>
  );
}
