import { uuidv7, type CommandPayload } from '@cockpit/shared';

/**
 * The cards *Move to… Inbox* takes off ("Whiteboard Panels: placing an Item on
 * one files nothing…", issue 2281): **a card files its Item**, so sending an Item
 * to the Inbox takes every card off, unasked, and its Undo puts them back. The
 * server takes them in the move's own transaction; the cards a move took are put
 * on its answer from the held copy (`sendChange`, `api/queries.ts`), for the Undo
 * to name.
 */

/** The cards a change took off with it, where its answer names them; of each, for a list of answers. */
export function cardsTakenOffBy(answer: unknown): string[] {
  if (Array.isArray(answer)) return answer.flatMap(cardsTakenOffBy);
  return answer && typeof answer === 'object' && 'cardsTakenOff' in answer && Array.isArray(answer.cardsTakenOff)
    ? (answer.cardsTakenOff as string[])
    : [];
}

/**
 * The Undo of a change that may have taken cards off with it: its own inverse,
 * then those cards put back where they were, behind it in the queue.
 */
export function putCardsBackAfter(
  send: SendsCardsBack,
  workspaceId: string,
  answers: readonly Promise<unknown>[],
  inverse: () => Promise<unknown>,
): () => Promise<unknown> {
  return async () => {
    // The inverse at once, as it always went; the cards behind it once the change has said which it took.
    const undone = inverse();
    const taken = (await Promise.allSettled(answers)).flatMap((one) => (one.status === 'fulfilled' ? cardsTakenOffBy(one.value) : []));
    if (taken.length === 0) return undone;
    // Behind every change the inverse sends, some of which it makes only after a read.
    const [inverted] = await Promise.allSettled([undone]);
    await putCardsBack(send, workspaceId, taken);
    if (inverted.status === 'rejected') throw inverted.reason;
    return inverted.value;
  };
}

/**
 * The Undo of a move off a whiteboard: the cards it took put back first, then its own inverse. In that order because the Item may
 * have lived by those cards alone, and an inverse sent first would see it on no place and send it to the Inbox, where it would
 * show until the cards came back. The cards are put back once the move has said which it took, behind it in the queue.
 */
export function putCardsBackBefore(
  send: SendsCardsBack,
  workspaceId: string,
  answers: readonly Promise<unknown>[],
  inverse: () => Promise<unknown>,
): () => Promise<unknown> {
  return async () => {
    const taken = (await Promise.allSettled(answers)).flatMap((one) => (one.status === 'fulfilled' ? cardsTakenOffBy(one.value) : []));
    // Its own inverse runs whether or not the cards came back, and the put-back's refusal is thrown after it.
    const [backed] = await Promise.allSettled([taken.length > 0 ? putCardsBack(send, workspaceId, taken) : Promise.resolve()]);
    const undone = await inverse();
    if (backed.status === 'rejected') throw backed.reason;
    return undone;
  };
}

/** Cards taken off brought back, a hundred to a change: `CARDS_PUT_BACK_AT_ONCE`, not imported so the initial bundle carries none of the board's module. */
export function putCardsBack(send: SendsCardsBack, workspaceId: string, cardIds: readonly string[]): Promise<unknown> {
  const back = [];
  for (let at = 0; at < cardIds.length; at += 100) {
    back.push(send({ name: 'put_cards_back', payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, cardIds: cardIds.slice(at, at + 100) } }));
  }
  return Promise.all(back);
}

type SendsCardsBack = (args: { name: 'put_cards_back'; payload: CommandPayload<'put_cards_back'> }) => Promise<unknown>;
