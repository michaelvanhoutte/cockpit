import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, applyD1Migrations, env, runDurableObjectAlarm } from 'cloudflare:test';
import { ACCOUNT_WIDE, LINKEDIN_CONVERSATION_PREFIX, daysOnFrom, isLinkedInConversation, type Conversation, type WorkspaceSnapshot } from '@cockpit/shared';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { handleQueue } from '../../../src/jobs/index.js';
import {
  ACCOUNT_NAME,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inTheStore,
  seedRegister,
  signInAs,
  startFromEmpty,
  storeNamed,
} from '../seed.js';
import { gmailCalls, gmailHolds, gmailModifies, issuerIsForgotten, issuerIsReachable, issuerWillIdentify } from '../issuer.js';
import { historyRecord, labelsAnswer, message } from '../../../../../packages/connectors/gmail/tests/gmail-payloads.js';
import { linkedInNotification } from '../../../../../packages/connectors/gmail/tests/linkedin-notifications.js';

/**
 * Integration level: a Gmail connection following the star, run by the
 * generic host against the real store, with Gmail faked at the network
 * (`../issuer.ts`) - "A Gmail starred conversation is one Item whose status
 * follows who wrote last" (issue 1705). What is under test is the store's: the
 * key an Item's link is filed under, the one logged change a turn is applied
 * by, and the open Items a check reads turns for. What Gmail's history says
 * and which message is a turn is the connector's own, proved in its package
 * (following-starred-conversations.test.ts); what a turn does to a status is
 * apps/api/tests/unit/domain/conversations.test.ts.
 *
 * **The queue is held**, so each check is delivered through the real consumer
 * by the case: the first one connecting queues, then each the alarm queues.
 */

const ANNA = { email: 'anna@example.com', subject: 'google-anna' };

/** The time a change is stamped with: the store's own clock is the real one, and a change older than an Item's last is refused as stale. */
const now = () => new Date(); // clock-ok: the store stamps the Items on the real clock, so a person's change must be no older

type GmailMessage = ReturnType<typeof message>;

/**
 * The mailbox, changed the way a person changes one, writing the history Gmail
 * would - so a case says what happened in Gmail, not what its history holds.
 * Each conversation's answer is the fake's own object, which a label change
 * Cockpit asks for replaces in place.
 */
class Mailbox {
  readonly threads: { id: string; labelled: boolean; answer: { id: string; historyId: string; messages: GmailMessage[] } }[] = [];
  readonly history: { id: string }[] = [];
  #position = 100;
  #sent = 0;

  constructor() {
    this.#publish();
  }

  /** A conversation arriving with one email, starred or not. */
  arrives(threadId: string, subject: string, { starred = false }: { starred?: boolean } = {}): void {
    const first = this.#message(threadId, threadId, { subject, starred, plain: `Hi Anna, about ${subject}.` });
    this.threads.push({ id: threadId, labelled: false, answer: { id: threadId, historyId: '1', messages: [first] } });
    this.#record({ added: first.id, threadId, labelIds: first.labelIds });
  }

