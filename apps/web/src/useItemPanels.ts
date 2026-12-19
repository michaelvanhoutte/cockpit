import { useRef, useState } from 'react';
import { itemLabel, uuidv7, type Filing, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import { useLatestSnapshot, useSendCommand } from './api/queries';
import { PanelNotMade } from './changeQueue';
import { filedOrderOnPanel, ordersForFilingSeveral } from './filing';
import {
  NO_PANEL_EDITS,
  afterAdding,
  afterRemoving,
  hasPanelEdits,
  panelsFiledOn,
  panelsWithEdits,
  type PanelEdits,
  type PanelOn,
} from './itemPanels';
import { useUndo } from './undo';
import { askAboutStages } from './stageQuestion';
import { andTheirStages, lossesOf, stageLossLine } from './stageLoss';
import { putCardsBackAfter } from './cardsPutBack';

/** What Save answers when *Cancel* is pressed on the stage question: kept as it was, with nothing failed. */
const KEPT_FOR_ITS_STAGE = 'Kept as it was: it keeps its stage.';

const failureOf = (error: unknown) =>
  error instanceof Error ? error.message : 'That did not reach the server. Try again.';

/**
 * The Item form's *On panels* field ("List and change an Item's Panels in its
 * form, in place of Shown on", issue 1106): the Panels shown, and the changes to
 * them, with the commands **Move to…** and the row's menu send - one per change.
 *
 * **The form's own timing.** Docked, each change is written at once and offered
 * back with Undo. Otherwise it is held, and `save` sends it after the fields, one
 * change at a time: a refusal partway leaves the earlier ones applied and says
 * which one failed. Each is built on the Panel as it stands by then, since an
 * order has to name what the Panel holds.
 */
export function useItemPanels({
  item,
  workspaceId,
  data,
  docked,
}: {
  item: Item | undefined;
  workspaceId: string;
  data: WorkspaceSnapshot | undefined;
  docked: boolean;
}) {
  const send = useSendCommand();
  const latestSnapshot = useLatestSnapshot();
  const offerToUndo = useUndo();
  const [edits, setEdits] = useState<PanelEdits>(NO_PANEL_EDITS);
  const editsRef = useRef(edits);
  const change = (next: (was: PanelEdits) => PanelEdits) => {
    editsRef.current = next(editsRef.current);
    setEdits(editsRef.current);
  };
  /** Why the last change was refused, said beside the field and gone with the next attempt. */
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Docked changes run one after another, each reading the Panel as the one before left it. */
  const inTurn = useRef<Promise<void>>(Promise.resolve());

  const itemId = item?.id ?? '';
  const held = item ? panelsFiledOn(itemId, data?.filings ?? [], data?.panels ?? [], data?.whiteboards?.cards) : [];
  const shown = panelsWithEdits(held, edits);
  const heldRef = useRef(held);
  heldRef.current = held;

  const envelope = () => ({
    commandId: uuidv7(),
    issuedAt: new Date().toISOString(),
    workspaceId,
    itemId,
  });

  /**
   * Hands the queue the Item's filing on one more Panel, leaving the others
   * alone, and answers its answer - or null where it is on that Panel already
   * and nothing was sent. **Built on the screen's copy, with no read first**
   * (`useLatestSnapshot`), so it joins the queue in the same breath as the click.
   */
  const startFileOn = async (one: PanelOn): Promise<{ answer: Promise<unknown> } | null> => {
    const filings = (await latestSnapshot(workspaceId)).filings;
    if (filings.some((filing) => filing.itemId === itemId && filing.panelId === one.panelId)) return null;
    const [order] = ordersForFilingSeveral(filedOrderOnPanel(filings, one.panelId), [itemId]);
    const answer = send({ name: 'add_item_to_panel', payload: { ...envelope(), panelId: one.panelId, order: order!, how: 'chosen' } });
    return { answer };
  };

  /** Files the Item on one more Panel and waits for the server. Answers whether it sent anything. */
  const fileOn = async (one: PanelOn): Promise<boolean> => {
    const sent = await startFileOn(one);
    if (!sent) return false;
    await sent.answer;
    return true;
  };

  /**
   * Hands the queue the Item's removal from one Panel, answering its answer and
   * the order the Panel was in - or null where the Item was not on it.
   *
   * **One the Workspace's read leaves out, finished more than a day ago, is
   * filed in `data` alone**, which holds the finished Items beside that read
   * ("Open a Workspace without its finished Items", issue 1435): its own filing
   * is taken from there, so it is taken off and Undo names it again.
   */
  const startTakeOff = async (panelId: string): Promise<{ answer: Promise<unknown>; before: string[] | null } | null> => {
    const latest = await latestSnapshot(workspaceId);
    // A whiteboard files the Item by a card, which only the take-off's own answer can put back (`putCardsBackAfter`).
    if ((latest.whiteboards?.cards ?? []).some((card) => card.itemId === itemId && card.panelId === panelId)) {
      return { answer: send({ name: 'remove_item_from_panel', payload: { ...envelope(), panelId } }), before: null };
    }
    const isThisOne = (filing: Filing) => filing.itemId === itemId && filing.panelId === panelId;
    const filings = latest.items.some((one) => one.id === itemId) ? latest.filings : [...latest.filings, ...(data?.filings ?? []).filter(isThisOne)];
    if (!filings.some(isThisOne)) return null;
    return {
      answer: send({ name: 'remove_item_from_panel', payload: { ...envelope(), panelId } }),
      before: filedOrderOnPanel(filings, panelId),
    };
  };

  /** Takes the Item off one Panel and waits for the server. */
  const takeOff = async (panelId: string): Promise<'done' | 'declined'> => {
    // Asked before it is sent, where it takes the stage off the Item's last Panel of its list ("One flow per Item", issue 1993).
    if (!(await keepsGoing(panelId))) return 'declined';
    await (await startTakeOff(panelId))?.answer;
    return 'done';
  };

  /** What taking the Item off this Panel clears, as the screen holds it now. */
  const stagesLeft = async (panelId: string) =>
    lossesOf(await latestSnapshot(workspaceId), [itemId], { kind: 'filing', leaves: [panelId] });
  /** Whether to go on: yes where the stage is kept, else as the person answers *Continue* or *Cancel*. */
  const keepsGoing = async (panelId: string): Promise<boolean> => {
    const line = stageLossLine(await stagesLeft(panelId), { kind: 'leaves' });
    return line === null || askAboutStages(line);
  };

  const putOn = (panelId: string, order: string[]) =>
    send({ name: 'add_item_to_panel', payload: { ...envelope(), panelId, order, how: 'chosen' } });
  const putOff = (panelId: string) =>
    send({ name: 'remove_item_from_panel', payload: { ...envelope(), panelId } });

  /**
   * Docked, a chip is written at the click and offered back with Undo before the
   * server has answered; a refusal puts the chip back and says why under the field.
   */
  const writeAdd = async (one: PanelOn) => {
    if (!item) return;
    setRefusal(null);
    // A Panel made for this and refused has said so itself, in the undo bar, and taken the chip with it.
    const failed = (error: unknown) =>
      error instanceof PanelNotMade ? undefined : setRefusal(`It was not filed on “${one.name}”. ${failureOf(error)}`);
    let sent: Awaited<ReturnType<typeof startFileOn>>;
    try {
      sent = await startFileOn(one);
    } catch (error) {
      failed(error);
      return;
    }
    if (!sent) return;
    offerToUndo({ what: `“${itemLabel(item)}” added to ${one.name}`, unlessRefused: sent.answer, undo: () => putOff(one.panelId) });
    sent.answer.catch(failed);
  };

  const writeRemove = async (one: PanelOn) => {
    if (!item) return;
    setRefusal(null);
    // A Panel it leaves with its stage is asked about first; *Cancel* leaves the chip where it is.
    if (!(await keepsGoing(one.panelId))) return;
    const lost = await stagesLeft(one.panelId);
    const failed = (error: unknown) => setRefusal(`It was not taken off “${one.name}”. ${failureOf(error)}`);
    let sent: Awaited<ReturnType<typeof startTakeOff>>;
    try {
      sent = await startTakeOff(one.panelId);
    } catch (error) {
      failed(error);
      return;
    }
    if (!sent) return;
    const { before } = sent;
    // Back on in the order the Panel was in, which still names it: read before it was taken off.
    offerToUndo({
      what: `“${itemLabel(item)}” removed from ${one.name}`,
      unlessRefused: sent.answer,
      undo: andTheirStages(putCardsBackAfter(send, workspaceId, [sent.answer], () => (before ? putOn(one.panelId, before) : Promise.resolve())), send, workspaceId, lost),
    });
    sent.answer.catch(failed);
  };

  /**
   * Docked changes are built one after another, each on the Panel as the one
   * before left it - and **not answered one after another**: the chain waits for
   * a change to join the queue, never for the server, so a second ✕ does not wait
   * on the first.
   */
  const inTurnDo = (work: () => Promise<void>) => {
    inTurn.current = inTurn.current.then(work).catch(() => undefined);
  };

  return {
    /** The Panels the field lists. */
    shown,
    /** That something is held for Save to send. */
    pending: hasPanelEdits(edits),
    /** The same, read now rather than as of the last render. */
    pendingNow: () => hasPanelEdits(editsRef.current),
    refusal,
    /** Gives up what is held for Save, leaving the Panels as the Item has them. */
    discard: () => {
      change(() => NO_PANEL_EDITS);
      setRefusal(null);
    },
    /** `made` is the answer to a Panel made a moment ago for this, where one was (`FileOnOption`). */
    add: (one: PanelOn, made?: Promise<unknown>) => {
      // A removal still held (a refused one, from before the form was docked) is just put back.
      if (docked && !editsRef.current.removed.includes(one.panelId)) inTurnDo(() => writeAdd(one));
      else {
        change((was) => afterAdding(was, heldRef.current, one));
        // Held for Save, there is no filing in the queue to be sent back with a Panel that was refused: the chip goes.
        made?.catch(() => change((was) => afterRemoving(was, heldRef.current, one.panelId)));
      }
    },
    remove: (panelId: string) => {
      const one = shown.find((there) => there.panelId === panelId);
      if (!one) return;
      // An addition still held (one the Dock switch could not send) was never filed: dropping it is all there is to write.
      if (docked && !editsRef.current.added.some((there) => there.panelId === panelId)) inTurnDo(() => writeRemove(one));
      else change((was) => afterRemoving(was, heldRef.current, panelId));
    },
    /**
     * Sends what is held, the filings before the removals so that swapping one
     * Panel for another never passes through the Inbox. Answers null where all
     * of it landed, else what failed; what landed stays applied and is no
     * longer held.
     */
    save: async (): Promise<string | null> => {
      setRefusal(null);
      for (const one of [...editsRef.current.added]) {
        try {
          await fileOn(one);
        } catch (error) {
          const why = `It was not filed on “${one.name}”. ${failureOf(error)}`;
          setRefusal(why);
          return why;
        }
        change((was) => ({ ...was, added: was.added.filter((there) => there.panelId !== one.panelId) }));
      }
      for (const panelId of [...editsRef.current.removed]) {
        try {
          // *Cancel* is the person's answer, not a failure: nothing more is sent, and this removal stays held.
          if ((await takeOff(panelId)) === 'declined') {
            setRefusal(KEPT_FOR_ITS_STAGE);
            return KEPT_FOR_ITS_STAGE;
          }
        } catch (error) {
          const name = heldRef.current.find((one) => one.panelId === panelId)?.name ?? 'a Panel';
          const why = `It was not taken off “${name}”. ${failureOf(error)}`;
          setRefusal(why);
          return why;
        }
        change((was) => ({ ...was, removed: was.removed.filter((id) => id !== panelId) }));
      }
      return null;
    },
  };
}
