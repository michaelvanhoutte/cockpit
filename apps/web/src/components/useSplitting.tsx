import { Suspense, lazy, useState } from 'react';
import { NOTHING_TO_SPLIT, additionsOf, hasSomethingToSplit, type Item, type WorkspaceSnapshot } from '@cockpit/shared';

/** Fetched only once *Split…* is asked, as the other windows opened from a row are: the window holds drag and drop and the proposal's request. */
const SplitDialog = lazy(() => import('./SplitDialog'));

/**
 * *Split…* from a row's menu, the whiteboard or an Item's form ("Brainstorming: a note holding several ideas can't be
 * taken apart", issue 1828): the Item as blocks to take apart, in the window this draws.
 */
export function useSplitting(workspaceId: string) {
  const [asking, setAsking] = useState<{ itemId: string; from?: HTMLElement | null | undefined; onSplit?: (() => void) | undefined } | null>(null);

  const dialog = asking && (
    <Suspense fallback={null}>
      <SplitDialog workspaceId={workspaceId} itemId={asking.itemId} returnFocusTo={asking.from} onClose={() => setAsking(null)} onSplit={asking.onSplit} />
    </Suspense>
  );

  return {
    /** *Split…* for this Item, from its row's menu or its form; the menu button it was asked from gets the focus back. */
    split: (itemId: string, from?: HTMLElement | null, onSplit?: () => void) => setAsking({ itemId, from, onSplit }),
    dialog,
  };
}

/**
 * Why *Split…* cannot be chosen on this Item, or nothing where it can: read from
 * the tab's held copy of the Workspace, so no request is made to know it
 * ("Split: a note that is one list can't be cut line by line", issue 2117).
 */
export function splitUnavailableFor(
  data: Pick<WorkspaceSnapshot, 'additions' | 'attachments'> | undefined,
  item: Pick<Item, 'id' | 'description'>,
): string | undefined {
  // Without the copy nothing is known: offered, as the window then reads it itself.
  if (!data) return undefined;
  const files = (data.attachments ?? []).filter((file) => file.itemId === item.id);
  return hasSomethingToSplit(item, additionsOf(data.additions, item.id), files) ? undefined : NOTHING_TO_SPLIT;
}