  /** A reply in a conversation: from Steven unless said, or sent from this mailbox. Answers its id. */
  replies(threadId: string, { sent = false, text = 'Thursday is tricky, how about Friday?' }: { sent?: boolean; text?: string } = {}): string {
    const thread = this.#thread(threadId);
    const reply = this.#message(threadId, `${threadId}-r${thread.answer.messages.length}`, {
      plain: text,
      from: sent ? `Anna Peeters <${ANNA.email}>` : 'Steven Noels <steven@example.com>',
    });
    if (sent) reply.labelIds = ['SENT'];
    thread.answer.messages.push(reply);
    this.#record({ added: reply.id, threadId, labelIds: reply.labelIds });
    return reply.id;
  }

  /** A message deleted for good - as each autosave of a draft reply deletes the draft before it. */
  deletes(messageId: string): void {
    const thread = this.threads.find((one) => one.answer.messages.some((message) => message.id === messageId));
    if (!thread) throw new Error(`no email ${messageId}`);
    thread.answer.messages = thread.answer.messages.filter((message) => message.id !== messageId);
    this.#record({ deleted: messageId, threadId: thread.id });
  }

  /** An email built elsewhere (a LinkedIn notification) arriving in a conversation of its own, unstarred. */
  receives(email: GmailMessage): void {
    this.threads.push({ id: email.threadId, labelled: false, answer: { id: email.threadId, historyId: '1', messages: [email] } });
    this.#record({ added: email.id, threadId: email.threadId, labelIds: email.labelIds });
  }

  star(messageId: string): void {
    this.#label(messageId, true);
  }

  unstar(messageId: string): void {
    this.#label(messageId, false);
  }

  #label(messageId: string, on: boolean): void {
    for (const thread of this.threads) {
      const found = thread.answer.messages.find((one) => one.id === messageId);
      if (!found) continue;
      found.labelIds = on ? [...new Set([...found.labelIds, 'STARRED'])] : found.labelIds.filter((one) => one !== 'STARRED');
      this.#record(
        on
          ? { labelled: messageId, threadId: thread.id, with: ['STARRED'], labelIds: found.labelIds }
          : { unlabelled: messageId, threadId: thread.id, with: ['STARRED'], labelIds: found.labelIds },
      );
      return;
    }
    throw new Error(`no email ${messageId}`);
  }

  #message(threadId: string, id: string, options: { subject?: string; starred?: boolean; plain: string; from?: string }): GmailMessage {
    this.#sent += 1;
    const sentAt = new Date(Date.UTC(2026, 9, 1, 8, this.#sent)).toISOString();
    return message(threadId, { id, sentAt, labelled: false, ...options });
  }

  #thread(id: string) {
    const thread = this.threads.find((one) => one.id === id);
    if (!thread) throw new Error(`no conversation ${id}`);
    return thread;
  }

  #record(change: Parameters<typeof historyRecord>[1]): void {
    this.#position += 1;
    this.history.push(historyRecord(String(this.#position), change));
    this.#publish();
  }

  #lapsed = false;

  /** Gmail no longer keeping the history from the saved position, so the next check lists in full. */
  lapses(): void {
    this.#lapsed = true;
    this.#publish();
  }

  #publish(): void {
    gmailHolds({
      labels: labelsAnswer(),
      historyId: String(this.#position),
      threads: this.threads,
      history: this.history,
      historyLapsed: this.#lapsed,
    });
  }
}

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;

function holdTheQueue(): void {
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob) => void held.push(body),
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
}

function takeQueuedChecks(): EnrichmentJob[] {
  const checks = held.filter((job) => job.kind === 'check-a-pulled-connection');
  held = held.filter((job) => job.kind !== 'check-a-pulled-connection');
  return checks;
}

