import { Suspense, lazy, useState } from 'react';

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
