import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env } from 'cloudflare:test';
import type { AssistantAct, AssistantEvent } from '@cockpit/shared/assistant';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  FIRST_PANEL_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  inStoreAsItIs,
  inTheStore,
  keepingPanelOne,
  seedRegister,
  signInAs,
  startFromEmpty,
  taskTypeIn,
  withoutTheGuide,
} from '../seed.js';
import { aReplyId, aWait, askedOfClaude, claudeAnswers, continueFrom, conversation, follow, replyIn, sendMessage } from '../claude-chat.js';

/**
 * Integration level, through the whole Worker, Claude faked at the network
 * ("Assistant: its answers are only text you then have to look up yourself:
 * show Items as cards and counts as a chart, and take you there", issue 2408):
 * what the Worker checks in the account before it tells the tab to do
 * something, which tab is told, and what is kept of cards and charts. What a
 * tab then does is proved at apps/web/tests/unit/assistant.
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
  await keepingPanelOne();
  for (const userId of [USER_ID, OTHER_USER_ID]) await signInAs(userId);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  env.ANTHROPIC_API_KEY = '';
});

const idOf = (n: number) => `018f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const AT = (n: number) => new Date(Date.UTC(2026, 9, 1, 0, 0, n)).toISOString();

/** One Item straight in an account's store, on the Panel of the first Dashboard where `onPanel` is set. */
const anItem = (accountName: string, n: number, title: string, options: { dismissed?: boolean; onPanel?: boolean; done?: boolean } = {}) =>
  inStoreAsItIs(accountName, (sql) => {
    sql.exec(
      `INSERT INTO items (id, tenant_id, workspace_id, type_id, title, source, status, unseen, created_at, updated_at, deleted_at, completed_at)
       VALUES (?, ?, ?, ?, ?, 'internal', 'to_process', 0, ?, ?, ?, ?)`,
      ...[idOf(n), accountName, WORKSPACE_ID, taskTypeIn(accountName), title, AT(n), AT(n), options.dismissed ? AT(n + 1) : null, options.done ? AT(n + 1) : null],
    );
    if (options.onPanel) {
      sql.exec(`INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, ?, ?)`, ...[accountName, FIRST_PANEL_ID, idOf(n), n, AT(n)]);
    }
    return idOf(n);
  });

const names = () =>
  inTheStore((sql) => ({
    workspace: sql.exec<{ name: string }>('SELECT name FROM workspaces WHERE id = ?', WORKSPACE_ID).one().name,
    dashboard: sql.exec<{ name: string }>('SELECT name FROM dashboards WHERE id = ?', DASHBOARD_ID).one().name,
  }));

const eventsOf = async (answered: Response): Promise<AssistantEvent[]> =>
  (await answered.text()).split('\n\n').filter(Boolean).map((said) => JSON.parse(said.slice('data: '.length)) as AssistantEvent);
const actsIn = (events: readonly AssistantEvent[]): AssistantAct[] => events.flatMap((event) => (event.type === 'act' ? [event.act] : []));
const using = (name: string, input: object) => ({ looksUp: { name, input } });
const toldToClaude = () => askedOfClaude.flatMap((sent) => sent.messages.at(-1)!.content.filter((block) => block.type === 'tool_result').map((block) => block.content!));

