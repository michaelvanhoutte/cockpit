import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { dayOf, findItems } from '@cockpit/shared';

import { useSnapshot } from '../api/useSnapshot';
import { useFindIndex } from '../itemFind';
import { useOpenItem } from '../itemForm';
import { setPhoneFocus } from '../phoneFocus';

// POC (phone): Find as a whole screen - Items by what they say, or Panels by
// name, which is how you go to a Panel (canvas "Find: Panels and Items").

type Mode = 'items' | 'panels';

export function PhoneFind({
  workspaceId,
  dashboardId,
  onClose,
}: {
  workspaceId: string;
  dashboardId: string | undefined;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>('items');
  const [query, setQuery] = useState('');
  const { data } = useSnapshot(workspaceId);
  const index = useFindIndex(mode === 'items' ? data : undefined, dayOf(new Date()));
  const openItem = useOpenItem();
  const navigate = useNavigate();
  const here = dashboardId ?? data?.dashboards[0]?.id ?? '';
  const found = useMemo(() => (mode === 'items' ? findItems(index, query, here) : { rows: [], more: 0 }), [mode, index, query, here]);
  const needle = query.trim().toLowerCase();
  const panelsByDashboard = (data?.dashboards ?? [])
    .map((dashboard) => ({
      dashboard,
      panels: (data?.panels ?? []).filter((panel) => panel.dashboardId === dashboard.id && panel.name.toLowerCase().includes(needle)),
    }))
    .filter((group) => group.panels.length > 0)
    .sort((a, b) => Number(b.dashboard.id === here) - Number(a.dashboard.id === here));
  const hereName = data?.dashboards.find((one) => one.id === here)?.name ?? 'this Dashboard';
  const foundHere = found.rows.filter((row) => row.here);
  const foundElsewhere = found.rows.filter((row) => !row.here);

  const goToPanel = (dashboardIdOfPanel: string, panelId: string) => {
    setPhoneFocus({ dashboardId: dashboardIdOfPanel, panelId });
    void navigate({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId, dashboardId: dashboardIdOfPanel } });
    onClose();
  };

  const group = 'pt-4 pb-1 text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint';
  const row = 'flex min-h-14 w-full flex-col justify-center border-b border-shade/10 px-1 text-left active:bg-accent-tint';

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
            <p className="pt-6 text-center text-sm text-ink-faint">No open Item says “{query.trim()}”.</p>
          ) : (
            <>
              {foundHere.length > 0 && <h2 className={group}>On {hereName}</h2>}
              {foundHere.map((one) => (
                <button key={one.itemId} type="button" className={row} onClick={() => { onClose(); openItem(one.itemId); }}>
                  <span className="w-full truncate text-base text-ink-strong">{one.title}</span>
                  <span className="w-full truncate text-sm text-ink-faint">{one.where}</span>
                </button>
              ))}
              {foundElsewhere.length > 0 && <h2 className={group}>Other Dashboards</h2>}
              {foundElsewhere.map((one) => (
                <button key={one.itemId} type="button" className={row} onClick={() => { onClose(); openItem(one.itemId); }}>
                  <span className="w-full truncate text-base text-ink-strong">{one.title}</span>
                  <span className="w-full truncate text-sm text-ink-faint">{one.where}</span>
                </button>
              ))}
              {found.more > 0 && <p className="pt-3 text-sm text-ink-faint">{found.more} more - type more to narrow it.</p>}
            </>
          )
        ) : panelsByDashboard.length === 0 ? (
          <p className="pt-6 text-center text-sm text-ink-faint">No Panel is called “{query.trim()}”.</p>
        ) : (
          panelsByDashboard.map(({ dashboard, panels }) => (
            <section key={dashboard.id}>
              <h2 className={group}>{dashboard.name}</h2>
              {panels.map((panel) => (
                <button key={panel.id} type="button" className={row} onClick={() => goToPanel(dashboard.id, panel.id)}>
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
