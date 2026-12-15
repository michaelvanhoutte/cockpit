import type { ReactNode } from 'react';
import type { Panel } from '@cockpit/shared';

import { swatchInk } from '../panelColour';
import { cardsLabel, listSummary, type PanelCardFacts } from '../phoneDashboard';

/**
 * A phone's Dashboard: one card per Panel under its Section headings, ending
 * with Add a Panel ("Phone shell: Panel cards that open a Panel full screen",
 * issue 2329). A tap opens the Panel alone (`PhonePanelNav`). Drawn from what
 * the board already worked out, so it asks for nothing.
 */
export type PhoneListRow = { section: string } | { panel: Panel; facts: PanelCardFacts };

export function PhoneDashboardList({
  rows,
  onOpen,
  addPanel,
}: {
  rows: readonly PhoneListRow[];
  onOpen: (panelId: string) => void;
  addPanel: ReactNode;
}) {
  const facts = rows.flatMap((row) => ('panel' in row ? [row.facts] : []));
  return (
    <div className="flex flex-col gap-2 pb-4" data-phone-list="">
      {facts.length > 0 && <p className="px-1 text-sm text-ink-faint">{listSummary(facts)}</p>}
      {rows.map((row, at) =>
        'section' in row ? (
          <h2 key={`s${at}`} className="px-1 pt-3 text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint">
            {row.section}
          </h2>
        ) : (
          <PanelCardButton key={row.panel.id} panel={row.panel} facts={row.facts} onOpen={onOpen} />
        ),
      )}
      {addPanel}
    </div>
  );
}

function PanelCardButton({ panel, facts, onOpen }: { panel: Panel; facts: PanelCardFacts; onOpen: (panelId: string) => void }) {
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
        <span className="min-w-0 break-words text-base font-semibold text-ink-strong [overflow-wrap:anywhere]">{panel.name}</span>
        <span className="flex-1" />
        {facts.cards === null ? (
          <span className="shrink-0 text-sm tabular-nums text-ink-faint">
            {facts.count}
            {facts.later > 0 && ` · ${facts.later} later`}
          </span>
        ) : (
          <span className="shrink-0 text-sm text-ink-faint">{cardsLabel(facts.cards)}</span>
        )}
        {facts.late > 0 && (
          <span className="shrink-0 rounded-full bg-over/15 px-2 text-xs font-medium tabular-nums text-over-deep-ink">{facts.late} late</span>
        )}
        <span aria-hidden="true" className="shrink-0 text-ink-faint">
          ›
        </span>
      </span>
      {facts.cards !== null ? (
        <span className="text-sm text-ink-faint">Tap to look at the board</span>
      ) : facts.first !== null ? (
        <span className="w-full truncate text-sm text-ink-soft">{facts.first}</span>
      ) : null}
    </button>
  );
}
