import { itemLabel, uuidv7, type Item } from '@cockpit/shared';
import type { CommandArgs } from './api/queries';
import type { Undoable } from './undo';
import { putCardsBackAfter } from './whiteboardQuestion';

/**
 * Taking a child out of its parent: the menu's *Take out of…* (`HeldRows`) and a drag out onto the Inbox's rows
 * ("Drag to nest in Panels and the Inbox", issue 1859), one change for both. It leaves the parent alone and the Item
 * wherever else it is, which is the Inbox where it has no other home. Fetched with the first of them rather than
 * carried in the initial bundle.
 */
export function takeOutOffering(
  d: { workspaceId: string; send: (change: CommandArgs) => Promise<unknown>; offerToUndo: (change: Undoable) => void },
  /** The parent, or its id where the copy no longer holds it. */
  parent: Item | string,
  item: Item,
): Promise<unknown> {
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId });
  const parentId = typeof parent === 'string' ? parent : parent.id;
  const answer = d.send({ name: 'remove_child', payload: { ...envelope(), parentId, childId: item.id } });
  d.offerToUndo({
    what: `“${itemLabel(item)}” taken out of ${typeof parent === 'string' ? 'its parent' : itemLabel(parent)}`,
    unlessRefused: answer,
    // Then any cards *Take off both* took with it, as it went to the Inbox.
    undo: putCardsBackAfter(d.send, d.workspaceId, [answer], () =>
      d.send({ name: 'add_children', payload: { ...envelope(), parentId, childIds: [item.id] } }),
    ),
  });
  return answer;
}
