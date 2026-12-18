import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { AssistantChange, AssistantPart, AssistantReply } from '@cockpit/shared/assistant';
import type { Item } from '@cockpit/shared';
import { NOT_MADE } from '../../../src/domain/assistant.js';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  asUser,
  inStoreAsItIs,
  inTheStore,
  seedRegister,
  signInAs,
  startFromEmpty,
  withoutTheGuide,
} from '../seed.js';
import {
  aReplyId,
  aWait,
  answerCard,
  askedOfClaude,
  claudeAnswers,
  conversation,
  holdingTheStore,
  newConversation,
  putBackTheStore,
  replyIn,
  sendMessage,
  stopped,
  type Answer,
} from '../claude-chat.js';

/**
 * Integration level, through the whole Worker, Claude faked at the network
 * ("Assistant: it can talk about your Items but not change them: let it add,
 * change and delete them, asking first before a delete or more than five",
 * issue 2409): that the assistant's changes are the commands the app sends,
 * saved before they are made; that a card holds them until Yes, which makes
 * exactly those once; and what the chat lists of each. Which changes ask first
 * is proved at L0 (tests/unit/domain/assistant-changes.test.ts).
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
const nextId = () => `018f0000-0000-7000-8000-b${String((seq += 1)).padStart(11, '0')}`;

/** A command as the app sends it, at a fixed time long before the assistant's. */
async function send(command: string, body: Record<string, unknown>, userId: string = USER_ID): Promise<void> {
  const answered = await asUser(
    `${ORIGIN}/v1/commands/${command}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ commandId: nextId(), issuedAt: '2026-01-01T00:00:00.000Z', workspaceId: WORKSPACE_ID, ...body }) },
    userId,
  );
  expect(answered.status).toBe(200);
}

async function anItem(title: string, userId: string = USER_ID): Promise<string> {
  const itemId = nextId();
  await send('capture_item', { itemId, message: title }, userId);
  return itemId;
}

const items = async (count: number) => {
  const made: string[] = [];
  for (let n = 1; n <= count; n += 1) made.push(await anItem(`Task ${n}`));
  return made;
};

async function read(itemId: string): Promise<Item | undefined> {
  const snapshot = (await (await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { items: Item[] };
  return snapshot.items.find((item) => item.id === itemId);
}

/** How many times the app's command was logged in this account. */
const logged = (name: string, accountName = ACCOUNT_NAME) =>
  inStoreAsItIs(accountName, (sql) => Number(sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands WHERE name = ?', name).one().n));

const calling = (...calls: { name: string; input: object }[]): Answer => ({ looksUp: calls });
const dueFriday = (id: string) => ({ name: 'update_item', input: { id, due_date: '2026-12-18' } });

const changesIn = (reply: AssistantReply): AssistantChange[] =>
  reply.parts.flatMap((part: AssistantPart) => (part.kind === 'change' ? [{ ...part, kind: undefined } as unknown as AssistantChange] : part.kind === 'card' ? part.changes : []));
const cardOf = (reply: AssistantReply) => reply.parts.find((part) => part.kind === 'card') as Extract<AssistantPart, { kind: 'card' }> | undefined;
const toldToClaude = () => askedOfClaude.flatMap((sent) => sent.messages.flatMap((message) => message.content.filter((block) => block.type === 'tool_result').map((block) => block.content!)));

describe('Assistant', () => {
  describe('a change the assistant makes is the command the app sends', () => {
    it.each([
      { kind: 'adding', command: 'capture_item', call: () => ({ name: 'create_item', input: { message: 'Book the dentist' } }) },
      { kind: 'changing', command: 'set_due_date', call: (id: string) => dueFriday(id) },
      { kind: 'restoring', command: 'set_dismissed', call: (id: string) => ({ name: 'restore_item', input: { id } }), before: (id: string) => send('set_dismissed', { itemId: id, dismissed: true }) },
    ])('$kind logs $command, as from the app', async ({ command, call, before }) => {
      const itemId = await anItem('Pay rent');
      await before?.(itemId);
      const already = await logged(command);
      claudeAnswers(calling(call(itemId)), { says: ['Done.'] });

      const reply = await replyIn(await sendMessage('Do it'));

      expect(await logged(command)).toBe(already + 1);
      expect(changesIn(reply)).toEqual([expect.objectContaining({ state: 'done' })]);
      expect(reply.status).toBe('done');
    });

    it('dismissing logs set_dismissed, once Yes is pressed on its card', async () => {
      const itemId = await anItem('Pay rent');
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Deleted.'] });

      const asked = await replyIn(await sendMessage('Delete it'));
      expect(await logged('set_dismissed')).toBe(0);
      expect(asked.status).toBe('waiting');
      expect(cardOf(asked)).toMatchObject({ answer: 'waiting', changes: [{ what: 'delete', title: 'Pay rent', state: 'asked' }] });

      const made = await replyIn(await answerCard(asked.id, true));

      expect(await logged('set_dismissed')).toBe(1);
      // A dismissed Item leaves what a tab reads.
      expect(await read(itemId)).toBeUndefined();
      expect(cardOf(made)).toMatchObject({ answer: 'yes', changes: [{ state: 'done' }] });
      expect(made.status).toBe('done');
    });
  });

  describe('a card holds its changes until Yes, which makes exactly those, once', () => {
    it('6 Items at once wait on one card naming each, and Yes makes them all and tells Claude', async () => {
      const ids = await items(6);
      claudeAnswers(calling(...ids.map(dueFriday)), { says: ['All six are due Friday.'] });

      const asked = await replyIn(await sendMessage('Move them all to Friday'));

      expect(cardOf(asked)!.changes.map((change) => change.title)).toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5', 'Task 6']);
      expect(await logged('set_due_date')).toBe(0);
      const made = await replyIn(await answerCard(asked.id, true));

      expect(await logged('set_due_date')).toBe(6);
      expect(cardOf(made)!.changes.every((change) => change.state === 'done')).toBe(true);
      expect(toldToClaude().filter((text) => text.includes('The user pressed Yes on the card.'))).toHaveLength(6);
      // The one call after Yes may only answer.
      expect(askedOfClaude).toHaveLength(2);
      expect((await conversation()).replies[0]).toMatchObject({ status: 'done', parts: expect.arrayContaining([expect.objectContaining({ kind: 'words', text: 'All six are due Friday.' })]) });
    });

    it('No makes none, and Claude is told with the next message', async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Fine.'] });
      const asked = await replyIn(await sendMessage('Delete it'));

      const declined = await replyIn(await answerCard(asked.id, false));
      await replyIn(await sendMessage('Thanks'));

      expect(cardOf(declined)).toMatchObject({ answer: 'no', changes: [{ state: 'declined' }] });
      expect(await logged('set_dismissed')).toBe(0);
      expect(toldToClaude()).toContain(NOT_MADE.no);
    });

    it('a new message instead makes none, and Claude is told', async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Fine.'] });
      const asked = await replyIn(await sendMessage('Delete it'));

      await replyIn(await sendMessage('Actually, leave it'));

      expect(await logged('set_dismissed')).toBe(0);
      expect(toldToClaude()).toContain(NOT_MADE['new message']);
      expect(cardOf((await conversation()).replies.find((reply) => reply.id === asked.id)!)).toMatchObject({ answer: 'no' });
      // The card can no longer be answered Yes.
      await replyIn(await answerCard(asked.id, true));
      expect(await logged('set_dismissed')).toBe(0);
    });

    it('Yes twice, and Yes in two tabs at once, make it once', async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Deleted.'] });
      const asked = await replyIn(await sendMessage('Delete it'));

      const [one, other] = await Promise.all([answerCard(asked.id, true), answerCard(asked.id, true)]);
      await Promise.all([replyIn(one), replyIn(other)]);
      await replyIn(await answerCard(asked.id, true));

      expect(await logged('set_dismissed')).toBe(1);
    });

    it('an Item on the card deleted meanwhile is skipped and named, and the others are made', async () => {
      const ids = await items(6);
      claudeAnswers(calling(...ids.map(dueFriday)), { says: ['Done, but one was gone.'] });
      const asked = await replyIn(await sendMessage('Move them all to Friday'));
      await send('set_dismissed', { itemId: ids[2], dismissed: true });

      const made = await replyIn(await answerCard(asked.id, true));

      expect(await logged('set_due_date')).toBe(5);
      expect(cardOf(made)!.changes[2]).toMatchObject({ title: 'Task 3', state: 'refused', why: expect.stringMatching(/deleted after the card was shown/) });
      expect(toldToClaude().some((text) => /deleted after the card was shown/.test(text))).toBe(true);
    });

    it('a call that says the user agreed is refused, and nothing is made', async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId, approved: true } }), { says: ['I could not.'] });

      const reply = await replyIn(await sendMessage('Delete it, I agree'));

      expect(await logged('set_dismissed')).toBe(0);
      expect(cardOf(reply)).toBeUndefined();
      expect(changesIn(reply)).toEqual([expect.objectContaining({ state: 'refused', why: expect.stringMatching(/Only the user answers a card/) })]);
    });

    it("another account's card is not found, and still waits", async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Deleted.'] });
      const asked = await replyIn(await sendMessage('Delete it'));

      expect((await answerCard(asked.id, true, OTHER_USER_ID)).status).toBe(404);
      expect(await logged('set_dismissed')).toBe(0);
      expect((await conversation()).replies[0]).toMatchObject({ status: 'waiting' });
    });

    it('a Yes a day later is still made', async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Deleted.'] });
      const asked = await replyIn(await sendMessage('Delete it'));
      await inTheStore((sql) => {
        sql.exec(`UPDATE assistant_replies SET started_at = '2026-12-16T09:00:00.000Z', settled_at = '2026-12-16T09:00:05.000Z' WHERE id = ?`, asked.id);
        sql.exec(`UPDATE assistant_changes SET created_at = '2026-12-16T09:00:04.000Z' WHERE reply_id = ?`, asked.id);
      });

      await replyIn(await answerCard(asked.id, true));

      expect(await logged('set_dismissed')).toBe(1);
    });

    it('a call in the answer after Yes is never made, since that call may only answer', async () => {
      const [itemId, other] = await items(2);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), calling({ name: 'delete_item', input: { id: other } }), { says: ['Deleted.'] });
      const asked = await replyIn(await sendMessage('Delete it'));

      const made = await replyIn(await answerCard(asked.id, true));

      expect(await logged('set_dismissed')).toBe(1);
      expect(await read(other!)).toBeDefined();
      expect(made.status).toBe('done');
      expect(changesIn(made)).toHaveLength(1);
    });

    it('a change refused by Cockpit still counts towards the five, so the next Item asks first', async () => {
      const ids = await items(6);
      // The fifth names a stage the Item has not got: it reached Cockpit, which refused it.
      const calls = ids.map((id, at) => calling(at === 4 ? { name: 'update_item', input: { id, stage: 'Nowhere' } } : dueFriday(id)));
      claudeAnswers(...calls, { says: ['Done.'] });

      const asked = await replyIn(await sendMessage('Move them one by one'));

      expect(await logged('set_due_date')).toBe(4);
      expect(cardOf(asked)!.changes).toEqual([expect.objectContaining({ title: 'Task 6', state: 'asked' })]);
    });

    it('stopped between the changes Yes makes, the ones made stay made, and Claude is told of each with the next message', async () => {
      const ids = await items(6);
      claudeAnswers(calling(...ids.map(dueFriday)), { says: ['Done.'] });
      const asked = await replyIn(await sendMessage('Move them all to Friday'));
      const held = aWait();
      // Each change is read before it is made and after: the third read is the second change's, once the first is made.
      const { reached } = await holdingTheStore('itemsInFull', 3, held.until);

      const making = await answerCard(asked.id, true);
      await reached;
      const stopping = stopped(asked.id);
      await stopping.pressed;
      held.letGo();

      expect(await replyIn(making)).toMatchObject({ status: 'stopped' });
      expect(await logged('set_due_date')).toBe(1);
      await replyIn(await sendMessage('Did that work?'));
      expect(toldToClaude().filter((text) => text.includes('The user pressed Yes on the card.'))).toHaveLength(1);
    });

    it('stopped before its card could wait for Yes, the changes it held are declined and none is made', async () => {
      const ids = await items(6);
      // A lookup asked with the changes is made before the card waits: the seventh Item read, after one for each change.
      claudeAnswers(calling({ name: 'read_items', input: { ids: [ids[0]] } }, ...ids.map(dueFriday)), { says: ['Done.'] });
      const held = aWait();
      const { reached } = await holdingTheStore('itemsInFull', 7, held.until);
      const replyId = aReplyId();

      const asking = await sendMessage('Move them all to Friday', { replyId });
      await reached;
      const stopping = stopped(replyId);
      await stopping.pressed;
      held.letGo();

      const reply = await replyIn(asking);
      expect(reply.status).toBe('stopped');
      const kept = (await conversation()).replies[0]!;
      expect(cardOf(kept)).toMatchObject({ answer: 'no' });
      expect(changesIn(kept).map((change) => change.state)).toEqual(Array(6).fill('declined'));
      await replyIn(await answerCard(replyId, true));
      expect(await logged('set_due_date')).toBe(0);
    });

    it('a conversation deleted after Yes, before a change of its card begins, makes none of them', async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Deleted.'] });
      const asked = await replyIn(await sendMessage('Delete it'));
      const held = aWait();
      // The change read again after Yes, just before it begins.
      const { reached } = await holdingTheStore('itemsInFull', 1, held.until);

      const making = await answerCard(asked.id, true);
      await reached;
      // Deleting waits for the reply to stop, so the read is let go once it is told to.
      const ended = vi.spyOn(AbortController.prototype, 'abort');
      const deleting = newConversation(asked.id);
      await vi.waitFor(() => expect(ended).toHaveBeenCalled());
      held.letGo();

      expect(await deleting).toBe('deleted');
      await replyIn(making);
      expect(await logged('set_dismissed')).toBe(0);
      expect(await read(itemId!)).toBeDefined();
    });

    it('a card whose rows are gone when a change begins, before Stop reaches it, makes none of them', async () => {
      const [itemId] = await items(1);
      claudeAnswers(calling({ name: 'delete_item', input: { id: itemId } }), { says: ['Deleted.'] });
      const asked = await replyIn(await sendMessage('Delete it'));
      const held = aWait();
      const { reached } = await holdingTheStore('itemsInFull', 1, held.until);

      const making = await answerCard(asked.id, true);
      await reached;
      // As New conversation leaves it in the moment between deleting the conversation and stopping its reply.
      await inTheStore((sql) => {
        sql.exec('DELETE FROM assistant_changes');
        sql.exec('DELETE FROM assistant_messages');
        sql.exec('DELETE FROM assistant_replies');
      });
      held.letGo();

      await replyIn(making);
      expect(await logged('set_dismissed')).toBe(0);
      expect(await read(itemId!)).toBeDefined();
    });

    it('the first five changed one at a time are made before the card for the sixth', async () => {
      const ids = await items(6);
      claudeAnswers(...ids.map((id) => calling(dueFriday(id))), { says: ['Done.'] });

      const asked = await replyIn(await sendMessage('Move them one by one'));

      expect(await logged('set_due_date')).toBe(5);
      expect(cardOf(asked)!.changes).toEqual([expect.objectContaining({ title: 'Task 6', state: 'asked' })]);
    });
  });

  describe('the chat lists what each change was', () => {
    it('a due date, status, priority, title, Panel and description, old and new, read again after a reload, and the old description told to Claude whole', async () => {
      const itemId = await anItem('Pay rent');
      const longer = `Transfer to the landlord. ${'Account and reference details. '.repeat(10)}End.`;
      await send('set_description', { itemId, description: longer });
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: nextId(), name: 'Bills', kind: 'items' });
      claudeAnswers(
        calling({
          name: 'update_item',
          input: { id: itemId, title: 'Pay the rent', due_date: '2026-12-18', status: 'done', priority: 'high', move_to_panel: 'Bills', description: 'Before the 20th' },
        }),
        { says: ['Changed.'] },
      );

      await replyIn(await sendMessage('Tidy it up'));
      const [change] = changesIn((await conversation()).replies[0]!);

      expect(change).toMatchObject({ what: 'change', title: 'Pay rent', state: 'done' });
      expect(Object.fromEntries(change!.fields.map((field) => [field.field, [field.from, field.to]]))).toEqual({
        title: ['Pay rent', 'Pay the rent'],
        dueDate: [null, '2026-12-18'],
        status: ['To do', 'Done'],
        priority: [null, 'high'],
        panels: ['Inbox', expect.stringMatching(/Bills$/)],
        description: [longer.slice(0, 80), 'Before the 20th'],
      });
      expect(toldToClaude().some((text) => text.endsWith(`The description it had before, whole, to put back if asked:\n${longer}`))).toBe(true);
    });

    it('two changes to one Item asked together each list only what they moved', async () => {
      const itemId = await anItem('Pay rent');
      claudeAnswers(calling({ name: 'update_item', input: { id: itemId, title: 'Pay the rent' } }, { name: 'update_item', input: { id: itemId, priority: 'high' } }), { says: ['Done.'] });

      const reply = await replyIn(await sendMessage('Rename it and make it urgent'));

      expect(changesIn(reply).map((change) => change.fields.map((field) => field.field))).toEqual([['title'], ['priority']]);
    });

    it('a change Cockpit refused says why, and is not listed as made', async () => {
      const itemId = await anItem('Pay rent');
      claudeAnswers(calling({ name: 'update_item', input: { id: itemId, priority: 'urgent' } }), { says: ['It refused.'] });

      const reply = await replyIn(await sendMessage('Make it urgent'));

      expect(changesIn(reply)).toEqual([expect.objectContaining({ state: 'refused', why: expect.stringMatching(/priority must be low, normal or high/) })]);
      expect(await logged('set_priority')).toBe(0);
    });

    it('cut off between making it and saving how it went, it may have been made, and Claude is told to look first', async () => {
      const itemId = await anItem('Pay rent');
      claudeAnswers(calling(dueFriday(itemId)), { says: ['Done.'] });
      const reply = await replyIn(await sendMessage('Friday'));
      // As a deploy leaves it: the change begun, its outcome and what came after never saved.
      await inTheStore((sql) => {
        sql.exec(`UPDATE assistant_changes SET status = 'started', settled_at = NULL`);
        sql.exec(`DELETE FROM assistant_messages WHERE position > (SELECT min(position) FROM assistant_messages WHERE role = 'assistant')`);
        sql.exec(`UPDATE assistant_replies SET status = 'interrupted' WHERE id = ?`, reply.id);
      });

      expect(changesIn((await conversation()).replies[0]!)).toEqual([expect.objectContaining({ state: 'unknown' })]);
      claudeAnswers({ says: ['I will look.'] });
      await replyIn(await sendMessage('Did it work?', { replyId: aReplyId() }));
      expect(toldToClaude()).toContain('This change was cut off, so it may or may not have been made. Look the Item up before doing it again.');
    });
  });
});
