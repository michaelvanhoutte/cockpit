import type { Item } from '@cockpit/shared';
import { useSplitting, splitUnavailableFor } from './useSplitting';
import { useSnapshot } from '../api/useSnapshot';

/**
 * *Split…* on an Item's form ("Brainstorming: a note holding several ideas
 * can't be taken apart", issue 1828): on the fields line at a desk and among the
 * chips of a phone's page while editing, under the words it takes apart on a
 * read-only phone page or one whose chips could not load. In a chunk of its own fetched with the form, so none of
 * it is in the initial bundle.
 *
 * Disabled while what is typed is not yet written: it is not what the window
 * would read. The form is closed once the Item is split, as it holds the words
 * from before.
 */
export default function ItemFormSplit({
  workspaceId,
  item,
  unwritten,
  onSplit,
  buttonClass,
  onTheLine = false,
  disabled = false,
}: {
  workspaceId: string;
  item: Item;
  unwritten: boolean;
  onSplit: () => void;
  buttonClass: string;
  /** Drawn among the fields' own buttons, not on a row of its own under the description. */
  onTheLine?: boolean;
  /** A save is in flight, as + Attach is told. */
  disabled?: boolean;
}) {
  const splitting = useSplitting(workspaceId);
  const { data } = useSnapshot(workspaceId);
  const nothingToSplit = splitUnavailableFor(data, item);
  const button = (
      <button
        type="button"
        disabled={unwritten || disabled || nothingToSplit !== undefined}
        title={unwritten ? 'Save your changes first' : nothingToSplit}
        onClick={(event) => splitting.split(item.id, event.currentTarget, onSplit)}
        className={buttonClass}
      >
        Split…
      </button>
  );
  return onTheLine ? (
    <>
      {button}
      {splitting.dialog}
    </>
  ) : (
    <div className="flex shrink-0 justify-end pt-1">
      {button}
      {splitting.dialog}
    </div>
  );
}
