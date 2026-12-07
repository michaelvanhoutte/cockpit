import type { ConnectorHost, MirroredOpenStates, OpenStateWanted } from '@cockpit/connector-sdk';
import { Changed, NotAnswering, OutOfCalls, Refused, mailboxOf, type Mailbox, type OutlookConnectorConfig } from './graph.js';
import { TURN_PAGE_SIZE, flaggedIn } from './conversations.js';
import {
  categoriesIn,
  categoriesWith,
  categoriesWithout,
  COCKPIT_CATEGORY,
  categoryChange,
  conversationIdIn,
  deletedItemsIn,
  flagChange,
  markOf,
  nameKey,
  watchedAmong,
  type Mark,
} from './messages.js';
import { tookIn, watchedNames, watchingOf, type TookOff } from './watching.js';
import type { OutlookState } from './sync.js';

/**
 * Puts the followed mark back on, or takes it off, each message whose Item a
 * person opened or closed in Cockpit - that one field, and nothing else of the
 * message or the mailbox. The host calls this before the run lists, so the
 * listing agrees with what was pushed.
 *
 * - **The flag is set on its own**, to `complete` or `flagged`: setting it to
 *   what it already is changes nothing.
 * - **The category list is read, and written back conditionally on the version
 *   read**, so a category the person changes meanwhile makes the write refused
 *   rather than lost; it is read again and retried, up to `CATEGORY_ATTEMPTS`,
 *   then handed back next run. A list that already says what is wanted is not
 *   written at all.
 *
 * **Confirmed only once Graph has answered**, so a run that stops between the
 * write and the host's record writes it again, harmlessly. A message that is
 * gone counts as confirmed. Microsoft holding the mailbox back (a `429`, a
 * `5xx`) leaves the rest waiting, and a write meeting a save of the message
 * (a `409`) leaves that one waiting; any other refusal is given up on, so one
 * message cannot hold up the rest. Every call is spent from the run's budget,
 * shared with the listing that follows.
 */

/** How many times a category write refused for a changed message is read and tried again in one run. */
export const CATEGORY_ATTEMPTS = 3;

export async function mirrorOpenStates(
  host: ConnectorHost,
  config: OutlookConnectorConfig,
  wanted: OpenStateWanted[],
): Promise<MirroredOpenStates> {
  const mailbox = await mailboxOf(host, config);
  const mark = markOf(host.choice);
  const confirmed: string[] = [];
  const gaveUp: string[] = [];
  /** The categories taken off and not yet put back, as the state holds them, once this run changes them. */
  let took: Record<string, TookOff> | null = null;
  let tookAtStart = '';
  const takenOff = async () => {
    if (!took) {
      took = { ...(tookIn(((await host.getState()) as Partial<OutlookState> | null)?.took) ?? {}) };
      tookAtStart = JSON.stringify(took);
    }
    return took;
  };
  /** The names a connection following the category watches, once asked this run. */
  let watched: Promise<{ keys: Set<string>; names: string[]; listed: boolean }> | null = null;
  const watchedNow = () =>
    (watched ??= watchingOf(host, mailbox).then((watching) => {
      const names = watchedNames(watching);
      return { keys: new Set(names.map(nameKey)), names, listed: watching.listed };
    }));
  try {
    for (const one of wanted) {
      const conversationId = conversationIdIn(one.sourceId);
      if (conversationId !== null && mark === 'category') {
        let outcome: 'confirmed' | 'waiting' | 'gave up';
        try {
          const held = await takenOff();
          outcome = await pushedToCategoryConversation(mailbox, conversationId, one, await watchedNow(), held);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          host.log('warn', 'Microsoft refused to change the categories on a message, which is no longer asked of it', { status: error.status });
          gaveUp.push(one.sourceId);
          continue;
        }
        if (outcome === 'gave up') gaveUp.push(one.sourceId);
        else if (outcome === 'confirmed') confirmed.push(one.sourceId);
        continue;
      }
      if (conversationId !== null && mark === 'flag') {
        let outcome: Awaited<ReturnType<typeof pushedToConversation>>;
        try {
          outcome = await pushedToConversation(mailbox, conversationId, one.open);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          host.log('warn', 'Microsoft refused to change the flag on a message, which is no longer asked of it', { status: error.status });
          gaveUp.push(one.sourceId);
          continue;
        }
        if (outcome === 'gave up') {
          host.log('info', 'a flagged conversation reopened in Cockpit is not flagged again in Outlook', {});
          gaveUp.push(one.sourceId);
        } else if (outcome === 'confirmed') confirmed.push(one.sourceId);
        continue;
      }
      try {
        if (await pushed(mailbox, mark, one)) confirmed.push(one.sourceId);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        host.log('warn', 'Microsoft refused to change the mark on a message, which is no longer asked of it', { status: error.status });
        gaveUp.push(one.sourceId);
      }
    }
  } catch (error) {
    // Out of calls, or Microsoft not answering this time: what was done
    // stands, and the rest is handed back next run.
    if (error instanceof NotAnswering) {
      host.log('warn', 'Outlook could not be told of every change this time', { cause: error.message });
    } else if (!(error instanceof OutOfCalls)) throw error;
  } finally {
    // Compared here, so what a run that stopped part way took off is kept as well.
    if (took && JSON.stringify(took) !== tookAtStart) {
      // A failure here must not hide what stopped the run.
      try {
        const saved = (await host.getState()) as Record<string, unknown> | null;
        if (saved && typeof saved === 'object') {
          const { took: _before, ...rest } = saved;
          const kept = tookIn(took);
          await host.setState(kept ? { ...rest, took: kept } : rest);
        }
      } catch {
        host.log('warn', 'the categories Done took off could not be kept', {});
      }
    }
  }
  return { confirmed, gaveUp };
}