describe('Assistant', () => {
  describe('Items shown as cards keep their ids, and only those that are the account’s', () => {
    it('leaves out a dismissed Item, another account’s and one that never was, says which, and draws the cards again after a reload', async () => {
      const mine = [await anItem(ACCOUNT_NAME, 1, 'Pay rent'), await anItem(ACCOUNT_NAME, 2, 'Call Ada')];
      const gone = await anItem(ACCOUNT_NAME, 3, 'Old one', { dismissed: true });
      const theirs = await anItem(OTHER_ACCOUNT_NAME, 4, 'Ada’s secret');
      const never = idOf(99);
      claudeAnswers(using('show_items', { title: 'Late', item_ids: [mine[0], gone, theirs, never, mine[1]] }), { says: ['Two are late.'] });

      const reply = await replyIn(await sendMessage('What is late?'));

      expect(reply.parts[0]).toMatchObject({ kind: 'items', title: 'Late', ids: mine });
      expect(toldToClaude()[0]).toContain('Shown to the user as 2 cards');
      expect(toldToClaude()[0]).toContain(`${gone}, ${theirs}, ${never}`);
      expect(toldToClaude()[0]).not.toMatch(/Pay rent|Ada’s secret/);
      // A card keeps ids and no Item's words.
      const saved = await inTheStore((sql) => sql.exec<{ content: string }>(`SELECT content FROM assistant_messages WHERE role = 'tools'`).one().content);
      expect(saved).not.toMatch(/Pay rent|Call Ada/);
      const [read] = (await conversation()).replies;
      expect(read!.parts[0]).toMatchObject({ kind: 'items', title: 'Late', ids: mine });
    });

    it('tells Claude when none is the account’s, and shows nothing', async () => {
      claudeAnswers(using('show_items', { item_ids: [idOf(98)] }), { says: ['None.'] });

      const reply = await replyIn(await sendMessage('Show me them'));

      expect(reply.parts[0]).toMatchObject({ kind: 'lookup', tool: 'show_items', state: 'failed' });
      expect(toldToClaude()[0]).toContain('None of those ids is an Item of this Cockpit');
    });

    it('refuses more than it may show, and a call it cannot read, in words Claude can act on', async () => {
      claudeAnswers(using('show_items', { item_ids: Array.from({ length: 41 }, (_, n) => idOf(n + 1)) }), using('show_items', { item_ids: 'all of them' }), { says: ['Sorry.'] });

      await replyIn(await sendMessage('Show everything'));

      expect(toldToClaude()[0]).toContain('at most 40');
      expect(toldToClaude()[1]).toContain('item_ids must be a list');
    });
  });

  describe('a chart keeps its counts', () => {
    it('as a part that is drawn again after a reload, and refuses what is not a number', async () => {
      const data = [{ label: 'Inbox', value: 4 }, { label: 'Today', value: 0 }];
      claudeAnswers(using('show_chart', { title: 'Open Items', unit: 'Items', data }), using('show_chart', { title: 'Bad', data: [{ label: 'x', value: 'many' }] }), { says: ['There.'] });

      const reply = await replyIn(await sendMessage('Chart it'));

      expect(reply.parts[0]).toMatchObject({ kind: 'chart', title: 'Open Items', unit: 'Items', data });
      expect(reply.parts[1]).toMatchObject({ kind: 'lookup', tool: 'show_chart', state: 'failed' });
      expect(toldToClaude()[1]).toContain('Each bar needs a label');
      expect((await conversation()).replies[0]!.parts[0]).toMatchObject({ kind: 'chart', data });
    });
  });

  describe('it takes you only to what exists', () => {
    it('to a Dashboard, the Inbox and All items of a Workspace, by name', async () => {
      const { workspace, dashboard } = await names();
      claudeAnswers(
        using('go_to', { workspace, dashboard }),
        using('go_to', { dashboard: 'inbox' }),
        using('go_to', { workspace: workspace.toUpperCase(), dashboard: 'All items' }),
        { says: ['Done.'] },
      );

      const acts = actsIn(await eventsOf(await sendMessage('Take me round', { where: { workspace, dashboard } })));

      expect(acts).toEqual([
        { kind: 'go_to', workspaceId: WORKSPACE_ID, page: 'dashboard', dashboardId: DASHBOARD_ID },
        { kind: 'go_to', workspaceId: WORKSPACE_ID, page: 'inbox', dashboardId: null },
        { kind: 'go_to', workspaceId: WORKSPACE_ID, page: 'items', dashboardId: null },
      ]);
    });

    it('nowhere, with Claude told what there is, when the place is not the account’s', async () => {
      const { workspace } = await names();
      claudeAnswers(using('go_to', { workspace, dashboard: 'Nowhere' }), using('go_to', { workspace: 'Ada’s Workspace' }), { says: ['Not there.'] });

      const events = await eventsOf(await sendMessage('Take me there'));

      expect(actsIn(events)).toEqual([]);
      expect(toldToClaude()[0]).toContain('has no Dashboard called "Nowhere"');
      expect(toldToClaude()[1]).toContain('There is no Workspace called "Ada’s Workspace"');
      expect(toldToClaude()[1]).toContain(workspace);
    });

    it('opens an Item of the account, closes the open one, and refuses a dismissed or another account’s', async () => {
      const mine = await anItem(ACCOUNT_NAME, 1, 'Pay rent');
      const gone = await anItem(ACCOUNT_NAME, 2, 'Old', { dismissed: true });
      const theirs = await anItem(OTHER_ACCOUNT_NAME, 3, 'Ada’s');
      claudeAnswers(using('open_item', { id: mine }), using('open_item', { id: gone }), using('open_item', { id: theirs }), using('open_item', {}), { says: ['Done.'] });

      const acts = actsIn(await eventsOf(await sendMessage('Open it')));

      expect(acts).toEqual([
        { kind: 'open_item', itemId: mine, workspaceId: WORKSPACE_ID },
        { kind: 'open_item', itemId: null, workspaceId: null },
      ]);
      expect(toldToClaude()[1]).toContain('not an Item of this Cockpit');
      expect(toldToClaude()[2]).toContain('not an Item of this Cockpit');
    });

    it('shows an Item on its Dashboard only where it is on a Panel and not finished', async () => {
      const onPanel = await anItem(ACCOUNT_NAME, 1, 'On a Panel', { onPanel: true });
      const inInbox = await anItem(ACCOUNT_NAME, 2, 'In the Inbox');
      const finished = await anItem(ACCOUNT_NAME, 3, 'Finished', { onPanel: true, done: true });
      claudeAnswers(using('show_on_dashboard', { id: onPanel }), using('show_on_dashboard', { id: inInbox }), using('show_on_dashboard', { id: finished }), { says: ['Done.'] });

      const acts = actsIn(await eventsOf(await sendMessage('Where is it?')));

      expect(acts).toEqual([{ kind: 'show_on_dashboard', itemId: onPanel, workspaceId: WORKSPACE_ID }]);
      expect(toldToClaude()[1]).toContain('on no Panel');
      expect(toldToClaude()[2]).toContain('finished');
    });

    it('sets the filter of the open Dashboard, or the one named, and refuses a condition the filter does not have', async () => {
      const { workspace, dashboard } = await names();
      claudeAnswers(
        using('filter_dashboard', { text: 'rent', statuses: ['to_do'], priorities: ['high'], due: 'week', waiting: false }),
        using('filter_dashboard', { dashboard: `${workspace} ▸ ${dashboard}` }),
        using('filter_dashboard', { statuses: ['finished'] }),
        using('filter_dashboard', { dashboard: 'Nowhere' }),
        { says: ['Done.'] },
      );

      const acts = actsIn(await eventsOf(await sendMessage('Filter it', { where: { workspace, dashboard } })));

      expect(acts).toEqual([
        {
          kind: 'filter_dashboard',
          dashboardId: DASHBOARD_ID,
          workspaceId: WORKSPACE_ID,
          filter: { text: 'rent', statuses: ['to_do'], priorities: ['high'], due: { window: 'week', orOverdue: true }, waiting: false },
        },
        { kind: 'filter_dashboard', dashboardId: DASHBOARD_ID, workspaceId: WORKSPACE_ID, filter: { text: '', statuses: [], priorities: [], due: null, waiting: false } },
      ]);
      expect(toldToClaude()[2]).toContain('statuses must be a list of');
      expect(toldToClaude()[3]).toContain('There is no Dashboard called "Nowhere"');
    });

    it('picks the rows that are on the open Dashboard, and says how many were not', async () => {
      const { workspace, dashboard } = await names();
      const on = [await anItem(ACCOUNT_NAME, 1, 'One', { onPanel: true }), await anItem(ACCOUNT_NAME, 2, 'Two', { onPanel: true })];
      const off = await anItem(ACCOUNT_NAME, 3, 'In the Inbox');
      claudeAnswers(using('pick_items', { ids: [...on, off, idOf(97)] }), using('pick_items', { ids: [off] }), { says: ['Done.'] });

      const acts = actsIn(await eventsOf(await sendMessage('Pick them', { where: { workspace, dashboard } })));

      expect(acts).toEqual([{ kind: 'pick_items', dashboardId: DASHBOARD_ID, workspaceId: WORKSPACE_ID, itemIds: on }]);
      expect(toldToClaude()[0]).toContain('Picking 2 of 4 rows');
      expect(toldToClaude()[1]).toContain('None of those is on a Panel');
    });
  });

  describe('only the tab that sent the message is told, once', () => {
    it('not a second tab that follows the reply, and not a tab that reads the conversation after', async () => {
      const wait = aWait();
      const { workspace } = await names();
      claudeAnswers({ says: ['Going.'], ...using('go_to', { workspace }), until: wait.until }, { says: ['There.'] });
      const replyId = aReplyId();
      const asked = await sendMessage('Take me to my Workspace', { replyId });
      await vi.waitFor(async () => expect((await conversation()).replies).toHaveLength(1));

      const second = await follow(replyId);
      wait.letGo();
      const [firstTab, secondTab] = await Promise.all([eventsOf(asked), eventsOf(second)]);

      expect(actsIn(firstTab)).toHaveLength(1);
      expect(actsIn(secondTab)).toEqual([]);
      expect(secondTab.at(-1)).toMatchObject({ type: 'settled', status: 'done' });
      expect(JSON.stringify(await conversation())).not.toContain('"act"');
    });

    it('not the same message sent again, which joins the reply that began', async () => {
      const wait = aWait();
      const { workspace } = await names();
      claudeAnswers({ says: ['Going.'], ...using('go_to', { workspace }), until: wait.until }, { says: ['There.'] });
      const replyId = aReplyId();
      const first = await sendMessage('Take me to my Workspace', { replyId });
      const again = await sendMessage('Take me to my Workspace', { replyId });
      wait.letGo();

      const [one, other] = await Promise.all([eventsOf(first), eventsOf(again)]);

      expect([actsIn(one).length, actsIn(other).length]).toEqual([1, 0]);
    });

    it('the tab that pressed Continue, which began the reply, and no other that does', async () => {
      const { workspace } = await names();
      const wait = aWait();
      claudeAnswers({ says: ['Half'], ...using('read_items', { dashboard: 'Nowhere' }) }, { says: [' Never saved.'], until: wait.until });
      const from = aReplyId();
      await sendMessage('Take me round', { replyId: from });
      await vi.waitFor(() => expect(askedOfClaude).toHaveLength(2));
      await abortAllDurableObjects();
      expect((await conversation()).replies.at(-1)).toMatchObject({ id: from, status: 'interrupted' });
      wait.letGo();

      const waitAgain = aWait();
      claudeAnswers({ says: ['Going.'], ...using('go_to', { workspace }), until: waitAgain.until }, { says: ['There.'] });
      const pressed = await continueFrom(from);
      const [reply] = (await conversation()).replies.slice(-1);
      const joined = await follow(reply!.id);
      const alsoPressed = await continueFrom(from);
      waitAgain.letGo();

      const [pressing, following, pressingToo] = await Promise.all([eventsOf(pressed), eventsOf(joined), eventsOf(alsoPressed)]);

      expect([actsIn(pressing).length, actsIn(following).length, actsIn(pressingToo).length]).toEqual([1, 0, 0]);
    });
  });
});
