import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { Emails, SentEmails } from '@cockpit/shared/sent-emails';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { handleQueue } from '../../../src/jobs/index.js';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, keepingPanelOne, seedRegister, signInAs, startFromEmpty } from '../seed.js';
import { gmailAnswersWith, gmailCalls, gmailHolds, issuerIsForgotten, issuerIsReachable, issuerWillIdentify } from '../issuer.js';
import { graphCalls, graphHolds } from '../graph.js';
import { labelsAnswer, message, threadAnswer } from '../../../../../packages/connectors/gmail/tests/gmail-payloads.js';
import { SENT_ITEMS_ID, type MessageOptions } from '../../../../../packages/connectors/outlook/tests/graph-payloads.js';

/**
 * Integration level: *Follow a sent email…* through the real routes and store,
 * Gmail and Outlook faked at the network (`../issuer.ts`, `../graph.ts`), from
 * the shapes each documents ("Follow a sent email… in Capture", issue 1710).
 * What is under test is the Worker's and the store's: the newest ten of every
 * mailbox of the Workspace together, a mailbox that fails named beside the rest,
 * another Workspace's connections never reached, and a pick making one Item
 * Waiting for reply. How each source lists its sent mail is the connector's
 * (packages/connectors/*\/tests/unit/listing-sent-emails.test.ts).
 */

const GOOGLE = { email: 'anna@example.com', subject: 'google-anna' };
const MICROSOFT = { email: 'anna@example.com', tenant: 'tenant-of-anna', object: 'object-of-anna' };

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;

const now = () => new Date(); // clock-ok: a queue message and a person's change are stamped by the real clock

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

/** The whole trip through the source's sign-in for a connection following the star (Gmail) or the flag (Outlook). */
async function connect(connector: 'gmail' | 'outlook'): Promise<void> {
  const session = await signInAs();
  const choice = connector === 'gmail' ? 'star' : 'flag';
  const started = await SELF.fetch(
    `http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/connections/${connector}/connect?choice=${choice}&filesByName=false`,
    { redirect: 'manual', headers: { cookie: session } },
  );
  const asked = new URL(started.headers.get('location')!);
  const attempt = started.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0]!)
    .find((cookie) => cookie.startsWith('cockpit_connect='))!;
  issuerWillIdentify(
    { ...(connector === 'gmail' ? GOOGLE : MICROSOFT), nonce: asked.searchParams.get('nonce')! },
    `a-code-for-${connector}`,
    connector === 'gmail'
      ? {
          refresh_token: 'anna-refresh',
          access_token: 'access-for-anna',
          expires_in: 3599,
          scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify',
        }
      : {
          refresh_token: 'anna-refresh-at-microsoft',
          access_token: 'access-for-anna-at-microsoft',
          expires_in: 3599,
          scope: 'openid email profile offline_access Mail.ReadWrite',
        },
  );
  await SELF.fetch(`http://cockpit.test/v1/connections/${connector}/callback?code=a-code-for-${connector}&state=${asked.searchParams.get('state')}`, {
    redirect: 'manual',
    headers: { cookie: `${session}; ${attempt}` },
  });
  await firstCheckRuns();
}

/** What Gmail holds: emails sent from the mailbox, each in a conversation of its own. */
function gmailSent(sent: readonly { id: string; subject: string; to: string; at: string; text?: string }[]): void {
  const threads = sent.map((one) => {
    const email = message(one.id, {
      id: one.id,
      sentAt: one.at,
      subject: one.subject,
      to: one.to,
      from: 'Anna Peeters <anna@example.com>',
      plain: one.text ?? `The text of ${one.id}.`,
      labelled: false,
    });
    email.labelIds = ['SENT'];
    return { id: one.id, labelled: false, answer: threadAnswer(one.id, [email]) };
  });
  gmailHolds({ labels: labelsAnswer(), historyId: '100', threads, history: [], historyLapsed: false });
}