async function deliver(body: EnrichmentJob): Promise<void> {
  await handleQueue(
    {
      queue: 'cockpit-enrichment',
      messages: [{ id: crypto.randomUUID(), timestamp: now(), body, attempts: 1, ack: () => {}, retry: () => {} }],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as Parameters<typeof handleQueue>[0],
    env,
  );
}

/** The check connecting queues - set for now, so it fires by itself - delivered. */
async function firstCheckRuns(): Promise<void> {
  for (let waited = 0; waited < 10_000; waited += 25) {
    const checks = takeQueuedChecks();
    if (checks.length > 0) {
      for (const check of checks) await deliver(check);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('no check was ever queued');
}

/**
 * The alarm firing, and each check it queued delivered: the next check of every
 * connection. Fired again while it queues none, since another job's alarm (set
 * by a change the case made) can come before the check's own.
 */
async function nextCheckRuns(): Promise<void> {
  for (let fired = 0; fired < 5; fired += 1) {
    await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
    const checks = takeQueuedChecks();
    if (checks.length === 0) continue;
    for (const check of checks) await deliver(check);
    return;
  }
}

/** Connect on the Gmail card of a Workspace, picking the star - the whole trip through Google - and its first check. */
async function connectedByStar(workspaceId = WORKSPACE_ID, choice = 'star'): Promise<void> {
  const session = await signInAs();
  const started = await SELF.fetch(
    `http://cockpit.test/v1/workspaces/${workspaceId}/connections/gmail/connect?choice=${choice}`,
    { redirect: 'manual', headers: { cookie: session } },
  );
  const asked = new URL(started.headers.get('location')!);
  const attempt = started.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0]!)
    .find((cookie) => cookie.startsWith('cockpit_connect='))!;
  issuerWillIdentify({ ...ANNA, nonce: asked.searchParams.get('nonce')! }, 'a-code', {
    refresh_token: 'anna-refresh',
    access_token: 'access-for-anna',
    expires_in: 3599,
    scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify',
  });
  const back = await SELF.fetch(
    `http://cockpit.test/v1/connections/gmail/callback?code=a-code&state=${asked.searchParams.get('state')}`,
    { redirect: 'manual', headers: { cookie: `${session}; ${attempt}` } },
  );
  expect(back.headers.get('location')).toBe(`/w/${workspaceId}?connections=connected`);
  await firstCheckRuns();
}

async function opened(workspaceId = WORKSPACE_ID): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

/** The Gmail Items a Workspace opens with, each with the conversation it follows. */
async function gmailItems(workspaceId = WORKSPACE_ID) {
  const read = await opened(workspaceId);
  return read.items
    .filter((item) => item.source === 'gmail')
    .map((item) => ({ ...item, conversation: (read.conversations ?? []).find((one) => one.itemId === item.id) }));
}

async function theItem(sourceId: string) {
  const found = (await gmailItems()).find((item) => item.sourceId === sourceId);
  if (!found) throw new Error(`no Item from ${sourceId}`);
  return found;
}

function statusOf(item: { completedAt: string | null; waitingSince: string | null; startedAt: string | null }): string {
  return item.completedAt ? 'done' : item.waitingSince ? 'waiting' : item.startedAt ? 'in progress' : 'to do';
}

/** The changes a turn was recorded by, as the store logged them. */
function turnsLogged(): Promise<unknown[]> {
  return inTheStore((sql) =>
    sql.exec("SELECT payload FROM commands WHERE name = 'record_conversation_turn' ORDER BY received_at").toArray(),
  );
}

async function change(name: 'set_done' | 'set_started' | 'wait_for_reply', itemId: string, extra: Record<string, unknown>): Promise<void> {
  const res = await asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: crypto.randomUUID(), issuedAt: now().toISOString(), workspaceId: WORKSPACE_ID, itemId, ...extra }),
  });
  expect(res.status).toBe(200);
}

/** A conversation from Pieter, starred after connecting, brought in and followed. */
async function aFollowedConversation(): Promise<Mailbox> {
  const mailbox = new Mailbox();
  await connectedByStar();
  mailbox.arrives('t-1', 'Dinner one of these weeks?');
  mailbox.star('t-1');
  await nextCheckRuns();
  return mailbox;
}

let mailbox: Mailbox;

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  held = [];
  holdTheQueue();
  await issuerIsReachable();
  gmailCalls.length = 0;
  gmailModifies.length = 0;
});

afterEach(() => {
  env.ENRICHMENT = realQueue;
  issuerIsForgotten();
});

