import { useMemo, useState } from 'react';
import { dayOf, findItems } from '@cockpit/shared';

import { useSnapshot } from '../api/useSnapshot';
import { useFindIndex } from '../itemFind';
import { useOpenItem } from '../itemForm';
import { groupFoundItems, panelsByDashboard } from '../phoneFind';

/**
 * Find as a whole screen, over everything but the bottom bar ("Phone shell: the
 * bottom bar, the Dashboards sheet and Find", issue 2328): Items by what they
 * say, this Dashboard's first, or Panels by name, which is how you go to a
 * Panel. Worked out on the device from the Workspace's held copy, and it
 * carries none of the desk's explanations.
 */

type Mode = 'items' | 'panels';

export function PhoneFind({
  workspaceId,
  dashboardId,
  onClose,
  onGoToPanel,
}: {
  workspaceId: string;
  dashboardId: string | undefined;
  onClose: () => void;
  onGoToPanel: (to: { dashboardId: string; panelId: string }) => void;
}) {
  const [mode, setMode] = useState<Mode>('items');
  const [query, setQuery] = useState('');
  const { data } = useSnapshot(workspaceId);
  const index = useFindIndex(mode === 'items' ? data : undefined, dayOf(new Date()));
  const openItem = useOpenItem();
  // Outside a Dashboard (the Inbox), the first one stands for "this Dashboard".
  const here = dashboardId ?? data?.dashboards[0]?.id ?? '';
  const found = useMemo(() => findItems(index, query, here), [index, query, here]);
  const needle = query.trim();
  const items = groupFoundItems(found.rows);
  const panels = panelsByDashboard(data?.dashboards ?? [], data?.panels ?? [], query, here);

  const group = 'pt-4 pb-1 text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint';
  const row = 'flex min-h-14 w-full flex-col justify-center border-b border-shade/10 px-1 text-left active:bg-accent-tint';
  const itemRows = (rows: typeof found.rows) =>
    rows.map((one) => (
      <button
        key={one.itemId}
        type="button"
        className={row}
        onClick={() => {
          onClose();
          openItem(one.itemId);
        }}
      >
        <span className="w-full truncate text-base text-ink-strong">{one.title}</span>
        <span className="w-full truncate text-sm text-ink-faint">{one.where}</span>
      </button>
    ));

  return (
    <div
      role="dialog"
      aria-label="Find"
      className="fixed inset-x-0 top-0 z-40 flex flex-col bg-surface"
      style={{ bottom: 'calc(3.5rem + var(--edge-bottom))', paddingTop: 'var(--edge-top)' }}
    >
      <div className="flex items-center gap-2 border-b border-shade/10 px-3 py-2">
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={mode === 'items' ? 'Find an Item' : 'Go to a Panel'}
          aria-label={mode === 'items' ? 'Find an Item' : 'Go to a Panel'}
          className="min-h-11 min-w-0 flex-1 rounded-lg bg-shade/5 px-3 text-base outline-none focus:ring-2 focus:ring-accent-soft/40"
        />
        <button type="button" onClick={onClose} className="min-h-11 px-2 text-base text-ink-soft">
          Close
        </button>
      </div>
      <div className="flex gap-1 px-3 pt-2" role="tablist" aria-label="Find what">
        {(['items', 'panels'] as const).map((one) => (
          <button
            key={one}
            type="button"
            role="tab"
            aria-selected={mode === one}
            onClick={() => setMode(one)}
            className={`min-h-10 flex-1 rounded-lg text-sm font-medium ${mode === one ? 'bg-accent-tint text-accent-deep' : 'text-ink-soft'}`}
          >
            {one === 'items' ? 'Items' : 'Panels'}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {mode === 'items' ? (
          needle === '' ? (
            <p className="pt-6 text-center text-sm text-ink-faint">Type a word from the Item.</p>
          ) : found.rows.length === 0 ? (
            <p className="pt-6 text-center text-sm text-ink-faint">No open Item says “{needle}”.</p>
          ) : (
            <>
              {items.here.length > 0 && <h2 className={group}>On this Dashboard</h2>}
              {itemRows(items.here)}
              {items.elsewhere.length > 0 && <h2 className={group}>Other Dashboards</h2>}
              {itemRows(items.elsewhere)}
              {found.more > 0 && <p className="pt-3 text-sm text-ink-faint">{found.more} more - type more to narrow it.</p>}
            </>
          )
        ) : panels.length === 0 ? (
          <p className="pt-6 text-center text-sm text-ink-faint">No Panel is called “{needle}”.</p>
        ) : (
          panels.map((one) => (
            <section key={one.dashboard.id}>
              <h2 className={group}>{one.dashboard.name}</h2>
              {one.panels.map((panel) => (
                <button
                  key={panel.id}
                  type="button"
                  className={row}
                  onClick={() => {
                    onClose();
                    onGoToPanel({ dashboardId: one.dashboard.id, panelId: panel.id });
                  }}
                >
                  <span className="w-full truncate text-base text-ink-strong">{panel.name}</span>
                </button>
              ))}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
