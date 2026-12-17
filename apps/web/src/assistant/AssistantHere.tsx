import { useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dayOf } from '@cockpit/shared';
import { ASSISTANT_PICKED_LIMIT, type AssistantWhere } from '@cockpit/shared/assistant';
import { meQuery, snapshotQuery } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { deviceTimeZone } from '../deviceTimeZone';
import { useItemForm } from '../itemForm';
import { dashboardScope, inboxScope, useSelection } from '../selection';
import { Assistant } from './Assistant';

export interface AssistantProps {
  userId: string;
  userName: string | undefined;
  /** It was opened just now rather than found open by a reload, so it takes the keyboard. */
  justOpened: boolean;
  onClose: () => void;
}

/** The chat with where you are, which goes with each message: names and ids, and no Item's words. */
export default function AssistantHere(props: AssistantProps) {
  const queryClient = useQueryClient();
  const params = useParams({ strict: false });
  const { data } = useWorkspaces();
  const { openItemId } = useItemForm();
  const onDashboard = useSelection(dashboardScope(params.dashboardId ?? '')).picked;
  const inInbox = useSelection(inboxScope(params.workspaceId ?? '')).picked;
  const { data: snapshot } = useQuery({ ...snapshotQuery(params.workspaceId ?? ''), enabled: Boolean(params.workspaceId) });

  const where: Omit<AssistantWhere, 'today' | 'timeZone'> = {
    workspace: data?.workspaces.find((one) => one.id === params.workspaceId)?.name ?? null,
    dashboard: snapshot?.dashboards.find((one) => one.id === params.dashboardId)?.name ?? null,
    openItemId: openItemId ?? null,
    pickedItemIds: [...(onDashboard.size > 0 ? onDashboard : inInbox)].slice(0, ASSISTANT_PICKED_LIMIT),
  };
  return (
    <Assistant
      {...props}
      where={where}
      now={() => ({ today: dayOf(new Date()), timeZone: deviceTimeZone() ?? 'UTC' })}
      signedOut={() => void queryClient.invalidateQueries({ queryKey: meQuery.queryKey })}
    />
  );
}
