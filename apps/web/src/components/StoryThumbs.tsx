import { uuidv7, itemLabel, type DigestStory, type Item, type StoryRating } from '@cockpit/shared';
import { useSendCommand, whyNotDone } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { useUndo } from '../undo';

/**
 * The two thumbs on a reading-digest story, on its row and in its form ("Reading digest: a story does not show its article or
 * newsletters and teaches nothing…", issue 2447). Up says it was interesting; down says it was not and dismisses the Item, with Undo.
 * Pressing the thumb that is on takes it off. Drawn at once (`drawnAhead`), settled by the one command (`rate_story`).
 */
export function useRateStory(workspaceId: string, item: Pick<Item, 'id' | 'title'>, story: Pick<DigestStory, 'rating'>, onDismissed?: () => void) {
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const { data } = useSnapshot(workspaceId);
  return (pressed: StoryRating) => {
    const was = story.rating;
    const rating: StoryRating | null = was === pressed ? null : pressed;
    // A down ends the Item's open run, as any dismissal does; the Undo names it, to have it back.
    const endedRunId = rating === 'down' ? data?.agentRuns?.find((run) => run.itemId === item.id)?.id : undefined;
    if (rating === 'down') onDismissed?.();
    const answer = send({
      name: 'rate_story',
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, rating },
    });
    if (rating !== 'down') {
      answer.catch((failure: unknown) => offerToUndo({ what: `“${itemLabel(item)}” kept its thumb. ${whyNotDone(failure)}` }));
      return;
    }
    answer.catch((failure: unknown) => offerToUndo({ what: `“${itemLabel(item)}” was not dismissed. ${whyNotDone(failure)}` }));
    offerToUndo({
      what: `“${itemLabel(item)}” dismissed`,
      unlessRefused: answer,
      // The thumb it had, and the Item back with it: one change, as the down was.
      undo: () =>
        send({
          name: 'rate_story',
          payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, rating: was, bringsBack: true, ...(endedRunId && { reopensRunId: endedRunId }) },
        }),
    });
  };
}

const THUMB = (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 10v11H3V10z" />
    <path d="M7 10l4-8a3 3 0 0 1 3 3v4h5.5a2 2 0 0 1 2 2.3l-1.3 7.5a2 2 0 0 1-2 1.7H7" />
  </svg>
);

const BUTTON = 'flex h-7 w-[30px] shrink-0 items-center justify-center rounded-md border';
const ON = 'border-accent bg-accent text-on-accent';
const OFF = 'border-shade/20 bg-transparent text-ink-soft hover:bg-accent-tint hover:text-accent-deep';

/** The two buttons. Not part of the row's own click: a press here neither picks the row nor opens its form. */
export function StoryThumbs({ workspaceId, item, story, onDismissed }: { workspaceId: string; item: Item; story: DigestStory; onDismissed?: () => void }) {
  const rate = useRateStory(workspaceId, item, story, onDismissed);
  return (
    <span data-story-thumbs className="flex shrink-0 items-center gap-1 self-center">
      <button
        type="button"
        aria-label="Interesting"
        title="Interesting"
        aria-pressed={story.rating === 'up'}
        onClick={(event) => {
          event.stopPropagation();
          rate('up');
        }}
        className={`${BUTTON} ${story.rating === 'up' ? ON : OFF}`}
      >
        {THUMB}
      </button>
      <button
        type="button"
        aria-label="Not interesting, dismiss"
        title="Not interesting, dismiss"
        aria-pressed={story.rating === 'down'}
        onClick={(event) => {
          event.stopPropagation();
          rate('down');
        }}
        className={`${BUTTON} ${story.rating === 'down' ? ON : OFF}`}
      >
        <span className="flex rotate-180">{THUMB}</span>
      </button>
    </span>
  );
}