/**
 * A conversation Item's wanted state. **Done completes the flag on every
 * message of the conversation that carries one**, one call each from the run's
 * budget; the Item is confirmed only once none is left, so a conversation with
 * more flagged messages than the run can reach continues next run (the read
 * then finds fewer). Opened in Cockpit, it is confirmed while a message is
 * still flagged and otherwise given up on - flagging every message again would
 * flag mail nobody chose - and the host has the Item stop following.
 */
async function pushedToConversation(
  mailbox: Mailbox,
  conversationId: string,
  open: boolean,
): Promise<'confirmed' | 'waiting' | 'gave up'> {
  const flagged = await flaggedIn(mailbox, conversationId);
  if (open) return flagged.length > 0 ? 'confirmed' : 'gave up';
  for (const id of flagged) {
    try {
      await mailbox.patch(`messages/${encodeURIComponent(id)}`, flagChange(false));
    } catch (error) {
      // A save made at the same moment leaves it for the next run.
      if (error instanceof Changed) return 'waiting';
      throw error;
    }
  }
  return 'confirmed';
}

/** Whether the message now holds what is wanted: false for a write that met a changed message (every attempt, for a category), or a category write that could not be made conditional. */
async function pushed(mailbox: Mailbox, mark: Mark, one: OpenStateWanted): Promise<boolean> {
  const path = `messages/${encodeURIComponent(one.sourceId)}`;
  // A message gone (null) has nothing left to mark.
  if (mark === 'flag') {
    try {
      await mailbox.patch(path, flagChange(one.open));
      return true;
    } catch (error) {
      // A conflict with a save made at the same moment is handed back, never given up.
      if (error instanceof Changed) return false;
      throw error;
    }
  }
  for (let attempt = 0; attempt < CATEGORY_ATTEMPTS; attempt++) {
    const answer = await mailbox.get(`${path}?$select=categories`);
    if (answer === null) return true;
    const read = categoriesIn(answer);
    // An answer naming no list, or no version to write against, is handed back:
    // a write without the version read could take away a category the person
    // just added.
    if (!read || read.version === null) return false;
    const categories = categoryChange(read.categories, one.open);
    if (categories === null) return true;
    try {
      await mailbox.patch(path, { categories }, { ifMatch: read.version });
      return true;
    } catch (error) {
      if (!(error instanceof Changed)) throw error;
    }
  }
  return false;
}

/** One message of a conversation as a category change reads it. */
interface CategorisedMessage {
  readonly id: string;
  readonly categories: string[];
  readonly parentFolderId: string | null;
  readonly receivedAt: number;
}

/** Every message of one conversation, wherever it is, with the categories it carries. */
async function categorisedIn(mailbox: Mailbox, conversationId: string): Promise<CategorisedMessage[]> {
  const found: CategorisedMessage[] = [];
  let next: string | null =
    `messages?$filter=${encodeURIComponent(`conversationId eq '${conversationId.replace(/'/g, "''")}'`)}&$select=id,categories,parentFolderId,receivedDateTime&$top=${TURN_PAGE_SIZE}`;
  while (next) {
    const answer = (await mailbox.get(next)) as {
      value?: { id?: unknown; categories?: unknown; parentFolderId?: unknown; receivedDateTime?: unknown }[];
      '@odata.nextLink'?: unknown;
    } | null;
    for (const one of answer?.value ?? []) {
      if (typeof one.id !== 'string' || !one.id) continue;
      const at = typeof one.receivedDateTime === 'string' ? Date.parse(one.receivedDateTime) : NaN;
      found.push({
        id: one.id,
        categories: Array.isArray(one.categories) ? one.categories.filter((name): name is string => typeof name === 'string') : [],
        parentFolderId: typeof one.parentFolderId === 'string' ? one.parentFolderId : null,
        receivedAt: Number.isFinite(at) ? at : 0,
      });
    }
    const link = answer?.['@odata.nextLink'];
    next = typeof link === 'string' && link ? link : null;
  }
  return found;
}

