import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { AssistantKeptItem, AssistantListPart, AssistantPart, AssistantReply } from '@cockpit/shared/assistant';
import type { Item } from '@cockpit/shared';
import { NOT_ADDED, NOT_ADDED_REST } from '../../../src/domain/assistant.js';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  asUser,
  inStoreAsItIs,
  seedRegister,
  signInAs,
  startFromEmpty,
  withoutTheGuide,
} from '../seed.js';
import {
  aReplyId,
  aWait,
  answerCard,
  answerList,
  askedOfClaude,
  claudeAnswers,
  continueFrom,
  conversation,
  holdingTheStore,
  putBackTheStore,
  replyIn,
  sendMessage,
  stopped,
  type Answer,
} from '../claude-chat.js';

/**
 * Integration level, through the whole Worker, Claude faked at the network
 * ("Assistant: turning a page of pasted notes into Items means adding them one
 * by one: propose a list you edit before any is added", issue 2410): that the
 * list is a card saved as the change itself, that Add makes the Worker add
 * exactly the Items kept, as they were left, through capture and once each, and
 * what is said of each. How the list is read and checked is proved at L0
 * (tests/unit/domain/assistant-list.test.ts).
 */

const ORIGIN = 'http://cockpit.test';

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
  for (const userId of [USER_ID, OTHER_USER_ID]) await signInAs(userId);
});

afterEach(() => {
  putBackTheStore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  env.ANTHROPIC_API_KEY = '';
});

let seq = 0;
const nextId = () => `018f0000-0000-7000-8000-c${String((seq += 1)).padStart(11, '0')}`;

async function send(command: string, body: Record<string, unknown>): Promise<void> {
  const answered = await asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: '2026-01-01T00:00:00.000Z', workspaceId: WORKSPACE_ID, ...body }),
  });
  expect(answered.status).toBe(200);
}

/** A Panel of Items on the Dashboard, by id. */
async function aPanel(name: string): Promise<string> {
  const panelId = nextId();
  await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name, kind: 'items' });
  return panelId;
}

