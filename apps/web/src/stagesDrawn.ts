import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { Stage, StageList } from '@cockpit/shared/stages';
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
  const { panelId, stages, takesOff } = change.payload;
  // The filings it names are off the other Panels, as the store takes them off in the same change.
  const taken = new Set((takesOff ?? []).map((one) => `${one.itemId}|${one.panelId}`));
  const lists = snapshot.stageLists ?? [];
  let stageListId: string | null = null;
  let stageLists = lists;
  if (stages.use === 'same') {
    stageListId = snapshot.panels.find((panel) => panel.id === stages.panelId)?.stageListId ?? null;
  } else if (stages.use === 'own') {
    stageListId = stages.listId;
    const held = lists.find((list) => list.id === stages.listId);
    const drawn = (sent: readonly { id: string; name: string }[], heldRows: readonly Stage[]): Stage[] => {
      const left = new Set(sent.map((one) => one.id));
      return [
        ...sent.map(({ id, name }) => ({ id, name: name.trim(), deleted: false })),
        ...heldRows.filter((one) => !left.has(one.id)).map((one) => ({ ...one, deleted: true })),
      ];
    };
    const list: StageList = {
      id: stages.listId,
      stages: drawn(stages.stages, held?.stages ?? []),
      // Sent without endings, a list's endings stay as they are.
      endings: stages.endings === undefined ? (held?.endings ?? []) : drawn(stages.endings, held?.endings ?? []),
    };
    stageLists = held ? lists.map((one) => (one === held ? list : one)) : [...lists, list];
  }
  return {
    ...snapshot,
    filings: taken.size === 0 ? snapshot.filings : snapshot.filings.filter((filing) => !taken.has(`${filing.itemId}|${filing.panelId}`)),
    stageLists,
    panels: snapshot.panels.map((panel) => (panel.id === panelId ? { ...panel, stageListId } : panel)),
  };
}

drawInChunkWith(stagesDrawnAhead);
