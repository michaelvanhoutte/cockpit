import { env } from 'cloudflare:test';
import { expect } from 'vitest';
import type { CommandName } from '@cockpit/shared';
import type { DigestPage, DigestPlace } from '@cockpit/shared/digest';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { handleQueue } from '../../../src/jobs/index.js';
import { seal, sealingKey } from '../../../src/connectors/credential-crypto.js';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, storeNamed } from '../seed.js';
import { gmailHolds } from '../issuer.js';
import { labelsAnswer, message, threadAnswer } from '../../../../../packages/connectors/gmail/tests/gmail-payloads.js';

/**
 * The reading digest as the backend cases meet it: a Workspace with a Gmail connection, a mailbox holding newsletters and
 * ordinary mail, the queue held so a look is delivered by hand, and the page and the commands reached through the real
 * routes ("Reading digest: there is nowhere to say what to read…", issue 2445).
 */

type LookJob = Extract<EnrichmentJob, { kind: 'look-for-newsletters' }>;

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;
let seq = 0;

/** A unique id of the shape the commands take. */
export const nextId = (): string => `018f0000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

/** The queue held, so no job runs until a case delivers it; and the digest's switch set, as the local stacks set it. */
export function holdTheQueue(): void {
  held = [];
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob) => void held.push(body),
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
  env.DIGEST_STAND_IN = 'true';
}

export function releaseTheQueue(): void {
  env.ENRICHMENT = realQueue;
  env.DIGEST_STAND_IN = '';
}

/** The looks queued and not yet delivered. */
export const queuedLooks = (): LookJob[] => held.filter((job): job is LookJob => job.kind === 'look-for-newsletters');

/** Delivers one job, once. */
export async function deliver(body: EnrichmentJob, { attempts = 1 }: { attempts?: number } = {}): Promise<void> {
  await handleQueue(
    {
      queue: 'cockpit-enrichment',
      messages: [{ id: crypto.randomUUID(), timestamp: new Date(), body, attempts, ack: () => {}, retry: () => {} }], // clock-ok: the queue message's own stamp, which nothing reads
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as Parameters<typeof handleQueue>[0],
    env,
  );
}

/** Delivers every look queued, and the steps they queue after them, until none is left. */
export async function looksRun(): Promise<number> {
  let steps = 0;
  for (;;) {
    const next = queuedLooks()[0];
    if (!next) return steps;
    held = held.filter((job) => job !== next);
    await deliver(next);
    steps += 1;
  }
}

/** Every job queued and not yet delivered, oldest first. */
export const queuedJobs = (): EnrichmentJob[] => [...held];

/** Drops what is queued, as a queue that lost it would. */
export function dropsTheQueue(kind?: EnrichmentJob['kind']): void {
  held = kind === undefined ? [] : held.filter((job) => job.kind !== kind);
}

/**
 * Delivers every job queued, and what each queues after it, oldest first, until none is left or `until` says stop. Jobs of a kind in
 * `holding` stay queued. Answers the kinds delivered, in order.
 */
export async function deliversEverything({ holding = [], until }: { holding?: readonly EnrichmentJob['kind'][]; until?: (kind: EnrichmentJob['kind']) => boolean } = {}): Promise<EnrichmentJob['kind'][]> {
  const delivered: EnrichmentJob['kind'][] = [];
  for (;;) {
    const next = held.find((job) => !holding.includes(job.kind));
    if (!next || delivered.length > 500) return delivered;
    if (until?.(next.kind)) return delivered;
    held = held.filter((job) => job !== next);
    await deliver(next);
    delivered.push(next.kind);
  }
}

/** Delivers every job queued, each one twice before the next, as a queue that delivers a message again does. */
export async function deliversEveryJobTwice(): Promise<void> {
  for (let step = 0; step < 500; step += 1) {
    const next = held[0];
    if (!next) return;
    held = held.slice(1);
    await deliver(next);
    await deliver(next);
  }
}

/** A Gmail connection of the Workspace, its credential sealed as the host seals one, holding no expiry so no refresh is asked. */
export async function connectGmail(address = 'anna@example.com', workspaceId = WORKSPACE_ID): Promise<string> {
  const key = await sealingKey(env.CONNECTOR_CREDENTIAL_KEY);
  const sourceAccountId = crypto.randomUUID();
  const answer = await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'connect_source_account', {
    commandId: crypto.randomUUID(),
    issuedAt: new Date().toISOString(), // clock-ok: a person's change is stamped by the real clock
    workspaceId,
    sourceAccountId,
    connectorId: 'gmail',
    externalAccountKey: address,
    displayName: address,
    choice: 'star',
    ...(await seal(JSON.stringify({ refresh_token: 'refresh-of-anna', access_token: 'access-of-anna', expires_at: '2999-01-01T00:00:00.000Z' }), key!)),
  });
  expect(answer.status).toBe('ok');
  return sourceAccountId;
}

/** A moment this many days before the real clock's now (the look reaches back from it). */
export const daysAgo = (days: number): string => new Date(new Date().getTime() - days * 86_400_000).toISOString(); // clock-ok: a look is counted from the real clock

export interface Mail {
  id: string;
  /** `Name <address>`, or a bare address. */
  from: string;
  subject?: string;
  at: string;
  /** Carries an unsubscribe header: a newsletter. */
  newsletter?: boolean;
  /** Sent from the mailbox, which a look never reads. */
  sent?: boolean;
  /** The conversation it belongs to: its own id unless said. */
  thread?: string;
  /** What its text says: `The text of <id>.` unless said. */
  plain?: string;
}

/** What the mailbox holds: one conversation for each email, newsletters carrying the header. */
export function mailboxHolds(mails: readonly Mail[]): void {
  const conversations = new Map<string, Mail[]>();
  for (const one of mails) conversations.set(one.thread ?? one.id, [...(conversations.get(one.thread ?? one.id) ?? []), one]);
  const threads = [...conversations].map(([threadId, inIt]) => {
    const emails = inIt.map((one) =>
      message(threadId, {
        id: one.id,
        sentAt: one.at,
        from: one.from,
        ...(one.subject === undefined ? {} : { subject: one.subject }),
        plain: one.plain ?? `The text of ${one.id}.`,
        labelled: false,
        ...(one.newsletter ? { unsubscribe: '<https://example.com/unsubscribe>' } : {}),
        ...(one.sent ? { sent: true } : {}),
      }),
    );
    return { id: threadId, labelled: false, answer: threadAnswer(threadId, emails) };
  });
  gmailHolds({ labels: labelsAnswer(), historyId: '100', threads, history: [], historyLapsed: false });
}

/** The page as the visitor is answered it. */
export async function pageOf(workspaceId = WORKSPACE_ID): Promise<{ status: number; body: DigestPage }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/digest`);
  return { status: res.status, body: (await res.json()) as DigestPage };
}

