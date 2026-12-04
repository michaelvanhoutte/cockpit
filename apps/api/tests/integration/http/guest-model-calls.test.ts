import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { SELF, abortAllDurableObjects, applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import type { CommandName, CommandPayload, WorkspaceSnapshot } from '@cockpit/shared';
import { handleQueue, handleScheduled } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { GUEST_MODEL_CALLS_PER_DAY } from '../../../src/accounts/call-window.js';
import { GUEST_CALLS_SPENT } from '../../../src/jobs/guest-model-calls.js';
import youtube from '../../recordings/media/youtube-short.json';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, asUser, inStoreAsItIs, seedRegister, signInAs, startFromEmpty, storeNamed } from '../seed.js';
import { A_READING, asked, isACleanUp, isASuggestion, labelling, restating, rewriting, splitting, theModelIs } from './note-cleanup.support.js';

/**
 * Integration level, through the real Worker: the shared guest demo spends the
 * deployment's key for anyone who opens it, so it may make at most 300 calls to
 * the model a UTC day across every guest ("Guest demo: the guest never calls the
 * model, so capture looks like a plain list: let it, capped at 300 calls a day
 * across all guests", issue 1971). The model is faked at the network, as
 * `note-cleanup.support.ts` does; every call it receives is a paid call, so each
 * case compares what the model was sent with what the day's count says.
 *
 * **The queue is held and delivered by hand**, so nothing depends on when a job
 * runs, and a case that wants one job delivered alone can. A case that spends
 * calls on the way to its subject does so through the store's own admission
 * (`spend`), with the time pinned so the day it counts is the day the Worker
 * reads.
 */

const WORKSPACE = 'guest-ws-personal';
const NOON = new Date('2026-11-23T12:00:00.000Z');
const AT = NOON.toISOString();

let seq = 0;
const nextId = () => {
  seq += 1;
  return `018f0000-0000-7000-8800-${String(seq).padStart(12, '0')}`;
};

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;
let cookie: string;
/** Every request for a page a link names, as the model was sent it. */
let pageCalls: string[] = [];
/** Every video site's oEmbed address asked, which costs nothing and is no model call. */
let oEmbedAsked: string[] = [];
/** How many requests reached the model, retried ones included. */
let reachedTheModel = 0;
/** What the next requests to the model answer with before it answers properly, as a model that is overloaded does. */
let overloaded = 0;
/** How many readings reached the Workers AI binding, which no request to Claude shows. */
let reachedWorkersAi = 0;

const VIDEO = 'https://youtube.com/shorts/aeQhobXQbig';
const LINKS = ['https://www.example.com/one', 'https://www.example.com/two', 'https://www.example.com/three'];
const PAGE = {
  readable: true,
  title: 'How we cut our build times',
  gist: 'A team explains how caching halved its build times.',
  bullets: ['Cache the dependencies', 'Split the tests', 'Measure first'],
  language: 'English',
};

function holdTheQueue(): void {
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob) => {
      held.push(body);
    },
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
}