describe('Capture', () => {
  describe('a Gmail connection following the star makes one Item per conversation', () => {
    it('makes one Item, titled with the starred email’s subject, following its conversation', async () => {
      mailbox = await aFollowedConversation();

      expect(await gmailItems()).toEqual([
        expect.objectContaining({
          title: 'Dinner one of these weeks?',
          sourceId: 't-1',
          conversation: expect.objectContaining<Partial<Conversation>>({
            source: 'gmail',
            conversationId: 't-1',
            lastBy: 'them',
            lastFrom: 'Pieter Claes',
            messageCount: 1,
            withWhom: 'Pieter Claes',
          }),
        }),
      ]);
    });

    it('makes no new Item for a second email starred in that conversation', async () => {
      mailbox = await aFollowedConversation();
      const reply = mailbox.replies('t-1');
      mailbox.star(reply);

      await nextCheckRuns();

      expect((await gmailItems()).map((item) => item.sourceId)).toEqual(['t-1']);
    });

    it('leaves an Item made of one email before untouched, and makes one conversation Item beside it', async () => {
      mailbox = new Mailbox();
      await connectedByStar();
      mailbox.arrives('t-1', 'Invoice 42', { starred: true });
      // As a release before filed it: the email's own Item, under its own source id.
      const before = await anItemMadeOfOneEmail('t-1', 'Invoice 42');
      const reply = mailbox.replies('t-1');
      mailbox.star(reply);

      await nextCheckRuns();

      const items = await gmailItems();
      expect(items.map((item) => item.sourceId).sort()).toEqual(['message:t-1', 't-1']);
      const old = items.find((item) => item.sourceId === 'message:t-1')!;
      expect(old).toEqual(expect.objectContaining({ id: before, title: 'Invoice 42', completedAt: null, conversation: undefined }));
      expect(items.find((item) => item.sourceId === 't-1')!.conversation).toBeDefined();
    });

    it('is the same Item a connection following the label made of the same conversation', async () => {
      mailbox = new Mailbox();
      // Labelled Cockpit before connecting by the label, whose first listing brings it in as the conversation's Item.
      mailbox.threads.push({
        id: 't-1',
        labelled: true,
        answer: { id: 't-1', historyId: '1', messages: [message('t-1', { id: 't-1', sentAt: '2026-10-01T08:00:00Z', subject: 'Invoice 42', plain: 'x' })] },
      });
      await connectedByStar(WORKSPACE_ID, 'label');
      const fromTheLabel = await theItem('t-1');
      const connection = await gmailConnection();
      expect(
        (
          await asUser('http://cockpit.test/v1/commands/set_connection_choice', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ commandId: crypto.randomUUID(), issuedAt: now().toISOString(), workspaceId: WORKSPACE_ID, sourceAccountId: connection, choice: 'star' }),
          })
        ).status,
      ).toBe(200);
      await nextCheckRuns();
      const reply = mailbox.replies('t-1');
      mailbox.star(reply);

      await nextCheckRuns();

      const items = await gmailItems();
      expect(items.map((item) => item.id)).toEqual([fromTheLabel.id]);
      expect(items[0]!.conversation).toEqual(expect.objectContaining({ conversationId: 't-1' }));
    });
  });
});

