import type { ReactNode } from 'react';
import { itemLabel, type Item, type Panel } from '@cockpit/shared';

import { swatchInk } from '../panelColour';

// POC (phone): the Dashboard as a list of its Panels - one card each, with how
// many Items it holds, how many are late and the first of them - and a tap
// opens the Panel full screen (canvas "Dashboard B: a list of Panels").

export type PhoneListRow =
  | { section: string }
  | { panel: Panel; rows: readonly Item[]; later: number; cards: number | null };

const DAY_MS = 86_400_000;

function lateIn(rows: readonly Item[], today: string): number {
  const start = Date.parse(today);
  return rows.filter((item) => item.dueDate !== null && Date.parse(item.dueDate) < start - DAY_MS / 2).length;
}

export function PhoneDashboardList({
  rows,
  today,
  onOpen,
  addPanel,
}: {
  rows: readonly PhoneListRow[];
  today: string;
  onOpen: (panelId: string) => void;
  addPanel: ReactNode;
}) {
  const panels = rows.filter((row): row is Extract<PhoneListRow, { panel: Panel }> => 'panel' in row);
  const items = panels.reduce((sum, row) => sum + row.rows.length, 0);
  const late = panels.reduce((sum, row) => sum + lateIn(row.rows, today), 0);
  return (
    <div className="flex flex-col gap-2 pb-4" data-phone-list="">
      <p className="px-1 text-sm text-ink-faint">
        {panels.length} {panels.length === 1 ? 'Panel' : 'Panels'} · {items} {items === 1 ? 'item' : 'items'}
        {late > 0 && <span className="text-over-deep-ink"> · {late} late</span>}
      </p>
      {rows.map((row, at) =>
        'section' in row ? (
          <h2 key={`s${at}`} className="px-1 pt-3 text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint">
            {row.section}
          </h2>
        ) : (
          <PanelLine key={row.panel.id} row={row} today={today} onOpen={onOpen} />
        ),
      )}
      {addPanel}
    </div>
  );
}

function PanelLine({
  row,
  today,
  onOpen,
}: {
  row: Extract<PhoneListRow, { panel: Panel }>;
  today: string;
  onOpen: (panelId: string) => void;
}) {
  const { panel, rows, later, cards } = row;
  const late = lateIn(rows, today);
  const first = rows[0];
  const colour = panel.colour ?? null;
  return (
    <button
      type="button"
      onClick={() => onOpen(panel.id)}
      data-phone-panel={panel.name}
      className="flex min-h-16 w-full flex-col gap-1 rounded-lg border border-shade/10 bg-card px-4 py-3 text-left active:bg-accent-tint"
      style={colour ? { borderLeft: `4px solid ${swatchInk(colour)}` } : undefined}
    >
      <span className="flex w-full items-baseline gap-2">
        <span className="min-w-0 truncate text-base font-semibold text-ink-strong">{panel.name}</span>
        {cards === null ? (
          <span className="shrink-0 text-sm tabular-nums text-ink-faint">
            {rows.length}
            {later > 0 && ` · ${later} later`}
          </span>
        ) : (
          <span className="shrink-0 text-sm text-ink-faint">Whiteboard · {cards} cards</span>
        )}
        <span className="flex-1" />
        {late > 0 && (
          <span className="shrink-0 rounded-full bg-over/15 px-2 text-xs font-medium tabular-nums text-over-deep-ink">{late} late</span>
        )}
        <span aria-hidden="true" className="shrink-0 text-ink-faint">›</span>
      </span>
      {cards !== null ? (
        <span className="text-sm text-ink-faint">Tap to look at the board</span>
      ) : first ? (
        <span className="w-full truncate text-sm text-ink-soft">{itemLabel(first)}</span>
      ) : (
        <span className="text-sm text-ink-faint">Nothing here yet</span>
      )}
    </button>
  );
}
