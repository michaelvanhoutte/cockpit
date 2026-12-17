import { createContext, useContext, useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { itemLabel, uuidv7, type Item } from '@cockpit/shared';
import { snapshotQuery, useSendCommand, whyNotDone } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { DUE_WORD_INKS, dueWordOf } from '../dueDate';

/**
 * What the assistant shows in place of words ("Assistant: its answers are only
 * text you then have to look up yourself: show Items as cards and counts as a
 * chart, and take you there", issue 2408): Items as cards, and a bar chart.
 * Drawn from the proof of concept's own layout and words.
 *
 * **A card holds an id and nothing else**, so it is drawn from the Item as it is
 * now: ticked off, renamed or gone since the answer was written.
 */

/** How a card opens its Item: where the Item is, which may be another Workspace than the one open. */
export const OpensFromCards = createContext<(itemId: string, workspaceId: string) => void>(() => {});

const PRIORITY_COLOURS = { high: 'var(--color-priority-high)', normal: 'var(--color-priority-normal)', low: 'var(--color-priority-low)' } as const;

function Card({ title, children }: { title?: string | null | undefined; children: ReactNode }) {
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-shade/10 bg-card text-sm text-ink">
      {title && <div className="border-b border-shade/10 px-3 py-2 font-medium text-ink-strong">{title}</div>}
      {children}
    </div>
  );
}

interface Known {
  item: Item;
  where: string;
  workspaceId: string;
}

/** Every Item of the account these Workspaces hold, with where it is, read from their snapshots only while a card is on screen. */
function useKnownItems() {
  const workspaces = useWorkspaces().data?.workspaces ?? [];
  const reads = useQueries({ queries: workspaces.map((workspace) => snapshotQuery(workspace.id)) });
  const known = new Map<string, Known>();
  reads.forEach(({ data }, at) => {
    if (!data) return;
    const workspace = workspaces[at]!;
    const panels = new Map(data.panels.map((panel) => [panel.id, panel]));
    const filedOn = new Map(data.filings.map((filing) => [filing.itemId, panels.get(filing.panelId)]));
    for (const item of data.items) {
      const panel = filedOn.get(item.id);
      if (panel) known.set(item.id, { item, where: `${workspace.name} · ${panel.name}`, workspaceId: workspace.id });
      else if (!known.has(item.id)) known.set(item.id, { item, where: `${workspace.name} · Inbox`, workspaceId: workspace.id });
    }
  });
  return { known, reading: reads.some((read) => read.isPending), unread: reads.some((read) => read.isError) };
}

export function ItemCards({ title, ids }: { title?: string | null | undefined; ids: readonly string[] }) {
  const { known, reading, unread } = useKnownItems();
  const open = useContext(OpensFromCards);
  const send = useSendCommand();
  const [failed, setFailed] = useState('');
  const setDone = (item: Item) =>
    send({
      name: 'set_done',
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: item.workspaceId, itemId: item.id, done: item.completedAt === null },
    }).then(
      () => setFailed(''),
      (error: unknown) => setFailed(whyNotDone(error)),
    );
  return (
    <Card title={title}>
      <ul>
        {ids.map((id) => {
          const found = known.get(id.toLowerCase());
          if (!found) {
            return (
              <li key={id} className="px-3 py-2 text-ink-faint">
                {reading ? 'Reading…' : unread ? 'Could not read this Item' : 'Finished a while ago, or deleted'}
              </li>
            );
          }
          const { item, where } = found;
          if (item.deletedAt !== null) {
            return (
              <li key={id} className="px-3 py-2 text-ink-faint">
                Dismissed: <span className="line-through">{itemLabel(item)}</span>
              </li>
            );
          }
          const due = dueWordOf(item.dueDate, Date.now());
          const done = item.completedAt !== null;
          return (
            <li key={id} className="flex items-start gap-2 border-b border-shade/5 px-3 py-2 last:border-0 hover:bg-row-hover">
              <input type="checkbox" className="mt-1 accent-[var(--color-accent)]" checked={done} onChange={() => void setDone(item)} aria-label={`${itemLabel(item)} done`} />
              <button type="button" onClick={() => open(item.id, found.workspaceId)} className="min-w-0 flex-1 text-left">
                <span className={`block ${done ? 'text-ink-faint line-through' : 'text-ink-strong'}`}>
                  {item.priority && <span aria-label={`${item.priority} priority`} className="mr-1.5 inline-block size-2 rounded-full" style={{ background: PRIORITY_COLOURS[item.priority] }} />}
                  {itemLabel(item)}
                </span>
                <span className="block truncate text-xs text-ink-faint">
                  {where}
                  {item.completedAt === null && item.startedAt ? ' · In progress' : ''}
                  {item.waitingSince ? ' · Waiting for a reply' : ''}
                  {item.nextAction ? ` · ${item.nextAction}` : ''}
                </span>
              </button>
              {due && <span className={`shrink-0 text-xs ${DUE_WORD_INKS[due.tone]}`}>{due.text}</span>}
            </li>
          );
        })}
      </ul>
      {failed && (
        <p role="status" className="px-3 py-2 text-xs text-over-ink">
          {failed}
        </p>
      )}
    </Card>
  );
}

const CHART_COLOURS = ['slate', 'teal', 'amber', 'green', 'violet', 'rose', 'sky', 'grey'].map((name) => `var(--color-cat-${name})`);

export function Chart({ title, data, unit }: { title: string; data: readonly { label: string; value: number }[]; unit?: string | null | undefined }) {
  // The longest bar fills the track, however small its value; only a chart of nothing above zero has nothing to scale by.
  const most = Math.max(...data.map((row) => row.value), 0) || 1;
  return (
    <Card title={title}>
      <dl className="flex flex-col gap-2 p-3">
        {data.map((row, at) => (
          <div key={at} className="grid grid-cols-[7rem_1fr_auto] items-center gap-2">
            <dt className="truncate text-xs text-ink-soft" title={row.label}>
              {row.label}
            </dt>
            <div className="h-4 rounded bg-shade/5">
              <div
                className="h-4 rounded transition-[width] duration-500"
                style={{ width: `${(Math.max(row.value, 0) / most) * 100}%`, background: CHART_COLOURS[at % CHART_COLOURS.length] }}
              />
            </div>
            <dd className="text-xs tabular-nums text-ink">
              {row.value}
              {unit ? ` ${unit}` : ''}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