interface Snapshot {
  items: Item[];
  filings: { panelId: string; itemId: string; position: number }[];
}
const snapshot = async (): Promise<Snapshot> => (await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json();
const titled = async (title: string) => (await snapshot()).items.filter((item) => item.title === title);
const allTitles = async () => (await snapshot()).items.map((item) => item.title);
/** How many times the app's capture was logged in this account. */
const captured = () => inStoreAsItIs(ACCOUNT_NAME, (sql) => Number(sql.exec<{ n: number }>(`SELECT count(*) AS n FROM commands WHERE name = 'capture_item'`).one().n));

const proposing = (...items: object[]): Answer => ({ looksUp: { name: 'review_new_items', input: { items } } });

const listOf = (reply: AssistantReply): AssistantListPart => reply.parts.find((part: AssistantPart): part is AssistantListPart => part.kind === 'list')!;

/** The Items of a list as a tab sends them back when nothing was changed, with `over` changing the nth. */
const keptAsProposed = (list: AssistantListPart, over: Record<number, Partial<AssistantKeptItem>> = {}, leave: number[] = []): AssistantKeptItem[] =>
  list.items.flatMap((item, at) =>
    leave.includes(at)
      ? []
      : [
          {
            id: item.id,
            title: item.title,
            description: item.proposal?.description ?? null,
            nextAction: item.proposal?.nextAction ?? null,
            priority: item.proposal?.priority ?? null,
            dueDate: item.proposal?.dueDate ?? null,
            panelId: item.proposal?.panelId ?? null,
            ...over[at],
          },
        ],
  );

const toldToClaude = () => askedOfClaude.flatMap((sent) => sent.messages.flatMap((message) => message.content.filter((block) => block.type === 'tool_result').map((block) => block.content!)));
const states = (reply: AssistantReply) => listOf(reply).items.map((item) => item.state);

/** A reply that waits at a list of `count` Items, or of the ones given. */
async function waitingAt(...items: object[]): Promise<{ reply: AssistantReply; list: AssistantListPart }> {
  claudeAnswers(proposing(...items), { says: ['Added them.'] });
  const reply = await replyIn(await sendMessage('Turn these notes into Items: ...'));
  return { reply, list: listOf(reply) };
}

describe('Assistant', () => {
  describe('the list waits as a card, and nothing is added until Add', () => {
    it('is drawn from what Claude proposed, in Cockpit words, with the Panel by id and the open Workspace as the default', async () => {
      const bills = await aPanel('Bills');

      const { reply, list } = await waitingAt({ title: 'Pay the rent', panel: 'Bills', due_date: '2026-12-20' }, { title: 'Book the dentist', priority: 'high' });

      expect(reply.status).toBe('waiting');
      expect(list).toMatchObject({ answer: 'waiting', items: [{ what: 'add', title: 'Pay the rent', state: 'asked', proposal: { panelId: bills, dueDate: '2026-12-20', workspaceId: WORKSPACE_ID } }, { title: 'Book the dentist', state: 'asked', proposal: { priority: 'high', panelId: null } }] });
      expect(await captured()).toBe(0);
      // The reply ends there, and what it reads back as is the same list.
      expect(listOf((await conversation()).replies[0]!)).toMatchObject({ answer: 'waiting', items: [{ title: 'Pay the rent', state: 'asked' }, { title: 'Book the dentist', state: 'asked' }] });
    });

    it('a draft Cockpit cannot read is refused whole with what there is, and Claude can try again', async () => {
      claudeAnswers(proposing({ title: 'Pay the rent', panel: 'Nowhere' }), proposing({ title: 'Pay the rent' }), { says: ['Done.'] });

      const reply = await replyIn(await sendMessage('Turn this into Items'));

      expect(reply.status).toBe('waiting');
      expect(toldToClaude().some((text) => /No Panel is called "Nowhere"/.test(text) && /Nothing was proposed/.test(text))).toBe(true);
      expect(listOf(reply).items).toHaveLength(1);
    });

    it('a change asked beside the list is not made, since the list asks first', async () => {
      claudeAnswers({ looksUp: [{ name: 'create_item', input: { message: 'Buy milk' } }, { name: 'review_new_items', input: { items: [{ title: 'Pay the rent' }] } }] }, { says: ['Done.'] });

      const reply = await replyIn(await sendMessage('Notes: pay the rent. And buy milk.'));

      expect(reply.status).toBe('waiting');
      expect(await captured()).toBe(0);
      expect(reply.parts.some((part) => part.kind === 'change' && part.state === 'refused')).toBe(true);
    });
  });

  describe('exactly what you kept is added, as you left it', () => {
    it('all kept: all added, on the Panels shown, and Claude is told once', async () => {
      const bills = await aPanel('Bills');
      const { reply, list } = await waitingAt({ title: 'Pay the rent', panel: 'Bills', due_date: '2026-12-20' }, { title: 'Book the dentist', priority: 'high' }, { title: 'Call Ada' });

      const made = await replyIn(await answerList(reply.id, keptAsProposed(list)));

      expect(states(made)).toEqual(['done', 'done', 'done']);
      expect(made).toMatchObject({ status: 'done', parts: expect.arrayContaining([expect.objectContaining({ kind: 'words', text: 'Added them.' })]) });
      const now = await snapshot();
      const rent = now.items.find((item) => item.title === 'Pay the rent')!;
      expect(rent.dueDate).toBe('2026-12-20');
      expect(now.filings.filter((filing) => filing.itemId === rent.id).map((filing) => filing.panelId)).toEqual([bills]);
      expect(now.items.find((item) => item.title === 'Book the dentist')!.priority).toBe('high');
      expect(await captured()).toBe(3);
      expect(toldToClaude().filter((text) => text.includes('3 of 3 Items were added'))).toHaveLength(1);
      // One call to Claude to propose, and one, offered nothing to look up, to say what happened.
      expect(askedOfClaude).toHaveLength(2);
    });

    it('a title given is kept as given, as an app\'s capture keeps it, and is not made its own description', async () => {
      const { reply, list } = await waitingAt({ title: 'mail Ada re: Q3 numbers' });

      await replyIn(await answerList(reply.id, keptAsProposed(list)));

      const [item] = await titled('mail Ada re: Q3 numbers');
      expect(item).toMatchObject({ title: 'mail Ada re: Q3 numbers', description: null, sender: 'Cockpit assistant' });
    });

    it('the Items read in the list\'s order where they land: on a Panel and in the Inbox', async () => {
      const bills = await aPanel('Bills');
      const { reply, list } = await waitingAt({ title: 'First', panel: 'Bills' }, { title: 'Second', panel: 'Bills' }, { title: 'Third', panel: 'Bills' }, { title: 'Fourth' }, { title: 'Fifth' });

      const made = await replyIn(await answerList(reply.id, keptAsProposed(list)));

      // The card and what Claude is told keep the list's order.
      expect(listOf(made).items.map((item) => item.title)).toEqual(['First', 'Second', 'Third', 'Fourth', 'Fifth']);
      expect(toldToClaude().some((text) => text.indexOf('"First"') < text.indexOf('"Second"') && text.indexOf('"Fourth"') < text.indexOf('"Fifth"'))).toBe(true);
      const now = await snapshot();
      const titleOf = (id: string) => now.items.find((item) => item.id === id)!.title;
      expect(now.filings.filter((filing) => filing.panelId === bills).sort((a, b) => a.position - b.position).map((filing) => titleOf(filing.itemId))).toEqual(['First', 'Second', 'Third']);
      // Items left in the Inbox are made in the list's order, which is the order the Inbox reads them in (oldest first).
      const madeAt = (title: string) => now.items.find((item) => item.title === title)!.createdAt;
      expect(madeAt('Fourth') < madeAt('Fifth')).toBe(true);
    });

    it('one unticked and one title edited: the first is not added, the second is added under the edited title', async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' }, { title: 'Book the dentist' }, { title: 'Call Ada' });

      const made = await replyIn(await answerList(reply.id, keptAsProposed(list, { 2: { title: 'Call Ada about the lease', dueDate: '2026-12-22' } }, [0])));

      expect(states(made)).toEqual(['declined', 'done', 'done']);
      const titles = await allTitles();
      expect(titles).toEqual(expect.arrayContaining(['Book the dentist', 'Call Ada about the lease']));
      expect(titles).not.toContain('Pay the rent');
      expect(titles).not.toContain('Call Ada');
      expect((await titled('Call Ada about the lease'))[0]!.dueDate).toBe('2026-12-22');
      expect(toldToClaude().some((text) => text.includes('2 of 3 Items were added') && text.includes('"Pay the rent": not added: the user left it out'))).toBe(true);
    });

    it.each([
      { how: 'pressing Cancel', answer: (id: string) => answerCard(id, false), told: NOT_ADDED.no },
      { how: 'pressing Add with none kept', answer: (id: string) => answerList(id, []), told: NOT_ADDED.none },
    ])('$how adds nothing, and Claude is told with the next message', async ({ answer, told }) => {
      const { reply } = await waitingAt({ title: 'Pay the rent' }, { title: 'Call Ada' });

      const declined = await replyIn(await answer(reply.id));
      claudeAnswers({ says: ['Fine.'] });
      await replyIn(await sendMessage('Thanks'));

      expect(declined).toMatchObject({ status: 'done' });
      expect(states(declined)).toEqual(['declined', 'declined']);
      expect(listOf(declined).answer).toBe('no');
      expect(await captured()).toBe(0);
      expect(toldToClaude()).toContain(told);
    });

    it('20 in one list are all added: the five a reply may change do not apply to it', async () => {
      const twenty = Array.from({ length: 20 }, (_, at) => ({ title: `Task ${at + 1}` }));
      const { reply, list } = await waitingAt(...twenty);
      expect(list.items).toHaveLength(20);

      const made = await replyIn(await answerList(reply.id, keptAsProposed(list)));

      expect(states(made)).toEqual(Array(20).fill('done'));
      expect(await captured()).toBe(20);
      expect((await allTitles()).filter((title) => /^Task \d+$/.test(title))).toHaveLength(20);
    });

    it('a new message instead declines the list, and Claude is told', async () => {
      const { reply } = await waitingAt({ title: 'Pay the rent' });

      claudeAnswers({ says: ['Fine.'] });
      await replyIn(await sendMessage('Never mind'));

      expect(await captured()).toBe(0);
      expect(toldToClaude()).toContain(NOT_ADDED['new message']);
      expect(listOf((await conversation()).replies[0]!)).toMatchObject({ answer: 'no', items: [{ state: 'declined' }] });
      // It can no longer be added.
      await replyIn(await answerList(reply.id, []));
      expect(await captured()).toBe(0);
    });
  });

  describe('each Item has its own outcome, so none is added twice', () => {
    it('Add pressed twice, and in two tabs at once, adds each Item once', async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' }, { title: 'Call Ada' });
      const kept = keptAsProposed(list);

      const [one, other] = await Promise.all([answerList(reply.id, kept), answerList(reply.id, kept)]);
      await Promise.all([replyIn(one), replyIn(other)]);
      await replyIn(await answerList(reply.id, kept));

      expect(await captured()).toBe(2);
      expect(await titled('Pay the rent')).toHaveLength(1);
      expect(toldToClaude().filter((text) => text.includes('2 of 2 Items were added'))).toHaveLength(1);
    });

    it('Add after a stop halfway adds only the rest, as the person left them the second time', async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' }, { title: 'Book the dentist' }, { title: 'Call Ada' });
      const held = aWait();
      // The first Item is read once it is made, which is where the Stop is pressed.
      const { reached } = await holdingTheStore('itemsInFull', 1, held.until);

      const adding = await answerList(reply.id, keptAsProposed(list));
      await reached;
      const stopping = stopped(reply.id);
      await stopping.pressed;
      held.letGo();

      const halfway = await replyIn(adding);
      expect(halfway.status).toBe('stopped');
      expect(states(halfway)).toEqual(['done', 'asked', 'asked']);
      expect(await captured()).toBe(1);
      // What reads back is the same, and can be added again.
      const read = listOf((await conversation()).replies[0]!);
      expect(read).toMatchObject({ answer: 'waiting', items: [{ state: 'done' }, { state: 'asked' }, { state: 'asked' }] });

      putBackTheStore();
      const rest = await replyIn(await answerList(reply.id, keptAsProposed(read, { 2: { title: 'Call Ada tomorrow' } }, [0])));

      expect(states(rest)).toEqual(['done', 'done', 'done']);
      expect(await captured()).toBe(3);
      expect(await titled('Pay the rent')).toHaveLength(1);
      expect(await allTitles()).toEqual(expect.arrayContaining(['Book the dentist', 'Call Ada tomorrow']));
      expect(toldToClaude().filter((text) => text.includes('3 of 3 Items were added'))).toHaveLength(1);
    });

    it('a message sent after a stop halfway declines what is left, and says what was added', async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' }, { title: 'Call Ada' });
      const held = aWait();
      const { reached } = await holdingTheStore('itemsInFull', 1, held.until);
      const adding = await answerList(reply.id, keptAsProposed(list));
      await reached;
      const stopping = stopped(reply.id);
      await stopping.pressed;
      held.letGo();
      await replyIn(adding);
      putBackTheStore();

      claudeAnswers({ says: ['Fine.'] });
      await replyIn(await sendMessage('Leave the rest'));

      expect(await allTitles()).not.toContain('Call Ada');
      const [read] = (await conversation()).replies;
      expect(read).toMatchObject({ status: 'stopped' });
      expect(states(read!)).toEqual(['done', 'declined']);
      expect(toldToClaude().some((text) => text.startsWith(NOT_ADDED_REST['new message']) && text.includes('"Pay the rent": added to'))).toBe(true);
    });

    it('Continue on a list a deploy cut off halfway declines what is left, so it is not left waiting for good', async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' }, { title: 'Call Ada' });
      const held = aWait();
      const { reached } = await holdingTheStore('itemsInFull', 1, held.until);
      await answerList(reply.id, keptAsProposed(list));
      await reached;
      await abortAllDurableObjects();
      putBackTheStore();
      expect((await conversation()).replies[0]).toMatchObject({ status: 'interrupted' });

      claudeAnswers({ says: ['Gone on.'] });
      await replyIn(await continueFrom(reply.id));

      const [first] = (await conversation()).replies;
      expect(listOf(first!)).toMatchObject({ answer: 'yes', items: [{ state: 'unknown' }, { state: 'declined' }] });
      held.letGo();
      expect(toldToClaude().some((text) => text.startsWith(NOT_ADDED_REST.continued) && text.includes('"Call Ada": not added: the user left it out'))).toBe(true);
    });

    it("another account's list is not found, and still waits", async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' });

      expect((await answerList(reply.id, keptAsProposed(list), OTHER_USER_ID)).status).toBe(404);

      expect(await captured()).toBe(0);
      expect((await conversation()).replies[0]).toMatchObject({ status: 'waiting' });
    });
  });

  describe('what travels with Add is checked against the list that was saved', () => {
    it('a Panel deleted meanwhile: that Item goes to the Inbox, and the list says so, and the others are added', async () => {
      const bills = await aPanel('Bills');
      const { reply, list } = await waitingAt({ title: 'Pay the rent', panel: 'Bills' }, { title: 'Call Ada' });
      await send('delete_panel', { panelId: bills });

      const made = await replyIn(await answerList(reply.id, keptAsProposed(list)));

      expect(states(made)).toEqual(['done', 'done']);
      expect(listOf(made).items[0]).toMatchObject({ title: 'Pay the rent', why: 'Its Panel was deleted, so it went to the Inbox.' });
      const now = await snapshot();
      const rent = now.items.find((item) => item.title === 'Pay the rent')!;
      expect(now.filings.filter((filing) => filing.itemId === rent.id)).toEqual([]);
      expect(toldToClaude().some((text) => text.includes('"Pay the rent": added to the Inbox (Its Panel was deleted'))).toBe(true);
    });

    it('an empty title is refused before anything is added, and the list still waits', async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' }, { title: 'Call Ada' });

      const refused = await answerList(reply.id, keptAsProposed(list, { 1: { title: '   ' } }));

      expect(refused.status).toBe(422);
      expect(await captured()).toBe(0);
      expect(listOf((await conversation()).replies[0]!)).toMatchObject({ answer: 'waiting', items: [{ state: 'asked' }, { state: 'asked' }] });
      // The same list, fixed, is then added.
      const made = await replyIn(await answerList(reply.id, keptAsProposed(list, { 1: { title: 'Call Ada' } })));
      expect(states(made)).toEqual(['done', 'done']);
    });

    it.each([
      { what: 'a row the list never proposed', kept: (list: AssistantListPart) => [...keptAsProposed(list), { ...keptAsProposed(list)[0]!, id: 'toolu_0~99', title: 'Smuggled in' }] },
      { what: 'a priority there is none of', kept: (list: AssistantListPart) => keptAsProposed(list, { 0: { priority: 'urgent' as never } }) },
      { what: 'a date that is not one', kept: (list: AssistantListPart) => keptAsProposed(list, { 0: { dueDate: 'next friday' } }) },
    ])('$what adds nothing', async ({ kept }) => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent' });

      const refused = await answerList(reply.id, kept(list));

      expect([400, 422]).toContain(refused.status);
      expect(await captured()).toBe(0);
      expect(await allTitles()).not.toContain('Smuggled in');
    });

    it('what the person left in the fields is what is added: the proposal is not added again over it', async () => {
      const { reply, list } = await waitingAt({ title: 'Pay the rent', due_date: '2026-12-20', priority: 'low' });

      await replyIn(await answerList(reply.id, keptAsProposed(list, { 0: { dueDate: null, priority: 'high' } })));

      const [item] = await titled('Pay the rent');
      expect(item).toMatchObject({ dueDate: null, priority: 'high' });
    });
  });
});
