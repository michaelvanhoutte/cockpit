import { useQueries } from '@tanstack/react-query';
import { secondListRefusal, type FlowPanel } from '@cockpit/shared';
import { snapshotQuery } from './api/queries';

/**
 * Why the Panels chosen to file a note or a repeat on cannot all be had ("One
 * flow per Item: dropping an Item on another stage list can't say why Add isn't
 * offered", issue 1994): two of them follow different stage lists, and an Item is
 * on one board with stages only. Null where they can, or where a Panel's list is
 * not read yet, which the server's own refusal then covers. Read from the
 * Workspaces' snapshots the screen holds, and only once two are chosen.
 */
export function useFilingConflict(filed: readonly { panelId: string; workspaceId: string }[]): string | null {
  const several = filed.length > 1;
  const workspaceIds = [...new Set(filed.map((one) => one.workspaceId))];
  const reads = useQueries({ queries: workspaceIds.map((id) => ({ ...snapshotQuery(id), enabled: several })) });
  if (!several) return null;
  const panels: FlowPanel[] = filed.flatMap((one) => {
    const panel = reads[workspaceIds.indexOf(one.workspaceId)]?.data?.panels.find((held) => held.id === one.panelId);
    return panel ? [{ id: panel.id, name: panel.name, kind: panel.kind, stageListId: panel.stageListId ?? null }] : [];
  });
  return secondListRefusal('', [], panels);
}