/**
 * One message's categories changed by `change`, read and written back conditionally on the version read, and read again and
 * tried again where the message changed meanwhile, as `pushed` does. Answers what the change did: the names it took off or
 * put on, none where the message already said so or is gone, or null where the message kept changing or gave no version
 * (left for the next run).
 */
async function changed(
  mailbox: Mailbox,
  messageId: string,
  change: (categories: readonly string[]) => { categories: string[] | null; names: string[] },
): Promise<string[] | null> {
  const path = `messages/${encodeURIComponent(messageId)}`;
  for (let attempt = 0; attempt < CATEGORY_ATTEMPTS; attempt++) {
    const answer = await mailbox.get(`${path}?$select=categories`);
    if (answer === null) return [];
    const read = categoriesIn(answer);
    if (!read || read.version === null) return null;
    const wanted = change(read.categories);
    if (wanted.categories === null) return [];
    try {
      await mailbox.patch(path, { categories: wanted.categories }, { ifMatch: read.version });
      return wanted.names;
    } catch (error) {
      if (!(error instanceof Changed)) throw error;
    }
  }
  return null;
}

/**
 * A conversation Item's wanted state for a connection following the category (issue 2210).
 *
 * - **Done takes off every message of the conversation the categories it watches** - `Cockpit` and any naming a Panel -
 *   and keeps, for each message, which, so a reopen puts those back and no others. The Item is confirmed only once
 *   no message is left carrying one, so a conversation with more than a run can reach continues next run.
 * - **Reopened, it puts back what was taken off** each message, leaving out a category that is no longer watched (deleted,
 *   or no longer naming a Panel), which would only be listed no more. With nothing kept it puts `Cockpit` on the newest
 *   message that is not in Deleted Items, unless one already carries a watched category.
 */
async function pushedToCategoryConversation(
  mailbox: Mailbox,
  conversationId: string,
  one: OpenStateWanted,
  watched: { keys: ReadonlySet<string>; names: readonly string[]; listed: boolean },
  took: Record<string, TookOff>,
): Promise<'confirmed' | 'waiting' | 'gave up'> {
  if (!one.open) {
    const carrying = (await categorisedIn(mailbox, conversationId)).filter((message) => watchedAmong(message.categories, watched.keys).length > 0);
    let waiting = false;
    for (const message of carrying) {
      const off = await changed(mailbox, message.id, (categories) => ({
        categories: categoriesWithout(categories, watched.keys),
        names: watchedAmong(categories, watched.keys),
      }));
      if (off === null) {
        waiting = true;
        continue;
      }
      if (off.length > 0) {
        const held = took[one.sourceId] ?? {};
        held[message.id] = [...new Set([...(held[message.id] ?? []), ...off])];
        took[one.sourceId] = held;
      }
    }
    return waiting ? 'waiting' : 'confirmed';
  }
  const kept = Object.entries(took[one.sourceId] ?? {}).flatMap(([messageId, names]) => {
    // A category list that could not be read says nothing of what is no longer watched: all that was taken off goes back.
    const still = watched.listed ? names.filter((name) => watched.keys.has(nameKey(name))) : names;
    return still.length > 0 ? [[messageId, still] as const] : [];
  });
  if (kept.length > 0) {
    let waiting = false;
    for (const [messageId, names] of kept) {
      const back = await changed(mailbox, messageId, (categories) => ({ categories: categoriesWith(categories, names), names }));
      if (back === null) waiting = true;
    }
    if (waiting) return 'waiting';
    delete took[one.sourceId];
    return 'confirmed';
  }
  // Nothing kept to put back (or all of it no longer watched): a message still carrying a watched category is enough.
  const messages = await categorisedIn(mailbox, conversationId);
  if (messages.some((message) => watchedAmong(message.categories, watched.keys).length > 0)) {
    delete took[one.sourceId];
    return 'confirmed';
  }
  const deletedItems = deletedItemsIn(await mailbox.get('mailFolders/deleteditems?$select=id'));
  const newest = messages.filter((message) => message.parentFolderId !== deletedItems).sort((a, b) => b.receivedAt - a.receivedAt)[0];
  if (!newest) return 'confirmed';
  const back = await changed(mailbox, newest.id, (categories) => ({ categories: categoriesWith(categories, [COCKPIT_CATEGORY]), names: [COCKPIT_CATEGORY] }));
  delete took[one.sourceId];
  return back === null ? 'waiting' : 'confirmed';
}