describe('Triage', () => {
  describe('a followed conversation’s turn reaches the Item through one logged change', () => {
    it('records one turn for a reply without a star, changing the status and the conversation together', async () => {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      await change('wait_for_reply', item.id, { days: 7, timeZone: 'Europe/Brussels' });
      const waiting = await theItem('t-1');
      expect(statusOf(waiting)).toBe('waiting');

      mailbox.replies('t-1');
      await nextCheckRuns();

      const after = await theItem('t-1');
      expect(await turnsLogged()).toHaveLength(1);
      expect(statusOf(after)).toBe('to do');
      // Due after the Follow-ups delay, replacing the week Wait for reply gave.
      expect(after.dueDate).not.toBe(waiting.dueDate);
      expect(after.conversation).toEqual(
        expect.objectContaining({ lastBy: 'them', lastFrom: 'Steven Noels', messageCount: 2, lastExcerpt: 'Thursday is tricky, how about Friday?' }),
      );
    });

    // "Waiting for reply: ending a wait, or their reply in a followed conversation, leaves the wrong due date" (issue 1952).
    it('their reply makes the Item due the account’s reply delay from today', async () => {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      await change('wait_for_reply', item.id, { days: 7, timeZone: 'Europe/Brussels' });
      const chose = await asUser('http://cockpit.test/v1/commands/set_reply_days', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: crypto.randomUUID(), issuedAt: now().toISOString(), workspaceId: ACCOUNT_WIDE, days: 2 }),
      });
      expect(chose.status).toBe(200);

      mailbox.replies('t-1');
      await nextCheckRuns();

      // No capture of the account carries a time zone, so the day is UTC's.
      expect((await theItem('t-1')).dueDate).toBe(daysOnFrom(now().toISOString().slice(0, 10), 2));
    });

    it('their reply on a waiting In progress Item ends the wait and leaves it In progress, its start kept', async () => {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      await change('set_started', item.id, { started: true });
      await change('wait_for_reply', item.id, { days: 7, timeZone: 'Europe/Brussels' });
      const waiting = await theItem('t-1');
      expect(statusOf(waiting)).toBe('waiting');
      expect(waiting.startedAt).not.toBeNull();

      mailbox.replies('t-1');
      await nextCheckRuns();

      const after = await theItem('t-1');
      expect({ status: statusOf(after), waitingSince: after.waitingSince, startedAt: after.startedAt }).toEqual({
        status: 'in progress',
        waitingSince: null,
        startedAt: waiting.startedAt,
      });
    });

    it('records the date a turn gives as the connection’s, so a later reopen or reading may still move it', async () => {
      mailbox = await aFollowedConversation();

      mailbox.replies('t-1');
      await nextCheckRuns();

      const after = await theItem('t-1');
      expect(after.dueDate).not.toBeNull();
      const given = await inTheStore((sql) =>
        sql.exec('SELECT given_due_date AS given FROM pulled_links WHERE item_id = ?', after.id).toArray(),
      );
      expect(given).toEqual([{ given: after.dueDate }]);
    });

    it('makes the Item Waiting for reply on a message sent from the mailbox', async () => {
      mailbox = await aFollowedConversation();

      mailbox.replies('t-1', { sent: true, text: 'Sure! Does Thursday the 19th work for you?' });
      await nextCheckRuns();

      const after = await theItem('t-1');
      expect(statusOf(after)).toBe('waiting');
      expect(after.conversation).toEqual(expect.objectContaining({ lastBy: 'you', withWhom: 'Pieter Claes' }));
    });

    it('applies a turn read twice once', async () => {
      mailbox = await aFollowedConversation();
      const position = await savedPosition();
      mailbox.replies('t-1');
      await nextCheckRuns();

      // The saved position taken back: the same history read again, as a run that stopped before saving it would.
      await savedPositionIs(position);
      await nextCheckRuns();

      expect(await turnsLogged()).toHaveLength(1);
      expect((await theItem('t-1')).conversation?.messageCount).toBe(2);
    });

    it('records nothing for a message in a conversation no open Item follows, and reads none of it', async () => {
      mailbox = await aFollowedConversation();
      mailbox.arrives('t-2', 'Newsletter');
      const unfollowed = mailbox.replies('t-2');

      await nextCheckRuns();

      expect(await turnsLogged()).toEqual([]);
      expect(gmailCalls.some((call) => call.includes(unfollowed))).toBe(false);
    });

    it('does not apply a turn to a Workspace whose Items do not follow that conversation', async () => {
      await alsoWorkspaces();
      mailbox = new Mailbox();
      await connectedByStar('ws-personal');
      mailbox.arrives('t-1', 'Dinner one of these weeks?');
      mailbox.star('t-1');
      await nextCheckRuns();
      // The same mailbox connected to this Workspace after the star: nothing here follows it.
      await connectedByStar();
      const before = await opened();

      mailbox.replies('t-1');
      await nextCheckRuns();

      expect((await opened()).items).toEqual(before.items);
      expect((await opened()).conversations).toEqual([]);
      const theirs = (await gmailItems('ws-personal'))[0]!;
      expect(theirs.conversation?.lastFrom).toBe('Steven Noels');
      expect(await turnsLogged()).toHaveLength(1);
    });
  });

  describe('Done ends the following, and starring the conversation again follows it again', () => {
    it('wants the star off the whole conversation, and a later message records no turn', async () => {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      await change('set_done', item.id, { done: true });

      await nextCheckRuns();
      expect(gmailModifies).toEqual([{ threadId: 't-1', removeLabelIds: ['STARRED'] }]);
      mailbox.replies('t-1');
      await nextCheckRuns();

      expect(await turnsLogged()).toEqual([]);
      expect(statusOf(await theItem('t-1'))).toBe('done');
    });

    it('reopens the same Item, following, once the conversation is starred again', async () => {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      await change('set_done', item.id, { done: true });
      await nextCheckRuns();

      mailbox.star('t-1');
      await nextCheckRuns();
      expect(await theItem('t-1')).toEqual(expect.objectContaining({ id: item.id, completedAt: null }));
      mailbox.replies('t-1', { sent: true });
      await nextCheckRuns();

      expect(statusOf(await theItem('t-1'))).toBe('waiting');
    });

    it('marks the Item done at the next check once every star in Gmail is taken off', async () => {
      mailbox = await aFollowedConversation();

      mailbox.unstar('t-1');
      await nextCheckRuns();

      expect(statusOf(await theItem('t-1'))).toBe('done');
    });

    it('gives a Done conversation starred again the status of its latest message, not the one it had', async () => {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      await change('wait_for_reply', item.id, { days: 3, timeZone: 'Europe/Brussels' });
      await change('set_done', item.id, { done: true });
      await nextCheckRuns();

      mailbox.replies('t-1');
      mailbox.star('t-1');
      await nextCheckRuns();

      const after = await theItem('t-1');
      expect(statusOf(after)).toBe('to do');
      expect(after.conversation).toEqual(expect.objectContaining({ lastBy: 'them', lastFrom: 'Steven Noels' }));
    });
  });

  describe('status follows who wrote last from the moment a conversation is followed', () => {
    it('makes the Item Waiting for reply where your reply came before the check that brought it in', async () => {
      mailbox = new Mailbox();
      await connectedByStar();
      mailbox.arrives('t-1', 'Dinner one of these weeks?');
      mailbox.star('t-1');
      mailbox.replies('t-1', { sent: true, text: 'Sure! Does Thursday work?' });

      await nextCheckRuns();

      const item = await theItem('t-1');
      expect(statusOf(item)).toBe('waiting');
      expect(item.dueDate).not.toBeNull();
      expect(item.conversation).toEqual(expect.objectContaining({ lastBy: 'you', messageCount: 2 }));
    });

    it('keeps To do where they wrote last when it was starred', async () => {
      mailbox = await aFollowedConversation();

      expect(statusOf(await theItem('t-1'))).toBe('to do');
    });
  });

  describe('an Item reopened in Cockpit with no star left stops following its conversation', () => {
    /** Followed, Done in Cockpit (the star comes off), then reopened in Cockpit: open, with no star in Gmail. */
    async function reopenedInCockpit(): Promise<{ id: string }> {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      await change('set_done', item.id, { done: true });
      await nextCheckRuns();
      await change('set_done', item.id, { done: false });
      await nextCheckRuns();
      return item;
    }

    it('stays open with its last line whatever then happens in the conversation, and records no turn', async () => {
      await reopenedInCockpit();
      const before = await theItem('t-1');

      // A reply, then a message deleted, as a draft's autosave does.
      mailbox.replies('t-1');
      mailbox.deletes(mailbox.replies('t-1', { sent: true, text: 'Half a reply' }));
      await nextCheckRuns();

      const after = await theItem('t-1');
      expect(statusOf(after)).toBe('to do');
      expect(after.conversation).toEqual(before.conversation);
      expect(await turnsLogged()).toEqual([]);
      expect(gmailModifies).toEqual([{ threadId: 't-1', removeLabelIds: ['STARRED'] }]);
    });

    it('stays open through a full read of what is starred, which no longer closes it', async () => {
      await reopenedInCockpit();

      mailbox.lapses();
      await nextCheckRuns();

      expect(statusOf(await theItem('t-1'))).toBe('to do');
    });

    it('follows it again once an email in it is starred again', async () => {
      await reopenedInCockpit();

      mailbox.star('t-1');
      await nextCheckRuns();
      mailbox.replies('t-1', { sent: true });
      await nextCheckRuns();

      expect(statusOf(await theItem('t-1'))).toBe('waiting');
      expect(await turnsLogged()).toHaveLength(1);
    });
  });
});

