import { useEffect, useRef, useState } from 'react';
import { uuidv7, itemLabel, type DigestStory, type Item, type StoryRating } from '@cockpit/shared';
import { useSendCommand, whyNotDone } from '../api/queries';
import { useUndo } from '../undo';

/**
 * ✓ and the thumbs on a reading-digest story, on its row and in its form ("Reading digest: thumbs up is the only quick way to mark
 * a story read, and it teaches too much", issue 2501). ✓ is the ordinary Done and teaches nothing; *Really like* marks it done and
 * *Not for me* dismisses it, each with Undo, which also brings back the thumb there was. Pressing the thumb that is on takes it off.
 * Drawn at once (`drawnAhead`).
 */

/** The bar's line, whose title is the part cut short, so what happened reads whole on a phone. */
const said = (item: Item, rest: string) => {
  const title = `“${itemLabel(item)}”`;
  return { what: `${title} ${rest}`, split: { title, rest: ` ${rest}` } };
};

const envelope = (workspaceId: string, itemId: string) => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId });

/** ✓: the Done a row's menu sends, with no ending asked for. */
function useReadStory(workspaceId: string, item: Item, openRunId: string | undefined, onCleared: (() => void) | undefined) {
  const send = useSendCommand();
  const offerToUndo = useUndo();
  return () => {
    onCleared?.();
    const answer = send({ name: 'set_done', payload: { ...envelope(workspaceId, item.id), done: true } });
    answer.catch((failure: unknown) => offerToUndo({ what: `“${itemLabel(item)}” was not marked done. ${whyNotDone(failure)}` }));
    offerToUndo({
      ...said(item, 'marked done'),
      unlessRefused: answer,
      undo: () =>
        send({
          name: 'set_done',
          payload: { ...envelope(workspaceId, item.id), done: false, ...(item.stageId && { stageId: item.stageId }), ...(openRunId && { reopensRunId: openRunId }) },
        }),
    });
  };
}

/** A thumb, settled by the one command (`rate_story`). */
function useRateStory(workspaceId: string, item: Item, story: Pick<DigestStory, 'rating'>, openRunId: string | undefined, onCleared: (() => void) | undefined) {
  const send = useSendCommand();
  const offerToUndo = useUndo();
  return (pressed: StoryRating) => {
    const was = story.rating;
    const rating: StoryRating | null = was === pressed ? null : pressed;
    const rate = (more: { rating: StoryRating | null; bringsBack?: true; reopens?: boolean; stageId?: string; reopensRunId?: string }) =>
      send({ name: 'rate_story', payload: { ...envelope(workspaceId, item.id), ...more } });
    if (rating !== null) onCleared?.();
    const answer = rate({ rating });
    const refused = (what: string) =>
      answer.catch((failure: unknown) => offerToUndo({ what: `“${itemLabel(item)}” ${what}. ${whyNotDone(failure)}` }));
    if (rating === null) {
      refused('kept its thumb');
      return;
    }
    refused(rating === 'up' ? 'was not liked' : 'was not dismissed');
    // Both end the Item's open run, as any Done or dismissal does; the Undo names it, to have it back.
    const run = openRunId && { reopensRunId: openRunId };
    offerToUndo({
      ...said(item, rating === 'up' ? 'really liked' : 'dismissed'),
      unlessRefused: answer,
      // The thumb it had, and the Item back with it: one change, as the press was. An up on a finished Item left it finished.
      undo: () =>
        rate(
          rating === 'down'
            ? { rating: was, bringsBack: true, ...run }
            : { rating: was, reopens: !item.completedAt, ...(!item.completedAt && { ...(item.stageId && { stageId: item.stageId }), ...run }) },
        ),
    });
  };
}

const CHECK = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

const THUMB = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 10v11H3V10z" />
    <path d="M7 10l4-8a3 3 0 0 1 3 3v4h5.5a2 2 0 0 1 2 2.3l-1.3 7.5a2 2 0 0 1-2 1.7H7" />
  </svg>
);

const BUTTON = 'flex shrink-0 items-center justify-center rounded-md border disabled:opacity-50';
const ON_A_ROW = 'h-7 w-[30px] [&_svg]:size-3.5';
const IN_THE_FORM = 'h-10 gap-[7px] px-3 max-[399px]:px-2 text-sm whitespace-nowrap [&_svg]:size-4';
const ON = 'border-accent bg-accent text-on-accent';
const OFF = 'border-shade/20 bg-transparent enabled:hover:bg-accent-tint enabled:hover:text-accent-deep';

interface Props {
  workspaceId: string;
  item: Item;
  story: DigestStory;
  /** What closes the form once a press has cleared the story. */
  onCleared?: () => void;
  openRunId?: string | undefined;
  /** The form's buttons carry words and *Really like*; a row's are icons, without it. */
  inTheForm?: boolean;
  /** While several rows are picked, a row's buttons do nothing; the form's wait while closing it would lose something. */
  disabled?: boolean | undefined;
  /** What a press waits for before it does anything: false and it does nothing, `null` and there is nothing to wait for. */
  settles?: (() => Promise<boolean> | null) | undefined;
  /** Why the form's buttons wait, said beside them. */
  waitsFor?: string | undefined;
}

/** The buttons. Not part of the row's own click: a press here neither picks the row nor opens its form. */
export function StoryButtons({ workspaceId, item, story, onCleared, openRunId, inTheForm = false, disabled, settles, waitsFor }: Props) {
  const [waiting, setWaiting] = useState(false);
  const here = useRef(true);
  const now = useRef({ settles, disabled });
  now.current = { settles, disabled };
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // A form left while a press waited has nothing to close: another Item's may be open by then.
  const cleared = onCleared && (() => here.current && onCleared());
  const read = useReadStory(workspaceId, item, openRunId, cleared);
  const rate = useRateStory(workspaceId, item, story, openRunId, cleared);
  const afterSettling = async (press: () => void) => {
    let settled = settles?.();
    if (!settled) return press();
    setWaiting(true);
    let landed = true;
    // Asked again until nothing is under way, since the boxes take typing meanwhile.
    while (settled && landed && here.current) {
      landed = await settled;
      if (landed && here.current) settled = now.current.settles?.();
    }
    setWaiting(false);
    // Left meanwhile, the press still counts; still open on a refusal or on something not saved, it does nothing and the form says why.
    if (!here.current || (landed && !now.current.disabled)) press();
  };
  const button = (label: string, icon: React.ReactNode, press: () => void, pressed?: boolean) => (
    <button
      type="button"
      aria-label={inTheForm ? undefined : label}
      title={inTheForm ? undefined : label}
      aria-pressed={pressed}
      disabled={disabled || waiting}
      onClick={(event) => {
        event.stopPropagation();
        void afterSettling(press);
      }}
      className={`${BUTTON} ${inTheForm ? IN_THE_FORM : ON_A_ROW} ${pressed ? ON : `${OFF} ${inTheForm ? 'text-ink' : 'text-ink-soft'}`}`}
    >
      {icon}
      {inTheForm && label}
    </button>
  );
  return (
    <span data-story-buttons className={`flex shrink-0 items-center self-center ${inTheForm ? 'flex-wrap gap-2' : 'gap-1'}`}>
      {!item.completedAt && button('Read', CHECK, read)}
      {inTheForm && button('Really like', THUMB, () => rate('up'), story.rating === 'up')}
      {button('Not for me', <span className="flex rotate-180">{THUMB}</span>, () => rate('down'), story.rating === 'down')}
      {waitsFor && <span className="text-sm text-ink-soft">{waitsFor}</span>}
    </span>
  );
}
