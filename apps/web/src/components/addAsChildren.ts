import { itemLabel, uuidv7, workspaceIsDecided, type FiledHow, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from '../api/queries';
import { fetchedChunk } from '../filing';
import { leavesOfAPick, planPuttingInside, wasBeforeLeaving, type PickedIn } from '../nesting';
import type { Undoable } from '../undo';
import { unfoldAll, unfoldedNow } from '../unfoldedParents';
import { afterAsking } from '../stageQuestion';
import { andTheirStages, lossesOf, stageLossLine } from '../stageLoss';
// What these send is drawn ahead by it (`ChildrenDrawn`, drawnAhead.ts).
import '../childrenDrawnAhead';

/**
 * Puts the chosen Items inside the parent picked, **moving them** ("Panels: Items put inside a parent stay where
 * they were", issue 1876): the change a drop onto a row sends, with the leaves worked out here from where they were
 * picked, and its Undo, which files them back where they were. One already inside that parent with nothing to leave
 * stays, and Undo leaves it there. Fetched with the first put, so none of it is in the initial bundle.
 *
 * `how` is how a first filing out of the Inbox was made ("Inbox filing suggestions: a match can't tell a taken suggestion from your own choice", issue 2108),
 * absent where this is not one of the ways it records.
 */
export function addAsChildren(
  d: {
    workspaceId: string;
    send: (change: CommandArgs) => Promise<unknown>;
    latest: (workspaceId: string) => Promise<WorkspaceSnapshot>;
    offerToUndo: (change: Undoable) => void;
    data: Pick<WorkspaceSnapshot, 'children' | 'filings' | 'panels' | 'items' | 'stageLists'>;
    where: PickedIn;
    /** That what it clears was already said, in a menu that carried the line (the drop menu's *Child of*), so it is not asked again. */
    stageAsked?: boolean;
  },
  chosen: readonly Item[],
  parent: Item,
  how?: FiledHow,
): void {
  const rows = d.data.children ?? [];
  const carried = chosen.map((item) => item.id);
  const leaves = leavesOfAPick({ carried, target: parent.id, rows, filings: d.data.filings, panels: d.data.panels, where: d.where, unfolded: unfoldedNow() });
  const batches = planPuttingInside({ carried, target: parent.id, rows, leaves });
  if (batches.length === 0) return;
  const arriving = chosen.filter((item) => batches.some((batch) => batch.childIds.includes(item.id)));
  // Put inside a parent a stage is cleared: said first, and set again by Undo ("One flow per Item", issue 1993).
  const losses = lossesOf(d.data, arriving.map((item) => item.id), { kind: 'inside', parent: itemLabel(parent) });
  afterAsking(d.stageAsked ? null : stageLossLine(losses, { kind: 'inside', parent: itemLabel(parent) }), () => putInside());
  function putInside() {
  const sent = batches.map((batch) =>
    d.send({
      name: 'put_inside',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId: d.workspaceId,
        parentId: parent.id,
        childIds: batch.childIds,
        order: batch.order,
        leaves: batch.leaves,
        ...(how ? { how } : {}),
      },
    }),
  );
  const answer = Promise.all(sent);
  unfoldAll([parent.id]);
  // **No way back once one belonged to no Workspace**: going inside settles it
  // in this one, and taking it out leaves it in this Inbox alone, not in every
  // Workspace's, as a move withholds its Undo for the same reason.
  const decides = arriving.some((item) => !workspaceIsDecided(item));
  if (!decides) void import('../puttingBack').catch(() => {});
  const was = batches.map((batch) =>
    wasBeforeLeaving({ target: parent.id, arrived: batch.arrived, leaves: batch.leaves, rows, filings: d.data.filings }),
  );
  d.offerToUndo({
    what:
      arriving.length === 1
        ? `“${itemLabel(arriving[0]!)}” added to ${itemLabel(parent)}`
        : `${arriving.length} Items added to ${itemLabel(parent)}`,
    unlessRefused: answer,
    ...(decides
      ? {}
      : {
          undo: andTheirStages(
            async () => {
              const { putBackFromARowDrop } = await fetchedChunk(() => import('../puttingBack'));
              for (const one of was) await putBackFromARowDrop({ workspaceId: d.workspaceId, send: d.send, latest: d.latest }, one);
            },
            d.send,
            d.workspaceId,
            losses,
          ),
        }),
  });
  }
}