/** Opening the page asks for a look: each mailbox not looked through lately is queued. */
export async function opensThePage(workspaceId = WORKSPACE_ID): Promise<number> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/digest/look`, { method: 'POST' });
  expect(res.status).toBe(200);
  return ((await res.json()) as { started: number }).started;
}

/** A change sent by the visitor. */
export function post(name: CommandName, payload: Record<string, unknown>, workspaceId = WORKSPACE_ID) {
  return asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: new Date().toISOString(), workspaceId, ...payload }), // clock-ok: a person's change is stamped by the real clock
  });
}

/** The newsletters the page lists, as `Name <address>` in the order it lists them. */
export const listedNames = (page: DigestPage): string[] => page.sources.map((one) => `${one.name} <${one.address}>`);

/** A look from the first page to the last, as opening the page makes it, and the page after. */
export async function looksThroughTheMailbox(workspaceId = WORKSPACE_ID): Promise<DigestPage> {
  await opensThePage(workspaceId);
  await looksRun();
  return (await pageOf(workspaceId)).body;
}

/** Adds every newsletter the page lists to what is read. */
export async function addsEvery(page: DigestPage, workspaceId = WORKSPACE_ID): Promise<void> {
  for (const source of page.sources) {
    expect((await post('set_newsletter_read', { sourceId: source.id, read: true }, workspaceId)).status).toBe(200);
  }
}

/** An address typed into Places to watch, as the visitor sends it; the sites are the made-up ones, since the digest's switch is set. */
export async function addsAPlace(address: string, workspaceId = WORKSPACE_ID): Promise<{ status: number; body: { added: true; place: DigestPlace } | { added: false; why: string } }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/digest/places`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address }),
  });
  return { status: res.status, body: (await res.json()) as { added: true; place: DigestPlace } };
}