describe('Capture', () => {
  describe('a starred LinkedIn message notification makes one Item following the LinkedIn conversation', () => {
    const THREAD = '2-ZmFrZS10aHJlYWQtMQ==';

    it('names the conversation LinkedIn, keyed by its thread, with the LinkedIn address, and their turn', async () => {
      mailbox = new Mailbox();
      await connectedByStar();
      mailbox.receives(linkedInNotification('n-t-1', { id: 'n-1', sentAt: '2026-10-06T09:00:00Z', language: 'nl', link: 'comm' }));
      mailbox.star('n-1');

      await nextCheckRuns();

      const item = await theItem('n-t-1');
      expect(statusOf(item)).toBe('to do');
      expect(item.conversation).toEqual(
        expect.objectContaining<Partial<Conversation>>({
          source: 'gmail',
          // The prefix the web names the source by is the shared contract's, which the connector writes by its own copy.
          conversationId: `${LINKEDIN_CONVERSATION_PREFIX}${THREAD}`,
          link: `https://www.linkedin.com/messaging/thread/${THREAD}/`,
          lastBy: 'them',
          lastFrom: 'Steven Noels',
          withWhom: 'Steven Noels',
        }),
      );
      expect(isLinkedInConversation(item.conversation!)).toBe(true);
    });

    it('makes a later notification in another Gmail conversation, unstarred, their turn on the same Item', async () => {
      mailbox = new Mailbox();
      await connectedByStar();
      mailbox.receives(linkedInNotification('n-t-1', { id: 'n-1', sentAt: '2026-10-06T09:00:00Z' }));
      mailbox.star('n-1');
      await nextCheckRuns();
      const item = await theItem('n-t-1');
      await change('wait_for_reply', item.id, { days: 7, timeZone: 'Europe/Brussels' });
      expect(statusOf(await theItem('n-t-1'))).toBe('waiting');

      mailbox.receives(linkedInNotification('n-t-2', { id: 'n-2', sentAt: '2026-10-08T07:30:00Z', text: 'Friday works too.' }));
      await nextCheckRuns();

      const after = await theItem('n-t-1');
      expect(statusOf(after)).toBe('to do');
      expect((await gmailItems()).map((one) => one.sourceId)).toEqual(['n-t-1']);
      expect(after.conversation).toEqual(
        expect.objectContaining({ lastBy: 'them', lastExcerpt: 'Friday works too.', lastAt: '2026-10-08T07:30:00.000Z' }),
      );
      expect(await turnsLogged()).toHaveLength(1);
    });

    it('makes a later digest email ("just messaged you") about the followed conversation their turn on the same Item', async () => {
      mailbox = new Mailbox();
      await connectedByStar();
      mailbox.receives(linkedInNotification('n-t-1', { id: 'n-1', sentAt: '2026-10-06T09:00:00Z' }));
      mailbox.star('n-1');
      await nextCheckRuns();
      const item = await theItem('n-t-1');
      await change('wait_for_reply', item.id, { days: 7, timeZone: 'Europe/Brussels' });

      mailbox.receives(
        linkedInNotification('n-t-2', { id: 'n-2', sentAt: '2026-10-08T07:30:00Z', sender: 'digest', link: 'digest', text: 'Friday works too.' }),
      );
      await nextCheckRuns();

      const after = await theItem('n-t-1');
      expect(statusOf(after)).toBe('to do');
      expect(after.conversation).toEqual(
        expect.objectContaining({ lastBy: 'them', lastExcerpt: 'Friday works too.', link: `https://www.linkedin.com/messaging/thread/${THREAD}/` }),
      );
    });
  });

  /**
   * "Inbox filing suggestions: a Gmail email's addresses are dropped when it is brought in…" (issue 2168): the addresses a
   * check reports reach the Item, and stay on the server. Which addresses Gmail's headers give is the connector's
   * (reading-gmail.test.ts); how the Item gains them is apps/api/tests/integration/http/item-addresses.test.ts.
   */
  describe('an email Item keeps the addresses a check reports, and the Workspace read never carries them', () => {
    const addressesOf = (itemId: string) =>
      inTheStore((sql) => sql.exec<{ addresses: string | null }>('SELECT addresses FROM items WHERE id = ?', itemId).one().addresses);

    it('keeps the sender of a starred email, and gains the new person a later message adds', async () => {
      mailbox = await aFollowedConversation();
      const item = await theItem('t-1');
      expect(JSON.parse((await addressesOf(item.id))!)).toEqual(['pieter@example.com']);

      mailbox.replies('t-1');
      await nextCheckRuns();

      expect(JSON.parse((await addressesOf(item.id))!)).toEqual(['pieter@example.com', 'steven@example.com']);
    });

    it('sends the Item to the browser without them', async () => {
      mailbox = await aFollowedConversation();
      mailbox.replies('t-1');
      await nextCheckRuns();

      const read = await opened();
      const item = read.items.find((one) => one.sourceId === 't-1')!;
      expect(item).not.toHaveProperty('addresses');
      expect(JSON.stringify(read)).not.toContain('pieter@example.com');
      expect(JSON.stringify(read)).not.toContain('steven@example.com');
    });
  });
});

