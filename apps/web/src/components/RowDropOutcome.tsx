import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { itemLabel } from '@cockpit/shared';
import { useSendCommand, useLatestSnapshot } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { performRowDrop, settleRowDrop, type Asking, type LetGo, type RowDropDeps } from '../rowDrop';
import { CANT_MERGE_SO_MANY, MERGED_AT_ONCE, dropMenuFor } from '../rowDropMenu';
import { mergeInto } from '../topFiling';
import { useUndo } from '../undo';
import { afterAsking } from '../stageQuestion';
import { DropMenu, type DropAnswer } from './DropMenu';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';

/** Asked once a drop between a parent's children asks it, as the question between Panels is. */
const MoveOrAddQuestion = lazy(() => import('./MoveOrAddQuestion'));

/**
 * What one drop onto a row's middle half comes to, once let go ("Drag to nest in
 * Panels and the Inbox", issue 1857): the *Child of* or *Merge into* menu where it
 * is on a row ("Drag to nest: dropping a row on an Item always makes it a child, with no way to merge it instead", issue 2113),
 * nothing sent until one is picked; the move-or-add question or the change itself where it is among a parent's
 * children; and the reason where it is refused. Fetched with the drop rather than
 * carried in the initial bundle, which holds only the drag itself
 * (`useNestingDrop`); mounted afresh for each drop.
 */
export default function RowDropOutcome({ workspaceId, letGo }: { workspaceId: string; letGo: LetGo }) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  const latest = useLatestSnapshot();
  const offerToUndo = useUndo();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Whether the drop menu is open: asked once, closed by an answer, Escape or a press outside, or when nothing is left to offer. */
  const [menuOpen, setMenuOpen] = useState(false);
  const answered = useRef(false);
  const deps: RowDropDeps = { workspaceId, data, send, latest, offerToUndo, setRefusal };
  const settled = useRef(false);
  const onARow = letGo.among === undefined;
  // Read again with every change to the copy: a menu left open while another tab finishes the Item let go on, or what is carried, stops offering it.
  const menu = onARow && menuOpen ? dropMenuFor(data, letGo) : null;

  // Once, as the copy the drop was made over is at hand.
  useEffect(() => {
    if (settled.current || !data) return;
    settled.current = true;
    if (onARow) {
      // Nothing is sent until an entry is picked, whatever key is held.
      if (dropMenuFor(data, letGo)) setMenuOpen(true);
      return;
    }
    const outcome = settleRowDrop(deps, letGo);
    if (!outcome) return;
    if ('refused' in outcome) setRefusal(outcome.refused);
    else if (outcome.plan.answer === 'ask') setAsking(outcome);
    // Shift (move) and Ctrl or Option (add) answer the question already, which still says what a stage costs.
    else afterAsking(outcome.line, () => performRowDrop(deps, outcome, outcome.plan.answer as 'move' | 'add'));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- settled once, with the copy of the moment
  }, [data]);

  // Nothing left to offer: closed, nothing sent.
  useEffect(() => {
    if (menuOpen && !menu) setMenuOpen(false);
  }, [menuOpen, menu]);

  const answer = (picked: DropAnswer | null) => {
    // Once: a second press, or the press outside that follows an entry, sends nothing more.
    if (answered.current) return;
    answered.current = true;
    setMenuOpen(false);
    if (!picked || !menu) return;
    if (picked === 'inside') {
      const outcome = settleRowDrop(deps, letGo);
      if (!outcome) return;
      if ('refused' in outcome) setRefusal(outcome.refused);
      // *Child of* moves it inside, as *Child of an Item* does; the stage it clears was said in the menu.
      else performRowDrop(deps, outcome, 'move');
      return;
    }
    if (menu.carried.length > MERGED_AT_ONCE) {
      setRefusal(CANT_MERGE_SO_MANY);
      return;
    }
    if (!data) return;
    mergeInto(
      {
        workspaceId,
        send,
        latest,
        offerToUndo,
        data,
        readEveryInboxAgain: () => void queryClient.invalidateQueries({ queryKey: ['snapshot'] }),
      },
      menu.target,
      menu.carried,
    );
  };

  return (
    <>
      {refusal && (
        <p role="alert" className="px-4 py-2 text-sm text-over-ink">
          {refusal}
        </p>
      )}
      {menu && <DropMenu at={letGo.at} name={itemLabel(menu.target)} answers={menu.entries} stageLine={menu.stageLine} onAnswer={answer} />}
      {asking && (
        <WhateverTheQuestionDoes onFailure={() => setAsking(null)}>
          <Suspense fallback={null}>
            <MoveOrAddQuestion
              open
              itemTitle={asking.title}
              panelName={asking.label}
              leaves={asking.leaves}
              loses={asking.line}
              {...(asking.several ? { several: asking.several } : {})}
              onMove={() => {
                setAsking(null);
                performRowDrop(deps, asking, 'move');
              }}
              onAdd={() => {
                setAsking(null);
                performRowDrop(deps, asking, 'add');
              }}
              onCancel={() => setAsking(null)}
            />
          </Suspense>
        </WhateverTheQuestionDoes>
      )}
    </>
  );
}
