import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { StageList } from '@cockpit/shared/stages';
import { drawInChunkWith, type Drawn } from './drawnAhead';

/**
 * A Panel's stages drawn the moment Panel settings is saved ("Board view: a
 * Panel has no stages of its own", issue 1894), as the server will store them:
 * none, a list of its own written whole over the one of that id (a stage it
 * leaves out kept and marked deleted), or the list another Panel names. In
 * Panel settings' chunk, which registers it when fetched (`drawInChunkWith`);
 * nothing sends this change before then.
 */
export function stagesDrawnAhead(snapshot: WorkspaceSnapshot, change: Drawn): WorkspaceSnapshot {
  if (change.name !== 'set_panel_stages' || change.payload.workspaceId !== snapshot.workspace.id) return snapshot;
  const { panelId, stages } = change.payload;
  const lists = snapshot.stageLists ?? [];
  let stageListId: string | null = null;
  let stageLists = lists;
  if (stages.use === 'same') {
    stageListId = snapshot.panels.find((panel) => panel.id === stages.panelId)?.stageListId ?? null;
  } else if (stages.use === 'own') {
    stageListId = stages.listId;
    const held = lists.find((list) => list.id === stages.listId);
    const kept = new Set(stages.stages.map((stage) => stage.id));
    const list: StageList = {
      id: stages.listId,
      stages: [
        ...stages.stages.map(({ id, name }) => ({ id, name: name.trim(), deleted: false })),
        ...(held?.stages ?? []).filter((stage) => !kept.has(stage.id)).map((stage) => ({ ...stage, deleted: true })),
      ],
    };
    stageLists = held ? lists.map((one) => (one === held ? list : one)) : [...lists, list];
  }
  return {
    ...snapshot,
    stageLists,
    panels: snapshot.panels.map((panel) => (panel.id === panelId ? { ...panel, stageListId } : panel)),
  };
}

drawInChunkWith(stagesDrawnAhead);