/** The id of this Workspace's Gmail connection. */
async function gmailConnection(): Promise<string> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/connections`);
  const rows = ((await res.json()) as { sourceAccounts: { id: string; connectorId: string }[] }).sourceAccounts;
  return rows.find((row) => row.connectorId === 'gmail')!.id;
}

/** Where the connection's history reading stands, as the connector saved it. */
function savedPosition(): Promise<string> {
  return inTheStore((sql) => sql.exec<{ state: string }>('SELECT state FROM pulled_connections').one().state);
}

function savedPositionIs(state: string): Promise<void> {
  return inTheStore((sql) => void sql.exec('UPDATE pulled_connections SET state = ?', state));
}

/**
 * An Item a star brought in one email at a time before conversations were
 * followed: captured as any Item, then written into the store as that
 * release's check left it - its source the email's own id, linked under the
 * connection. Written directly, since no interface of this release makes one
 * (testing skill, "the one exception").
 */
async function anItemMadeOfOneEmail(emailId: string, title: string): Promise<string> {
  const itemId = crypto.randomUUID();
  const at = now().toISOString();
  const res = await asUser('http://cockpit.test/v1/commands/capture_item', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      commandId: crypto.randomUUID(),
      issuedAt: at,
      workspaceId: WORKSPACE_ID,
      itemId,
      message: title,
    }),
  });
  expect(res.status).toBe(200);
  await inTheStore((sql) => {
    sql.exec("UPDATE items SET source_connector = 'gmail', source_id = ? WHERE id = ?", `message:${emailId}`, itemId);
    sql.exec(
      `INSERT INTO pulled_links (tenant_id, workspace_id, connector_id, external_account_key, source_id, item_id, linked_at, choice)
       VALUES (?, ?, 'gmail', ?, ?, ?, ?, 'star')`,
      ACCOUNT_NAME,
      WORKSPACE_ID,
      ANNA.subject,
      `message:${emailId}`,
      itemId,
      at,
    );
  });
  return itemId;
}
