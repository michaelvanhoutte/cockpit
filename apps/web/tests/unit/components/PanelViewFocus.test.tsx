import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { NO_DASHBOARD_FILTER, dayOf, type Item, type Panel, type PanelView } from '@cockpit/shared';
import { PanelCard } from '../../../src/components/PanelCard';
import { dashboardScope, endSelection, pickAlone } from '../../../src/selection';
import { A_DESK, onAScreen } from '../onAScreen';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
// What the list and the board draw is theirs; each stands in with the one row or card of the Item, as they mark it.
vi.mock('../../../src/components/ItemList', () => ({
  ItemList: ({ items }: { items: { id: string; title: string }[] }) => (
    <ul>
      {items.map((item) => (
        <li key={item.id} data-item-row="" data-item-id={item.id} tabIndex={-1}>
          {item.title}
        </li>
      ))}
    </ul>
  ),
}));
vi.mock('../../../src/components/StageBoard', () => ({
  default: ({ panel, rows }: { panel: { id: string; name: string }; rows: { id: string; title: string }[] }) => (
    <div role="group" aria-label={`${panel.name} as a board`} data-board={panel.id}>
      {rows.map((item) => (
        <li key={item.id} data-item-row="" data-item-id={item.id} tabIndex={-1}>
          {item.title}
        </li>
      ))}
    </div>
  ),
}));

/**
 * F1: switching a Panel between list and board by a press moves keyboard focus
 * from the switch to the last picked Item there ("Whiteboard: an Item picked on a
 * Panel isn't marked on the whiteboard and opening or closing the board drops the
 * pick: keep it picked and focused across both", issue 2025). The view is saved on
 * the Panel, so it can change under someone typing here from another tab or
 * device, and that must not move focus. Where the card really lands once the
 * board is drawn is tests/e2e/whiteboard-selection.test.ts's.
 */

const ITEM = { id: 'i-ferry', tenantId: 't', workspaceId: 'ws', title: 'Ferry scene', source: 'internal', deletedAt: null, completedAt: null, startedAt: null } as unknown as Item;
const panelWith = (view: PanelView): Panel =>
  ({ id: 'p-people', tenantId: 't', dashboardId: 'd-novel', name: 'People', kind: 'items', view, format: 'plain', body: '', readOnly: false, neverPropose: false, filter: null, sort: null, columns: null }) as Panel;

let setViewFromElsewhere: (view: PanelView) => void = () => {};

function ThePanel({ first }: { first: PanelView }) {
  const [view, setView] = useState<PanelView>(first);
  setViewFromElsewhere = setView;
  const panel = panelWith(view);
  return (
    <PanelCard
      panel={panel}
      workspaceId="ws"
      items={[ITEM]}
      panelsInWorkspace={[panel]}
      dashboards={[]}
      onSettings={() => {}}
      onDelete={() => {}}
      canMoveToAnotherDashboard
      onMoveToAnotherDashboard={() => {}}
      onFilter={() => {}}
      onView={setView}
      contents={{ items: [ITEM], filings: [], panelsInWorkspace: [panel], dashboards: [], filter: NO_DASHBOARD_FILTER, withAttachments: new Set(), withRun: new Set(), today: dayOf(new Date('2026-11-22T10:00:00.000Z')) }}
      lifted={false}
      onPickUp={null}
    />
  );
}

/** jsdom has no layout, so every element is zero-sized and nothing counts as drawn: the rows are given a size. */
const realRect = HTMLElement.prototype.getBoundingClientRect;
HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
  return this.hasAttribute('data-item-row') ? ({ top: 0, left: 0, width: 100, height: 20 } as DOMRect) : realRect.call(this);
};

afterEach(() => {
  endSelection();
  vi.unstubAllGlobals();
});

describe('Selection', () => {
  describe('switching a Panel between list and board by a press moves focus to the last picked Item, and a view changed from elsewhere moves nothing', () => {
    it('focuses the picked Item’s row once the list is drawn, after the press on Show as a list', async () => {
      onAScreen(A_DESK);
      const user = userEvent.setup();
      render(<ThePanel first="board" />);
      const panel = screen.getByRole('region', { name: 'People' });
      await within(panel).findByRole('group', { name: 'People as a board' });
      act(() => pickAlone(dashboardScope('d-novel'), ITEM.id));

      await user.click(within(panel).getByRole('button', { name: 'Show People as a list' }));

      await waitFor(() => expect(document.activeElement).toHaveAttribute('data-item-id', ITEM.id));
      expect(within(panel).queryByRole('group', { name: 'People as a board' })).toBeNull();
    });

    it('leaves focus in a field being typed in when the saved view changes from another tab', async () => {
      onAScreen(A_DESK);
      render(<ThePanel first="list" />);
      act(() => pickAlone(dashboardScope('d-novel'), ITEM.id));
      const field = document.body.appendChild(document.createElement('input'));
      field.focus();

      act(() => setViewFromElsewhere('board'));
      await new Promise((done) => setTimeout(done, 700));

      expect(document.activeElement).toBe(field);
      field.remove();
    });
  });
});
