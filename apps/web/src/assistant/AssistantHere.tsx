import { useRef, type ReactNode } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DUE_WINDOWS, ITEM_STATUSES, NO_DASHBOARD_FILTER, dayOf, type DashboardFilter, type PriorityChoice } from '@cockpit/shared';
import { ASSISTANT_PICKED_LIMIT, type AssistantAct, type AssistantWhere } from '@cockpit/shared/assistant';
import { meQuery, snapshotQuery } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { setDashboardFilter } from '../dashboardFilter';
import { deviceTimeZone } from '../deviceTimeZone';
import { useHoldsUnsavedChanges, useItemForm, useOpenItem } from '../itemForm';
import { browserStore } from '../lastVisited';
import { dashboardScope, inboxScope, updateSelection, useSelection } from '../selection';
import { askToShow } from '../showItem';
import { Assistant } from './Assistant';
import type { Performed } from './chat';
import { OpensFromCards } from './Cards';

export interface AssistantProps {
  userId: string;
  userName: string | undefined;
  /** It was opened just now rather than found open by a reload, so it takes the keyboard. */
  justOpened: boolean;
  /** A phone, where the chat fills the screen and so closes when it takes you somewhere. */
  onAPhone?: boolean;
  /** The Dashboard has given way, so the chat takes the room it left. */
  wide?: boolean;
  onClose: () => void;
}

const PRIORITIES: readonly PriorityChoice[] = ['high', 'normal', 'low', 'none'];

/** What the assistant's filter says, as the Dashboard's own: what is not one of its conditions is left out. */
function filterFrom(given: Extract<AssistantAct, { kind: 'filter_dashboard' }>['filter']): DashboardFilter {
  const window = DUE_WINDOWS.find((one) => one === given.due?.window);
  return {
    ...NO_DASHBOARD_FILTER,
    text: given.text,
    statuses: ITEM_STATUSES.filter((one) => given.statuses.includes(one)),
    priorities: PRIORITIES.filter((one) => given.priorities.includes(one)),
    due: window ? { window, orOverdue: given.due!.orOverdue } : null,
    waiting: given.waiting,
  };
}

/** The chat with where you are, which goes with each message: names and ids, and no Item's words. */
export default function AssistantHere(props: AssistantProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  const { data } = useWorkspaces();
  const open = useOpenItem();
  const { openItemId, close } = useItemForm();
  const holdsUnsaved = useHoldsUnsavedChanges();
  const onDashboard = useSelection(dashboardScope(params.dashboardId ?? '')).picked;
  const inInbox = useSelection(inboxScope(params.workspaceId ?? '')).picked;
  const { data: snapshot } = useQuery({ ...snapshotQuery(params.workspaceId ?? ''), enabled: Boolean(params.workspaceId) });

  const where: Omit<AssistantWhere, 'today' | 'timeZone'> = {
    workspace: data?.workspaces.find((one) => one.id === params.workspaceId)?.name ?? null,
    dashboard: snapshot?.dashboards.find((one) => one.id === params.dashboardId)?.name ?? null,
    openItemId: openItemId ?? null,
    pickedItemIds: [...(onDashboard.size > 0 ? onDashboard : inInbox)].slice(0, ASSISTANT_PICKED_LIMIT),
  };

  /** The Dashboard on screen, after going to it where it is not. */
  const toDashboard = async (workspaceId: string, dashboardId: string) => {
    if (params.dashboardId === dashboardId) return;
    await navigate({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId, dashboardId } });
  };

  /** The Item's form, in the Workspace the Item is in. */
  const openIn = (itemId: string, workspaceId: string | null) => {
    if (workspaceId && workspaceId !== params.workspaceId) void navigate({ to: '/w/$workspaceId', params: { workspaceId }, search: { item: itemId } });
    else open(itemId);
  };

  /** Whether the move would close or replace a centered form that holds changes only Save would write. Asked of the form as the move is made. */
  const wouldLoseTyping = (act: AssistantAct): boolean => {
    switch (act.kind) {
      case 'go_to':
      case 'show_on_dashboard':
        return holdsUnsaved();
      case 'open_item':
        // The Item that is already open is not a loss.
        return act.itemId !== openItemId && holdsUnsaved();
      case 'filter_dashboard':
      case 'pick_items':
        // On the Dashboard on screen the form stays open; only going to another one closes it.
        return act.dashboardId !== params.dashboardId && holdsUnsaved();
    }
  };

  /** Does what the Worker has checked exists. Answers whether it took you somewhere, or that it did nothing because that would lose typing. */
  const perform = async (act: AssistantAct): Promise<Performed> => {
    if (wouldLoseTyping(act)) return 'unsaved';
    switch (act.kind) {
      case 'go_to': {
        const { workspaceId, dashboardId } = act;
        if (act.page === 'inbox') await navigate({ to: '/w/$workspaceId/inbox', params: { workspaceId } });
        else if (act.page === 'items') await navigate({ to: '/w/$workspaceId/items', params: { workspaceId } });
        else if (act.page === 'dashboard' && dashboardId) await navigate({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId, dashboardId } });
        else await navigate({ to: '/w/$workspaceId', params: { workspaceId } });
        return true;
      }
      case 'open_item':
        if (act.itemId === null) close();
        else openIn(act.itemId, act.workspaceId);
        return act.itemId !== null;
      case 'show_on_dashboard': {
        const held = await queryClient.ensureQueryData(snapshotQuery(act.workspaceId));
        const panelId = held.filings.find((filing) => filing.itemId === act.itemId)?.panelId;
        const panel = held.panels.find((one) => one.id === panelId);
        if (!panel) return false;
        await navigate({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId: act.workspaceId, dashboardId: panel.dashboardId } });
        askToShow({ dashboardId: panel.dashboardId, panelId: panel.id, itemIds: [act.itemId] });
        return true;
      }
      case 'filter_dashboard':
        await toDashboard(act.workspaceId, act.dashboardId);
        setDashboardFilter(browserStore(), act.dashboardId, filterFrom(act.filter));
        return true;
      case 'pick_items':
        await toDashboard(act.workspaceId, act.dashboardId);
        updateSelection(dashboardScope(act.dashboardId), () => ({ picked: new Set(act.itemIds), reachingFrom: act.itemIds[0] ?? null }));
        return true;
    }
  };
  // The chat is made once and asks for what the latest render can do.
  const latest = useRef({ perform, afterMoving: () => (props.onAPhone ? props.onClose() : undefined) });
  latest.current = { perform, afterMoving: () => (props.onAPhone ? props.onClose() : undefined) };

  /** A card tapped: on a phone the chat is in the way of the Item, so it closes. */
  const openFromACard = (itemId: string, workspaceId: string) => {
    openIn(itemId, workspaceId);
    if (props.onAPhone) props.onClose();
  };

  return (
    <Opening open={openFromACard}>
      <Assistant
        {...props}
        where={where}
        now={() => ({ today: dayOf(new Date()), timeZone: deviceTimeZone() ?? 'UTC' })}
        signedOut={() => void queryClient.invalidateQueries({ queryKey: meQuery.queryKey })}
        acting={{ perform: (act) => latest.current.perform(act), afterMoving: () => latest.current.afterMoving() }}
      />
    </Opening>
  );
}

function Opening({ open, children }: { open: (itemId: string, workspaceId: string) => void; children: ReactNode }) {
  return <OpensFromCards.Provider value={open}>{children}</OpensFromCards.Provider>;
}