/** What Outlook holds in Sent Items. */
function outlookSent(sent: readonly { id: string; subject: string; to: string; at: string; text?: string }[]): void {
  graphHolds(
    sent.map(
      (one): MessageOptions => ({
        id: one.id,
        folder: SENT_ITEMS_ID,
        subject: one.subject,
        text: one.text ?? `The text of ${one.id}.`,
        to: [{ name: one.to, address: 'someone@example.com' }],
        receivedAt: one.at,
        conversation: `conversation-${one.id}`,
      }),
    ),
  );
}

async function listed(workspaceId: string = WORKSPACE_ID): Promise<{ status: number; body: SentEmails }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/sent-emails`);
  return { status: res.status, body: (await res.json()) as SentEmails };
}

type Entry = SentEmails['emails'][number];

/** A sent email picked: what the list showed, filed as Capture's *Where* and *File on* have it. */
function picked(entry: Entry, extra: { decided?: boolean; panelIds?: string[] } = {}): Promise<Response> {
  return asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/sent-emails/follow`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sourceAccountId: entry.sourceAccountId,
      conversationId: entry.conversationId,
      subject: entry.subject,
      to: entry.to,
      sentAt: entry.sentAt,
      link: entry.link,
      excerpt: entry.excerpt,
      decided: extra.decided ?? true,
      ...(extra.panelIds ? { panelIds: extra.panelIds } : {}),
    }),
  });
}

/** What Gmail holds: conversations as a mailbox holds them, each its newest message sent (Sent label) or received (Inbox). */
function gmailMail(mail: readonly { id: string; subject: string; person: string; at: string; byYou: boolean; text?: string }[]): void {
  const threads = mail.map((one) => {
    const email = message(one.id, {
      id: one.id,
      sentAt: one.at,
      subject: one.subject,
      ...(one.byYou ? { to: one.person, from: 'Anna Peeters <anna@example.com>' } : { to: 'anna@example.com', from: one.person }),
      plain: one.text ?? `The text of ${one.id}.`,
      labelled: false,
    });
    email.labelIds = one.byYou ? ['SENT'] : ['INBOX', 'UNREAD'];
    return { id: one.id, labelled: false, answer: threadAnswer(one.id, [email]) };
  });
  gmailHolds({ labels: labelsAnswer(), historyId: '100', threads, history: [], historyLapsed: false });
}