/** Puts a model on the network that also answers the page calls, counts every request, and can be overloaded for a while. */
function aModelThatCounts(): void {
  theModelIs({ says: A_READING });
  const rest = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = input instanceof Request ? input.url : String(input);
    if (address.startsWith('https://www.youtube.com/oembed?')) {
      oEmbedAsked.push(address);
      return Response.json(youtube);
    }
    reachedTheModel += 1;
    if (overloaded > 0) {
      overloaded -= 1;
      return Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529, headers: { 'x-should-retry': 'true' } });
    }
    const sent = JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body ?? '{}')) as {
      model: string;
      messages: { content: string }[];
      tools?: { type: string }[];
    };
    if (!sent.tools?.some((tool) => tool.type === 'web_fetch_20260209')) return rest(input, init);
    pageCalls.push(/^The link: (\S+)/.exec(sent.messages[0]!.content)?.[1] ?? '');
    return Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: sent.model,
      content: [
        { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_fetch', input: {} },
        { type: 'web_fetch_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'web_fetch_result', url: LINKS[0], content: { type: 'document' } } },
        { type: 'text', text: JSON.stringify(PAGE) },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
}

/** Hands one queued message to the real consumer, as the queue would; whether it asked to be tried again. */
async function deliver(body: unknown): Promise<{ retried: boolean }> {
  let retried = false;
  await handleQueue(
    {
      queue: 'cockpit-enrichment',
      messages: [
        { id: crypto.randomUUID(), timestamp: NOON, body, attempts: 1, ack: () => {}, retry: () => void (retried = true) },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as Parameters<typeof handleQueue>[0],
    env,
  );
  return { retried };
}

/** Delivers everything the guest's captures queued, and what that queued in turn, until nothing is left. */
async function deliverEverythingHeld(): Promise<void> {
  for (let round = 0; round < 6 && held.length > 0; round += 1) {
    for (const job of held.splice(0)) if (job.kind !== 'guest-arrival') await deliver(job);
  }
}

/** The clean-up one capture queued, once the Worker has queued it after answering. */
async function theCleanUpOf(itemId: string): Promise<EnrichmentJob> {
  await vi.waitFor(() => expect(held.some((job) => job.kind === 'clean-up-a-note' && job.itemId === itemId)).toBe(true), { timeout: 15_000, interval: 20 });
  return held.splice(held.findIndex((job) => job.kind === 'clean-up-a-note' && job.itemId === itemId), 1)[0]!;
}

async function continueAsGuest(): Promise<string> {
  const back = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
  return back.headers
    .getSetCookie()
    .map((one) => one.split(';')[0]!)
    .find((one) => one.startsWith('cockpit_session='))!;
}

async function snapshot(): Promise<WorkspaceSnapshot> {
  const res = await SELF.fetch(`http://cockpit.test/v1/workspaces/${WORKSPACE}/snapshot`, { headers: { cookie } });
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

async function postChange<N extends CommandName>(name: N, payload: Omit<CommandPayload<N>, 'commandId' | 'issuedAt'> & { issuedAt?: string }) {
  const res = await SELF.fetch(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, ...payload }),
  });
  expect(res.status).toBe(200);
}

/** Captures a note in the guest's Workspace. */
async function capture(message: string): Promise<string> {
  const itemId = nextId();
  await postChange('capture_item', { workspaceId: WORKSPACE, itemId, message });
  return itemId;
}

const itemOf = async (itemId: string) => (await snapshot()).items.find((one) => one.id === itemId)!;

/** What Cockpit changed says about one of the guest's Items, read straight out of the store. */
async function whatCockpitChangedSaysOf(itemId: string): Promise<{ status: string; message: string | null }[]> {
  return inStoreAsItIs(GUEST_ACCOUNT_NAME, (sql) =>
    sql.exec<{ status: string; message: string | null }>('SELECT status, message FROM rewrite_history WHERE item_id = ? ORDER BY attempted_at', itemId).toArray(),
  );
}

/** The calls the guest's day has spent, as the store keeps them. */
async function spentToday(): Promise<number> {
  const kept = await runInDurableObject(storeNamed(GUEST_ACCOUNT_NAME), (_store, state) =>
    state.storage.kv.get<{ day: string; count: number }>('guest-model-calls'),
  );
  return kept?.count ?? 0;
}

/** Spends calls of today through the store's own admission, as the guest's jobs do. */
async function spend(calls: number): Promise<void> {
  for (let one = 0; one < calls; one += 1) expect(await storeNamed(GUEST_ACCOUNT_NAME).guestModelCallArrived(AT)).toBe('admitted');
}

/** Every request the model was sent for a note, a proposal or a split: what the day should have counted. */
const modelWasAskedFor = () => asked.length + restating.asked.length + splitting.asked.length + labelling.asked.length + pageCalls.length;

beforeEach(async () => {
  // Only the date is faked, so the Worker reads the same UTC day the cases spend on.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  held = [];
  pageCalls = [];
  oEmbedAsked = [];
  reachedTheModel = 0;
  overloaded = 0;
  reachedWorkersAi = 0;
  for (const kept of [asked, restating.asked, splitting.asked, rewriting.asked, labelling.asked]) kept.length = 0;
  labelling.answer = { label: 'Scope' };
  labelling.fails = false;
  restating.answer = { language: 'English', restated: 'Call Jan about the invoice, not before 10.' };
  restating.fails = false;
  splitting.answer = { language: 'English', items: [] };
  splitting.fails = false;
  cookie = await continueAsGuest();
  await signInAs();
  env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
  // After signing in, which puts the issuer on the network and would replace the model.
  aModelThatCounts();
  holdTheQueue();
});

afterEach(() => {
  env.ENRICHMENT = realQueue;
  env.ANTHROPIC_API_KEY = '';
  env.EMBEDDINGS_STAND_IN = '';
  Reflect.deleteProperty(env as unknown as Record<string, unknown>, 'AI');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Capture', () => {
  describe('the guest account makes the same calls to the model as any account', () => {
    it('tidies a typed note up and suggests where to file it, each call counted once', async () => {
      const { filings } = await snapshot();
      const panelId = filings[0]!.panelId;
      theModelIs({ says: { ...A_READING, panel: { panelId, reason: 'it is about the invoice', fit: 'clear' } } });
      const itemId = await capture('call jan about the invoice, not before 10');

      await theCleanUpOf(itemId).then((job) => deliver(job));
      await deliverEverythingHeld();

      const item = await itemOf(itemId);
      expect(item.title).toBe(A_READING.title);
      expect(item.filingSuggestions?.find((one) => one.kind === 'panel')).toEqual(expect.objectContaining({ panelId }));
      // The clean-up and where it could be filed: nothing proposes what to do with the Item any more.
      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(asked.filter(isASuggestion)).toHaveLength(1);
      expect(restating.asked).toHaveLength(0);
      expect(await spentToday()).toBe(2);
    });

    it('summarises the page a link in a note names', async () => {
      const itemId = await capture(`Compare this with last year: ${LINKS[0]}`);

      await deliver(await theCleanUpOf(itemId));

      expect(pageCalls).toEqual([LINKS[0]]);
      expect((await itemOf(itemId)).description).toContain(PAGE.gist);
      expect(await spentToday()).toBe(2);
    });

    it('names a video link by its own title, and the day counts the clean-up alone', async () => {
      const itemId = await capture(VIDEO);

      await deliver(await theCleanUpOf(itemId));

      expect(oEmbedAsked).toHaveLength(1);
      expect(pageCalls).toEqual([]);
      expect((await itemOf(itemId)).title).toBe(`Watch: ${youtube.title}`);
      expect(await spentToday()).toBe(1);
    });

    it('names a video link by its own title once the day’s calls are spent, and leaves the rest as typed', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY);
      const itemId = await capture(`Watch before Friday ${VIDEO}`);
      const typed = (await itemOf(itemId)).title;

      await deliver(await theCleanUpOf(itemId));

      const item = await itemOf(itemId);
      expect(item.title).toBe(typed);
      expect(item.title).not.toBe(youtube.title);
      expect(item.description).toBe(`Watch before Friday

${VIDEO}

Video by My First Million on YouTube`);
      expect(asked.filter(isACleanUp)).toHaveLength(0);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });

    it('names a bare video link Watch: and its title once the day’s calls are spent', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY);
      const itemId = await capture(VIDEO);

      await deliver(await theCleanUpOf(itemId));

      expect((await itemOf(itemId)).title).toBe(`Watch: ${youtube.title}`);
    });

    it('with one call left, a note with words and a page link spends it on the page, and keeps the title it was typed with', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY - 1);
      const itemId = await capture(`Compare this with last year: ${LINKS[0]}`);
      const typed = (await itemOf(itemId)).title;

      await deliver(await theCleanUpOf(itemId));

      const item = await itemOf(itemId);
      expect(pageCalls).toEqual([LINKS[0]]);
      expect(asked.filter(isACleanUp)).toHaveLength(0);
      expect(item.title).toBe(typed);
      expect(item.description).toContain(PAGE.gist);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });

    it.each([
      { situation: 'a Workers AI reading is a call of its own, beside Claude’s', standIn: false, spent: 3, reachedWorkersAi: 2 },
      { situation: 'the stand-in reading, which costs nothing, is not counted', standIn: true, spent: 1, reachedWorkersAi: 0 },
    ])('$situation', async ({ standIn, spent, reachedWorkersAi: reached }) => {
      if (standIn) env.EMBEDDINGS_STAND_IN = 'true';
      else {
        (env as { AI?: unknown }).AI = {
          run: async () => {
            reachedWorkersAi += 1;
            return { data: [[1, 0]] };
          },
        };
      }
      const itemId = await capture('call jan about the invoice');
      await theCleanUpOf(itemId).then((job) => deliver(job));
      held = held.filter((job) => job.kind === 'read-what-a-note-means');
      expect(held.length).toBeGreaterThan(0);

      await deliverEverythingHeld();

      // The clean-up, and the two readings: the one queued at capture and the one its new words queued.
      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(reachedWorkersAi).toBe(reached);
      expect(await spentToday()).toBe(spent);
    });

    it('proposes how to split an Item that holds two blocks', async () => {
      const itemId = await capture('Pay the rent before Friday.\n\nBook the ferry to Texel.');
      splitting.answer = {
        language: 'English',
        items: [
          { title: 'Rent', blocks: [1] },
          { title: 'Ferry', blocks: [2] },
        ],
      };

      const answer = await SELF.fetch(`http://cockpit.test/v1/workspaces/${WORKSPACE}/items/${itemId}/split-proposal`, { method: 'POST', headers: { cookie } });

      expect(answer.status).toBe(200);
      const { cards } = (await answer.json()) as { cards: { title: string }[] | null };
      expect(cards?.map((card) => card.title)).toEqual(['Rent', 'Ferry']);
      expect(splitting.asked).toHaveLength(1);
      expect(await spentToday()).toBe(1);
    });

    it('reads a signed-in account as usual while the guests’ day is spent', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY);
      const itemId = nextId();
      const answer = await asUser('http://cockpit.test/v1/commands/capture_item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, itemId, message: 'call the plumber about the leak' }),
      });
      expect(answer.status).toBe(200);

      await vi.waitFor(() => expect(held.some((job) => job.kind === 'clean-up-a-note' && job.accountName === ACCOUNT_NAME)).toBe(true), { timeout: 15_000, interval: 20 });
      await deliver(held.find((job) => job.kind === 'clean-up-a-note' && job.accountName === ACCOUNT_NAME));

      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });
  });

  describe('the guest account makes at most 300 calls a UTC day, and a call refused leaves the capture as typed', () => {
    it('refuses from the 301st call: the note keeps its words, nothing is proposed, and nothing is asked', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY);
      const itemId = await capture('call jan about the invoice, not before 10');

      await deliver(await theCleanUpOf(itemId));
      await deliverEverythingHeld();

      expect((await itemOf(itemId)).title).toBe('call jan about the invoice, not before 10');
      expect(modelWasAskedFor()).toBe(0);
      expect(reachedTheModel).toBe(0);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
      expect((await whatCockpitChangedSaysOf(itemId)).map(({ status }) => status)).toEqual(['left-as-is']);
    });

    it('admits the 300th call and refuses the one after it', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY - 1);
      const itemId = await capture('call jan about the invoice');

      await deliver(await theCleanUpOf(itemId));
      await deliverEverythingHeld();

      expect((await itemOf(itemId)).title).toBe(A_READING.title);
      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });

    it('refuses a Split, a restatement and the Workers AI reading alike, each asked after every other reason to decline has passed', async () => {
      env.EMBEDDINGS_STAND_IN = 'true';
      const itemId = await capture('Pay the rent before Friday.\n\nBook the ferry to Texel.');
      await vi.waitFor(
        () => {
          expect(held.some((job) => job.kind === 'read-what-a-note-means')).toBe(true);
        },
        { timeout: 15_000, interval: 20 },
      );
      // The stand-in reading costs nothing, so the one that is refused is the one a real binding would pay for.
      env.EMBEDDINGS_STAND_IN = '';
      (env as { AI?: unknown }).AI = {
        run: async () => {
          reachedWorkersAi += 1;
          return { data: [[1, 0]] };
        },
      };
      await spend(GUEST_MODEL_CALLS_PER_DAY);

      const split = await SELF.fetch(`http://cockpit.test/v1/workspaces/${WORKSPACE}/items/${itemId}/split-proposal`, { method: 'POST', headers: { cookie } });
      for (const job of held.splice(0)) {
        if (job.kind === 'read-what-a-note-means') await deliver(job);
      }
      const restated = await SELF.fetch(`http://cockpit.test/v1/workspaces/${WORKSPACE}/items/${itemId}/send-plan`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ attachmentIds: [] }),
      });

      expect(await split.json()).toEqual({ cards: null });
      expect(await restated.json()).toEqual({ restated: null, links: {}, starts: [], lastSend: null, pick: null });
      expect(modelWasAskedFor()).toBe(0);
      expect(reachedWorkersAi).toBe(0);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });

    it('gives a call back when the model fails it, so a delivery that follows spends the day once', async () => {
      const itemId = await capture('call jan about the invoice');
      const job = await theCleanUpOf(itemId);
      // Both the call and the gateway's one retry fail, so the job throws for the queue to deliver again.
      overloaded = 2;

      const first = await deliver(job);

      expect(first.retried).toBe(true);
      expect(reachedTheModel).toBe(2);
      expect(await spentToday()).toBe(0);

      await deliver(job);

      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(await spentToday()).toBe(1);
    });

    it('counts a call once however often the gateway tries it again', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY - 10);
      const itemId = await capture('call jan about the invoice');
      overloaded = 1;

      await deliver(await theCleanUpOf(itemId));

      // Two requests reached the model, the first refused as overloaded, and the day counts one call.
      expect(reachedTheModel).toBe(2);
      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY - 9);
    });

    it('gives the one call left to one of two captures that arrive together', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY - 1);
      const [first, second] = [await capture('call jan about the invoice'), await capture('book the dentist for Tuesday')];
      const jobs = [await theCleanUpOf(first), await theCleanUpOf(second)];

      await Promise.all(jobs.map((job) => deliver(job)));

      expect(asked.filter(isACleanUp)).toHaveLength(1);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });
  });

  describe('the guest’s count is kept across the nightly reset and an evicted store', () => {
    /** The keys the guest's asks left in its store's key-value storage. */
    const asksKept = () => runInDurableObject(storeNamed(GUEST_ACCOUNT_NAME), (_store, state) => [...state.storage.kv.list({ prefix: 'refresh-ask:' })].length);

    it('keeps 250 spent through the 03:00 UTC reset, which does put the demonstration back and drops the asks, and through the store being evicted and woken', async () => {
      vi.setSystemTime(new Date('2026-11-23T03:00:00.000Z'));
      const itemId = await capture('a note a guest added today');
      // An ask a refresh left, as a Merge's rewrite does: a capture leaves none now that nothing is proposed for an Item.
      await runInDurableObject(storeNamed(GUEST_ACCOUNT_NAME), (_store, state) => {
        state.storage.kv.put(`refresh-ask:${GUEST_ACCOUNT_NAME}:merge-rewrite:${itemId}`, { at: Date.now(), id: nextId() });
      });
      expect(await asksKept()).toBe(1);
      await spend(250);

      await handleScheduled({} as never, env);

      expect((await snapshot()).items.some((one) => one.id === itemId)).toBe(false);
      expect(await asksKept()).toBe(0);
      expect(await spentToday()).toBe(250);

      await abortAllDurableObjects();
      expect(await spentToday()).toBe(250);
    });
  });

  describe('a guest filing does not refresh the rest of the Inbox, which the guest’s calls are not spent on', () => {
    /** Files an Item the guest has not filed yet onto a Panel that already holds some. */
    async function fileAnItem(): Promise<void> {
      const { items, filings } = await snapshot();
      const filed = new Set(filings.map((one) => one.itemId));
      const itemId = items.find((one) => !filed.has(one.id))!.id;
      const panelId = filings[0]!.panelId;
      const order = [...filings.filter((one) => one.panelId === panelId).map((one) => one.itemId), itemId];
      await postChange('add_item_to_panel', { workspaceId: WORKSPACE, itemId, panelId, order });
    }

    it('queues no refresh for a guest’s filing, where a signed-in account’s filing queues one', async () => {
      await fileAnItem();
      const send = async (name: string, payload: Record<string, unknown>) => {
        const response = await asUser(`http://cockpit.test/v1/commands/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, ...payload }),
        });
        expect(response.status).toBe(200);
      };
      const [panelId, signedInItem] = [nextId(), nextId()];
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: 'Somewhere else', kind: 'items' });
      await send('capture_item', { itemId: signedInItem, message: 'call the plumber about the leak' });
      await send('move_item_to_panel', { itemId: signedInItem, panelId, order: [signedInItem] });

      await vi.waitFor(() => expect(held.some((job) => job.kind === 're-propose-panels' && job.accountName === ACCOUNT_NAME)).toBe(true), { timeout: 15_000, interval: 20 });
      expect(held.filter((job) => job.kind === 're-propose-panels' && job.accountName === GUEST_ACCOUNT_NAME)).toEqual([]);
    });

    it('reaches no model for a refresh already queued for the guest, and leaves its count as it was', async () => {
      // An unfiled note with words, which is what a refresh would ask the model about.
      await capture('call jan about the invoice');
      held = [];
      await spend(10);

      await deliver({ kind: 're-propose-panels', accountName: GUEST_ACCOUNT_NAME, workspaceId: WORKSPACE });

      expect(reachedTheModel).toBe(0);
      expect(await spentToday()).toBe(10);
    });
  });

  describe('Rewrite on the Item form follows the same day’s count', () => {
    const WORDS = 'Skyscrapers partnership, and the words added at the end';

    /** Asks for a rewrite of a note with words, and has the one job it queued delivered. */
    async function askedAndDelivered(): Promise<string> {
      const itemId = await capture('Skyscrapers partnership');
      await postChange('set_description', { workspaceId: WORKSPACE, itemId, issuedAt: '2026-11-23T12:05:00.000Z', description: WORDS });
      await postChange('ask_for_a_rewrite', { workspaceId: WORKSPACE, itemId, attemptId: nextId() });
      await vi.waitFor(() => expect(held.some((job) => job.kind === 'rewrite-a-description' && job.itemId === itemId)).toBe(true), { timeout: 15_000, interval: 20 });
      await deliver(held.splice(held.findIndex((job) => job.kind === 'rewrite-a-description' && job.itemId === itemId), 1)[0]!);
      return itemId;
    }

    it('counts the one call, and writes the rewrite', async () => {
      rewriting.answer = { language: 'English', description: 'A rewritten description.' };

      const itemId = await askedAndDelivered();

      expect(rewriting.asked).toHaveLength(1);
      expect((await itemOf(itemId)).description).toBe('A rewritten description.');
      expect(await spentToday()).toBe(1);
    });

    it('does not rewrite once the day’s calls are spent, and the row says so', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY);

      const itemId = await askedAndDelivered();

      expect(rewriting.asked).toEqual([]);
      expect((await itemOf(itemId)).description).toBe(WORDS);
      expect(await whatCockpitChangedSaysOf(itemId)).toContainEqual({ status: 'left-as-is', message: `not rewritten: ${GUEST_CALLS_SPENT}` });
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });
  });

  describe('naming what a send asked is one of the guest’s day’s calls, and none once the day is spent', () => {
    /** The guest sends an Item with a line typed above its words, then the offer is asked for. */
    async function sendAndAskForTheOffer(): Promise<Response> {
      const itemId = (await snapshot()).items[0]!.id;
      const runId = nextId();
      await postChange('send_item_to_claude', { workspaceId: WORKSPACE, itemId, runId, destination: 'code', folder: '', typedLine: 'scope this feature:' });
      return SELF.fetch(`http://cockpit.test/v1/workspaces/${WORKSPACE}/claude-runs/${runId}/offer`, { method: 'POST', headers: { cookie } });
    }

    it('names the ask with one of the day\'s calls', async () => {
      const answer = await sendAndAskForTheOffer();

      expect(answer.status).toBe(200);
      expect(labelling.asked).toHaveLength(1);
      expect(await spentToday()).toBe(1);
    });

    it('asks the model nothing and offers nothing once the day\'s calls are spent', async () => {
      await spend(GUEST_MODEL_CALLS_PER_DAY);

      const answer = await sendAndAskForTheOffer();

      expect(await answer.json()).toEqual({ offer: null });
      expect(labelling.asked).toEqual([]);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });
  });

  describe('Send to Claude opens on the Item restated, counted as any call of the guest is', () => {
    const plan = (itemId: string) =>
      SELF.fetch(`http://cockpit.test/v1/workspaces/${WORKSPACE}/items/${itemId}/send-plan`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ attachmentIds: [] }),
      });

    it('restates the Item with one of the day\'s calls', async () => {
      const itemId = (await snapshot()).items[0]!.id;

      const answer = await plan(itemId);

      expect(await answer.json()).toEqual({ restated: 'Call Jan about the invoice, not before 10.', links: {}, starts: [], lastSend: null, pick: null });
      expect(restating.asked).toHaveLength(1);
      expect(await spentToday()).toBe(1);
    });

    it('answers no words, and asks the model nothing, once the day\'s calls are spent', async () => {
      const itemId = (await snapshot()).items[0]!.id;
      await spend(GUEST_MODEL_CALLS_PER_DAY);

      const answer = await plan(itemId);

      expect(await answer.json()).toEqual({ restated: null, links: {}, starts: [], lastSend: null, pick: null });
      expect(restating.asked).toEqual([]);
      expect(await spentToday()).toBe(GUEST_MODEL_CALLS_PER_DAY);
    });
  });
});