async function listedEmails(workspaceId: string = WORKSPACE_ID, mailbox?: string): Promise<{ status: number; body: Emails }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/emails${mailbox ? `?mailbox=${encodeURIComponent(mailbox)}` : ''}`);
  return { status: res.status, body: (await res.json()) as Emails };
}

async function opened(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  held = [];
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob) => void held.push(body),
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
  await issuerIsReachable();
});

afterEach(() => {
  env.ENRICHMENT = realQueue;
  issuerIsForgotten();
});

const SENT_TWELVE = Array.from({ length: 12 }, (_, n) => ({
  id: `g-${n + 1}`,
  subject: `Mail ${n + 1}`,
  to: 'Marc Lambrecht <marc@example.com>',
  at: `2026-10-${String(n + 1).padStart(2, '0')}T09:00:00Z`,
}));

describe('Triage', () => {
  describe('Follow a sent email… lists the newest ten sent from the Workspace’s mailboxes', () => {
    it('lists a Gmail mailbox’s last ten, newest first, each with who it went to and when', async () => {
      gmailSent(SENT_TWELVE);
      await connect('gmail');

      const { status, body } = await listed();

      expect(status).toBe(200);
      expect(body.failing).toEqual([]);
      expect(body.emails.map((one) => one.subject)).toEqual(
        ['Mail 12', 'Mail 11', 'Mail 10', 'Mail 9', 'Mail 8', 'Mail 7', 'Mail 6', 'Mail 5', 'Mail 4', 'Mail 3'],
      );
      expect(body.emails[0]).toEqual(
        expect.objectContaining({
          connectorId: 'gmail',
          conversationId: 'g-12',
          to: 'Marc Lambrecht',
          sentAt: '2026-10-12T09:00:00.000Z',
          link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/g-12',
        }),
      );
    });

    it('lists the newest ten of a Gmail and an Outlook mailbox together', async () => {
      gmailSent(SENT_TWELVE.slice(0, 6));
      graphHolds([]);
      await connect('gmail');
      await connect('outlook');
      outlookSent(
        ['04', '07', '09', '11', '13'].map((day) => ({ id: `o-${day}`, subject: `Outlook ${day}`, to: 'Sofie Maes', at: `2026-10-${day}T12:00:00Z` })),
      );

      const { body } = await listed();

      // Gmail sent days 1 to 6; Outlook days 4, 7, 9, 11 and 13: eleven in all, ten shown.
      expect(body.emails.map((one) => one.subject)).toEqual([
        'Outlook 13',
        'Outlook 11',
        'Outlook 09',
        'Outlook 07',
        'Mail 6',
        'Mail 5',
        'Outlook 04',
        'Mail 4',
        'Mail 3',
        'Mail 2',
      ]);
      expect(new Set(body.emails.map((one) => one.connectorId))).toEqual(new Set(['gmail', 'outlook']));
      expect(body.failing).toEqual([]);
    });

    it('lists the others and names the mailbox that failed halfway, and why', async () => {
      gmailSent(SENT_TWELVE.slice(0, 3));
      graphHolds([]);
      await connect('gmail');
      await connect('outlook');
      outlookSent([{ id: 'o-1', subject: 'Outlook one', to: 'Sofie Maes', at: '2026-10-09T12:00:00Z' }]);
      gmailAnswersWith(503, (call) => call.startsWith('messages?labelIds=SENT'), { once: false });

      const { status, body } = await listed();

      expect(status).toBe(200);
      expect(body.emails.map((one) => one.subject)).toEqual(['Outlook one']);
      expect(body.failing).toEqual([{ mailbox: expect.any(String), why: 'Gmail did not answer. Try again in a moment.' }]);
    });

    it('never lists, nor reaches, another Workspace’s connections', async () => {
      await alsoWorkspaces();
      gmailSent(SENT_TWELVE.slice(0, 3));
      await connect('gmail');
      gmailCalls.length = 0;
      graphCalls.length = 0;

      const other = await listed('ws-atlas');

      expect(other).toEqual({ status: 200, body: { emails: [], failing: [] } });
      expect(gmailCalls).toEqual([]);
    });

    it('says whether a Workspace has a mailbox to list, for Capture’s entry, without asking any source', async () => {
      const available = async (workspaceId: string) =>
        (await (await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/sent-emails/available`)).json()) as { available: boolean };
      await alsoWorkspaces();
      expect(await available(WORKSPACE_ID)).toEqual({ available: false });
      gmailSent(SENT_TWELVE.slice(0, 1));
      await connect('gmail');
      gmailCalls.length = 0;

      expect(await available(WORKSPACE_ID)).toEqual({ available: true });
      expect(await available('ws-atlas')).toEqual({ available: false });
      expect(gmailCalls).toEqual([]);
    });

    it('lists nothing for a Workspace with no mail connection', async () => {
      const { status, body } = await listed();

      expect(status).toBe(200);
      expect(body).toEqual({ emails: [], failing: [] });
    });
  });

  describe('Follow an email… lists the newest ten conversations, received or sent, from the Workspace’s mailboxes', () => {
    const MIXED = Array.from({ length: 12 }, (_, n) => ({
      id: `m-${n + 1}`,
      subject: `Mail ${n + 1}`,
      person: n % 2 === 0 ? 'Sofie Maes <sofie@example.com>' : 'Marc Lambrecht <marc@example.com>',
      at: `2026-10-${String(n + 1).padStart(2, '0')}T09:00:00Z`,
      byYou: n % 2 === 1,
    }));

    it('lists received and sent together, newest first, saying who wrote and whom the other person is', async () => {
      gmailMail(MIXED);
      await connect('gmail');

      const { status, body } = await listedEmails();

      expect(status).toBe(200);
      expect(body.failing).toEqual([]);
      expect(body.emails.map((one) => one.subject)).toEqual(
        ['Mail 12', 'Mail 11', 'Mail 10', 'Mail 9', 'Mail 8', 'Mail 7', 'Mail 6', 'Mail 5', 'Mail 4', 'Mail 3'],
      );
      expect(body.emails[0]).toEqual(expect.objectContaining({ connectorId: 'gmail', conversationId: 'm-12', byYou: true, to: 'Marc Lambrecht' }));
      expect(body.emails[1]).toEqual(expect.objectContaining({ conversationId: 'm-11', byYou: false, to: 'Sofie Maes' }));
    });

    it('lists the newest ten of a Gmail and an Outlook mailbox together, Outlook’s as mail you wrote', async () => {
      gmailMail(MIXED.slice(0, 6));
      graphHolds([]);
      await connect('gmail');
      await connect('outlook');
      outlookSent(
        ['04', '07', '09', '11', '13'].map((day) => ({ id: `o-${day}`, subject: `Outlook ${day}`, to: 'Sofie Maes', at: `2026-10-${day}T12:00:00Z` })),
      );

      const { body } = await listedEmails();

      expect(body.emails).toHaveLength(10);
      expect(new Set(body.emails.map((one) => one.connectorId))).toEqual(new Set(['gmail', 'outlook']));
      expect(body.emails.filter((one) => one.connectorId === 'outlook').every((one) => one.byYou)).toBe(true);
      expect(body.emails.map((one) => Date.parse(one.sentAt))).toEqual([...body.emails.map((one) => Date.parse(one.sentAt))].sort((a, b) => b - a));
    });

    // "Inbox filing suggestions: an Outlook email, and one picked in Follow an email…, bring no addresses…" (issue 2169): which
    // addresses each source's headers give is the connector's; this proves each row reaches the window with them, and that the
    // previous release's sent list is answered as it was.
    it('lists each email with the addresses of the others on it, Gmail’s and Outlook’s, and the sent list without them', async () => {
      gmailMail([{ id: 'm-1', subject: 'Offer for the lease', person: 'Sofie Maes <Sofie@Example.com>', at: '2026-10-01T09:00:00Z', byYou: false }]);
      graphHolds([]);
      await connect('gmail');
      await connect('outlook');
      outlookSent([{ id: 'o-1', subject: 'Quote', to: 'Marc Lambrecht', at: '2026-10-02T12:00:00Z' }]);

      const { body } = await listedEmails();
      const { body: sent } = await listed();

      expect(body.emails.map((one) => [one.connectorId, one.addresses])).toEqual([
        ['outlook', ['someone@example.com']],
        ['gmail', ['sofie@example.com']],
      ]);
      expect(sent.emails.every((one) => !('addresses' in one))).toBe(true);
    });

    it('leaves the connection’s Cockpit alias out of the others on an Outlook email', async () => {
      graphHolds([]);
      await connect('outlook');
      outlookSent([{ id: 'o-1', subject: 'Quote', to: 'Marc Lambrecht', at: '2026-10-02T12:00:00Z' }]);
      await inTheStore((sql) => {
        sql.exec(`UPDATE connector_accounts SET own_alias = 'Someone@Example.com' WHERE connector_id = 'outlook'`);
      });

      const { body } = await listedEmails();

      expect(body.emails.map((one) => [one.connectorId, one.addresses])).toEqual([['outlook', undefined]]);
    });

    it('lists the others and names the mailbox that failed, and why', async () => {
      gmailMail(MIXED.slice(0, 3));
      graphHolds([]);
      await connect('gmail');
      await connect('outlook');
      outlookSent([{ id: 'o-1', subject: 'Outlook one', to: 'Sofie Maes', at: '2026-10-09T12:00:00Z' }]);
      gmailAnswersWith(503, (call) => call.startsWith('messages?q='), { once: false });

      const { status, body } = await listedEmails();

      expect(status).toBe(200);
      expect(body.emails.map((one) => one.subject)).toEqual(['Outlook one']);
      expect(body.failing).toEqual([{ mailbox: expect.any(String), why: 'Gmail did not answer. Try again in a moment.' }]);
    });

    it('never lists, nor reaches, another Workspace’s connections, and lists nothing where there is none', async () => {
      await alsoWorkspaces();
      gmailMail(MIXED.slice(0, 3));
      await connect('gmail');
      gmailCalls.length = 0;

      expect(await listedEmails('ws-atlas')).toEqual({ status: 200, body: { emails: [], failing: [], mailboxes: [] } });
      expect(gmailCalls).toEqual([]);
    });

    describe('one mailbox chosen', () => {
      /** A Gmail mailbox of twelve conversations, days 1 to 12, and an Outlook one of five newer than all of them. */
      async function gmailBusyOutlookNewer(): Promise<{ gmail: string; outlook: string }> {
        gmailMail(MIXED);
        graphHolds([]);
        await connect('gmail');
        await connect('outlook');
        outlookSent(
          ['13', '14', '15', '16', '17'].map((day) => ({ id: `o-${day}`, subject: `Outlook ${day}`, to: 'Sofie Maes', at: `2026-10-${day}T12:00:00Z` })),
        );
        const { body } = await listedEmails();
        return {
          gmail: body.emails.find((one) => one.connectorId === 'gmail')!.sourceAccountId,
          outlook: body.emails.find((one) => one.connectorId === 'outlook')!.sourceAccountId,
        };
      }

      it('lists the chosen mailbox’s own newest ten where the other mailbox has newer mail, and names both mailboxes', async () => {
        const { gmail, outlook } = await gmailBusyOutlookNewer();

        const { status, body } = await listedEmails(WORKSPACE_ID, gmail);

        expect(status).toBe(200);
        expect(body.emails.map((one) => one.subject)).toEqual(
          ['Mail 12', 'Mail 11', 'Mail 10', 'Mail 9', 'Mail 8', 'Mail 7', 'Mail 6', 'Mail 5', 'Mail 4', 'Mail 3'],
        );
        expect(body.emails.every((one) => one.sourceAccountId === gmail)).toBe(true);
        expect(body.mailboxes.map((one) => one.sourceAccountId).sort()).toEqual([gmail, outlook].sort());
      });

      it('asks only the chosen mailbox, so a mailbox that would be refused is not named', async () => {
        const { outlook } = await gmailBusyOutlookNewer();
        gmailAnswersWith(503, (call) => call.startsWith('messages?q='), { once: false });
        gmailCalls.length = 0;

        const { status, body } = await listedEmails(WORKSPACE_ID, outlook);

        expect(status).toBe(200);
        expect(body.failing).toEqual([]);
        expect(body.emails.map((one) => one.subject)).toEqual(['Outlook 17', 'Outlook 16', 'Outlook 15', 'Outlook 14', 'Outlook 13']);
        expect(gmailCalls).toEqual([]);
      });

      it('refuses a mailbox of another Workspace, and asks no source', async () => {
        await alsoWorkspaces();
        gmailMail(MIXED.slice(0, 3));
        await connect('gmail');
        const gmail = (await listedEmails()).body.mailboxes[0]!.sourceAccountId;
        gmailCalls.length = 0;

        expect((await listedEmails('ws-atlas', gmail)).status).toBe(404);
        expect((await listedEmails(WORKSPACE_ID, 'no-such-mailbox')).status).toBe(404);
        expect(gmailCalls).toEqual([]);
      });
    });

    it('still answers the sent list, as the previous release asks for it, with sent mail only', async () => {
      gmailMail(MIXED.slice(0, 4));
      await connect('gmail');

      const { body } = await listed();

      expect(body.emails.map((one) => one.subject)).toEqual(['Mail 4', 'Mail 2']);
    });
  });

  describe('Picking a sent email makes one Item, Waiting for reply, that follows its conversation', () => {
    it('makes one Item titled with the subject, Waiting since today, following the sent email’s conversation', async () => {
      gmailSent(SENT_TWELVE.slice(0, 3));
      await connect('gmail');
      const [first] = (await listed()).body.emails;

      const res = await picked(first!);

      expect(res.status).toBe(200);
      const { itemId, made } = (await res.json()) as { itemId: string; made: boolean };
      expect(made).toBe(true);
      const read = await opened();
      const item = read.items.find((one) => one.id === itemId)!;
      expect(item.title).toBe('Mail 3');
      expect(item.waitingSince?.slice(0, 10)).toBe(now().toISOString().slice(0, 10));
      expect(item.completedAt).toBeNull();
      expect((read.conversations ?? []).filter((one) => one.itemId === itemId)).toEqual([
        expect.objectContaining({
          source: 'gmail',
          conversationId: 'g-3',
          lastBy: 'you',
          withWhom: 'Marc Lambrecht',
          link: first!.link,
        }),
      ]);
    });

    it('makes one Item for the same pick sent twice', async () => {
      gmailSent(SENT_TWELVE.slice(0, 3));
      await connect('gmail');
      const [first] = (await listed()).body.emails;

      const once = (await (await picked(first!)).json()) as { itemId: string; made: boolean };
      const again = (await (await picked(first!)).json()) as { itemId: string; made: boolean };

      expect(again).toEqual({ itemId: once.itemId, made: false });
      expect((await opened()).items.filter((one) => one.title === 'Mail 3')).toHaveLength(1);
    });

    it('answers the open Item that already follows the conversation, and makes none', async () => {
      gmailSent(SENT_TWELVE.slice(0, 3));
      await connect('gmail');
      const [first] = (await listed()).body.emails;
      const already = crypto.randomUUID();
      const res0 = await asUser('http://cockpit.test/v1/commands/capture_item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: crypto.randomUUID(), issuedAt: now().toISOString(), workspaceId: WORKSPACE_ID, itemId: already, message: 'Plan the electrician' }),
      });
      expect(res0.status).toBe(200);
      await inTheStore((sql) => {
        const { key } = sql.exec(`SELECT external_account_key AS key FROM connector_accounts WHERE id = ?`, first!.sourceAccountId).toArray()[0] as { key: string };
        sql.exec(
          `INSERT INTO item_conversations (tenant_id, item_id, connector_id, external_account_key, conversation_id, link, last_by, last_at, last_excerpt, message_count, started_at)
           VALUES (?, ?, 'gmail', ?, 'g-3', 'https://mail.google.com/mail/?authuser=x#all/g-3', 'them', '2026-10-01T09:00:00.000Z', 'Hello', 2, '2026-10-01T08:00:00.000Z')`,
          ACCOUNT_NAME,
          already,
          key,
        );
      });
      const titlesBefore = (await opened()).items.length;

      const res = await picked(first!);

      expect(await res.json()).toEqual({ itemId: already, made: false });
      expect((await opened()).items).toHaveLength(titlesBefore);
    });

    it('files it on the Panels it was picked for, as Capture’s File on files a note', async () => {
      gmailSent(SENT_TWELVE.slice(0, 3));
      await connect('gmail');
      const [first] = (await listed()).body.emails;
      await keepingPanelOne();
      const panel = (await opened()).panels.find((one) => one.kind === 'items')!;

      const { itemId } = (await (await picked(first!, { panelIds: [panel.id] })).json()) as { itemId: string };

      const read = await opened();
      expect(read.filings.filter((one) => one.itemId === itemId).map((one) => one.panelId)).toEqual([panel.id]);
    });

    it('is refused for a connection of this Workspace that does not list sent mail, and makes no Item', async () => {
      gmailSent(SENT_TWELVE.slice(0, 3));
      await connect('gmail');
      const [first] = (await listed()).body.emails;
      const before = (await opened()).items.length;

      const res = await picked({ ...first!, sourceAccountId: 'no-such-connection' });

      expect(res.status).toBe(404);
      expect((await opened()).items).toHaveLength(before);
    });

    it('refuses a link that is not an https address, since Open ↗ would follow it', async () => {
      gmailSent(SENT_TWELVE.slice(0, 3));
      await connect('gmail');
      const [first] = (await listed()).body.emails;

      const res = await picked({ ...first!, link: 'javascript:alert(1)' });

      expect(res.status).toBe(400);
    });
  });
});

